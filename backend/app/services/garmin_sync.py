import asyncio
from datetime import date, datetime, timedelta

import httpx
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import settings
from ..db import SessionLocal
from ..models import Activity, GarminImportFailure, ImportJob, ImportJobStatus, RawTrack
from .coverage_sql import persist_track_and_new_coverage
from .garmin import GarminClient, GarminError, activity_from_payload, started_at, track_points

# Strava took its start times from the same Garmin files, so the same activity starts at the same moment.
SAME_ACTIVITY_TOLERANCE = timedelta(minutes=1)


def _sync_since(db: Session, user_id: int) -> date | None:
    latest = db.scalar(select(func.max(Activity.started_at)).where(Activity.user_id == user_id))
    return (latest - timedelta(days=settings.garmin_sync_overlap_days)).date() if latest else None


def _find_strava_copy(db: Session, user_id: int, start: datetime) -> Activity | None:
    candidates = db.scalars(
        select(Activity).where(
            Activity.user_id == user_id,
            Activity.garmin_activity_id.is_(None),
            Activity.started_at.between(start - SAME_ACTIVITY_TOLERANCE, start + SAME_ACTIVITY_TOLERANCE),
        )
    ).all()
    return min(candidates, key=lambda item: abs(item.started_at - start.replace(tzinfo=None)), default=None)


async def _import_activity(db: Session, client: GarminClient, job: ImportJob, payload: dict) -> None:
    """Save one activity, or link it to the copy that came from Strava. The caller commits."""
    activity = _find_strava_copy(db, job.user_id, started_at(payload))
    if activity:
        activity.garmin_activity_id = payload["activityId"]
        if db.scalar(select(RawTrack.id).where(RawTrack.activity_id == activity.id)):
            return
    else:
        activity = activity_from_payload(job.user_id, payload)
        db.add(activity)
        db.flush()
        job.activities_imported += 1

    if activity.atlas_type and activity.has_gps and not activity.is_private:
        archive = await client.download(payload["activityId"])
        points = await asyncio.to_thread(track_points, archive)
        if persist_track_and_new_coverage(db, activity, points):
            job.activities_with_new_coverage += 1


async def _sync(db: Session, client: GarminClient, job: ImportJob, full: bool) -> int:
    """Import what is missing and return how many activities failed."""
    failures = {
        failure.garmin_activity_id: failure
        for failure in db.scalars(select(GarminImportFailure).where(GarminImportFailure.user_id == job.user_id))
    }
    payloads = {activity_id: failure.payload for activity_id, failure in failures.items()}
    listed = await client.list_activities(None if full else _sync_since(db, job.user_id))
    payloads.update((payload["activityId"], payload) for payload in listed)
    known = set(
        db.scalars(
            select(Activity.garmin_activity_id).where(
                Activity.user_id == job.user_id, Activity.garmin_activity_id.is_not(None)
            )
        )
    )

    failed = 0
    # Oldest first, so that an interrupted sync resumes from the newest activity it saved.
    for activity_id, payload in sorted(payloads.items(), key=lambda item: item[1]["startTimeGMT"]):
        if activity_id not in known:
            try:
                await _import_activity(db, client, job, payload)
                if activity_id in failures:
                    db.delete(failures[activity_id])
            except GarminError:
                raise
            except Exception as exc:
                db.rollback()
                failed += 1
                failure = failures.get(activity_id) or GarminImportFailure(
                    garmin_activity_id=activity_id, user_id=job.user_id
                )
                failure.payload = payload
                failure.error = f"{type(exc).__name__}: {exc}"[:500]
                db.add(failure)
        job.activities_seen += 1
        db.commit()
    return failed


async def run_garmin_sync(job_id: int, *, full: bool = False, client: GarminClient | None = None) -> None:
    with SessionLocal() as db:
        job = db.get(ImportJob, job_id)
        if not job:
            return
        job.status = ImportJobStatus.running
        job.started_at = datetime.utcnow()
        db.commit()
        try:
            async with client or GarminClient(settings.garmin_personal_api_key) as garmin:
                failed = await _sync(db, garmin, job, full)
            job.status = ImportJobStatus.completed
            if failed:
                noun = "activity" if failed == 1 else "activities"
                job.error = f"{failed} {noun} could not be imported and will be tried again on the next sync."
        except Exception as exc:
            db.rollback()
            job.status = ImportJobStatus.failed
            if isinstance(exc, GarminError):
                job.error = str(exc)[:500]
            elif isinstance(exc, httpx.HTTPStatusError):
                job.error = f"Garmin returned {exc.response.status_code}"
            elif isinstance(exc, httpx.RequestError):
                job.error = "Could not reach Garmin. Check your internet connection and sync again."
            else:
                job.error = f"{type(exc).__name__}: {exc}"[:500]
        job.finished_at = datetime.utcnow()
        db.commit()

import hashlib
import hmac
import time
from datetime import datetime, timedelta
from urllib.parse import urlsplit

import httpx
from fastapi import BackgroundTasks, Depends, FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select, text, update
from sqlalchemy.orm import Session

from .auth import create_session_token, get_current_user, get_optional_user
from .config import settings
from .db import Base, SessionLocal, engine, get_db
from .models import Activity, ActivityType, ImportJob, ImportJobStatus, PhotoMarker, StravaWebhookJob, User, WebhookJobStatus
from .schemas import (
    ActivityOut,
    GarminStatusOut,
    ImportJobOut,
    MapActivityOut,
    MapStatsOut,
    PhotoOut,
    PhotoUpdate,
    StravaStatusOut,
)
from .services.strava import exchange_code, oauth_url, upsert_user_and_connection

app = FastAPI(title="Atlas API")
local_dev_origins = {
    settings.frontend_url,
    "http://localhost:3000",
    "http://localhost:3001",
    "http://127.0.0.1:3000",
    "http://127.0.0.1:3001",
}

app.add_middleware(GZipMiddleware, minimum_size=1000, compresslevel=5)
app.add_middleware(
    CORSMiddleware,
    allow_origins=sorted(local_dev_origins),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
settings.local_photo_dir.mkdir(parents=True, exist_ok=True)
app.mount(settings.media_photos_path, StaticFiles(directory=settings.local_photo_dir), name="photo-media")


@app.on_event("startup")
async def startup() -> None:
    if settings.bootstrap_postgis_extension:
        with engine.begin() as connection:
            connection.execute(text("CREATE EXTENSION IF NOT EXISTS postgis"))
    if settings.create_tables_on_startup:
        Base.metadata.create_all(bind=engine)
        with engine.begin() as connection:
            connection.execute(text("CREATE INDEX IF NOT EXISTS ix_raw_tracks_geometry ON raw_tracks USING gist (geometry)"))
            connection.execute(
                text("CREATE INDEX IF NOT EXISTS ix_captured_geometries_geometry ON captured_geometries USING gist (geometry)")
            )
            # Databases created before the switch to Garmin.
            connection.execute(text("ALTER TABLE activities ALTER COLUMN strava_activity_id DROP NOT NULL"))
            connection.execute(text("ALTER TABLE activities ADD COLUMN IF NOT EXISTS garmin_activity_id BIGINT"))
            connection.execute(
                text(
                    "CREATE UNIQUE INDEX IF NOT EXISTS activities_user_id_garmin_activity_id_key "
                    "ON activities (user_id, garmin_activity_id)"
                )
            )
    if settings.recover_jobs_on_startup:
        with SessionLocal() as db:
            db.execute(
                update(ImportJob)
                .where(ImportJob.status.in_([ImportJobStatus.pending, ImportJobStatus.running]))
                .values(status=ImportJobStatus.failed, error="Interrupted by backend restart")
            )
            db.execute(
                update(StravaWebhookJob)
                .where(StravaWebhookJob.status == WebhookJobStatus.running)
                .values(status=WebhookJobStatus.pending, error="Recovered after worker restart")
            )
            db.commit()


@app.get("/health")
def health():
    return {"ok": True}


@app.post("/auth/strava/connect")
def connect_strava():
    return {"url": oauth_url()}


@app.get("/auth/strava/status", response_model=StravaStatusOut)
def strava_status(current_user: User = Depends(get_current_user)):
    return StravaStatusOut(
        connected=current_user.strava_connection is not None,
        athlete_name=current_user.display_name if current_user.strava_connection else None,
        athlete_id=current_user.strava_athlete_id if current_user.strava_connection else None,
    )


@app.get("/auth/strava/callback")
async def strava_callback(code: str, db: Session = Depends(get_db)):
    payload = await exchange_code(code)
    user = upsert_user_and_connection(db, payload)
    response = RedirectResponse(settings.frontend_url)
    response.set_cookie(
        key="session",
        value=create_session_token(user.id),
        httponly=True,
        samesite=settings.session_cookie_samesite,
        secure=settings.session_cookie_secure,
    )
    return response


def _is_local_request(request: Request) -> bool:
    """Whether Atlas runs on this computer and was opened from it."""
    local_hosts = {"localhost", "127.0.0.1", "::1"}
    return (
        urlsplit(settings.backend_url).hostname in local_hosts
        and request.url.hostname in local_hosts
        and request.client is not None
        and request.client.host in local_hosts
    )


@app.get("/auth/garmin/status", response_model=GarminStatusOut)
def garmin_status(current_user: User | None = Depends(get_optional_user)):
    key_configured = bool(settings.garmin_personal_api_key.strip())
    return GarminStatusOut(
        key_configured=key_configured,
        connected=key_configured and current_user is not None,
        athlete_name=current_user.display_name if current_user else None,
    )


@app.post("/auth/garmin/connect", response_model=GarminStatusOut)
async def connect_garmin(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    current_user: User | None = Depends(get_optional_user),
):
    """Check the Garmin key and sign in.

    Signing in used to rely on Strava. The atlas on this computer belongs to whoever is using it, so
    a local request is signed in as its one user, which is created for a new atlas.
    """
    if not current_user and not _is_local_request(request):
        raise HTTPException(status_code=403, detail="Garmin sign-in only works on the computer that runs Atlas")
    from .services.garmin import GarminClient, GarminError

    try:
        async with GarminClient(settings.garmin_personal_api_key):
            pass
    except GarminError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="Could not reach Garmin. Try again in a moment.") from exc

    if not current_user:
        users = db.scalars(select(User).limit(2)).all()
        if len(users) > 1:
            raise HTTPException(status_code=409, detail="This atlas has more than one user, so Atlas cannot tell who you are")
        current_user = users[0] if users else User(display_name="Athlete")
        db.add(current_user)
        db.commit()
    response.set_cookie(
        key="session",
        value=create_session_token(current_user.id),
        max_age=365 * 24 * 60 * 60,
        httponly=True,
        samesite=settings.session_cookie_samesite,
        secure=settings.session_cookie_secure,
    )
    return GarminStatusOut(key_configured=True, connected=True, athlete_name=current_user.display_name)


def _latest_active_import_job(db: Session, user_id: int) -> ImportJob | None:
    return db.scalar(
        select(ImportJob)
        .where(
            ImportJob.user_id == user_id,
            ImportJob.status.in_([ImportJobStatus.pending, ImportJobStatus.running]),
        )
        .order_by(ImportJob.created_at.desc())
        .limit(1)
    )


def _latest_import_job(db: Session, user_id: int) -> ImportJob | None:
    return db.scalar(select(ImportJob).where(ImportJob.user_id == user_id).order_by(ImportJob.created_at.desc()).limit(1))


def _is_stale_import_job(job: ImportJob) -> bool:
    reference_time = job.started_at or job.created_at
    return reference_time is not None and reference_time < datetime.utcnow() - timedelta(minutes=2)


def _fail_stale_import_job(db: Session, job: ImportJob) -> None:
    job.status = ImportJobStatus.failed
    job.error = "Sync was interrupted before it could finish"
    job.finished_at = datetime.utcnow()
    db.commit()


def _create_import_job(db: Session, user_id: int) -> ImportJob:
    job = ImportJob(user_id=user_id)
    db.add(job)
    db.commit()
    db.refresh(job)
    return job


@app.post("/sync/garmin", response_model=ImportJobOut)
async def sync_garmin(
    background_tasks: BackgroundTasks,
    full: bool = Query(default=False, description="Check your whole Garmin history, not just recent activities"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    active_job = _latest_active_import_job(db, current_user.id)
    if active_job:
        if not _is_stale_import_job(active_job):
            return active_job
        _fail_stale_import_job(db, active_job)
    job = _create_import_job(db, current_user.id)
    from .services.garmin_sync import run_garmin_sync

    background_tasks.add_task(run_garmin_sync, job.id, full=full)
    return job


@app.get("/sync/garmin/latest", response_model=ImportJobOut | None)
def latest_garmin_sync(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return _latest_import_job(db, current_user.id)


@app.post("/sync/strava", response_model=ImportJobOut)
async def sync_strava(
    background_tasks: BackgroundTasks,
    full: bool = Query(default=False),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    active_job = _latest_active_import_job(db, current_user.id)
    if active_job:
        if not _is_stale_import_job(active_job):
            return active_job
        _fail_stale_import_job(db, active_job)
    job = _create_import_job(db, current_user.id)
    from .services.imports import run_strava_sync

    background_tasks.add_task(run_strava_sync, job.id, current_user.id, full=full)
    return job


@app.get("/sync/strava/latest", response_model=ImportJobOut | None)
def latest_sync(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return _latest_import_job(db, current_user.id)


@app.post("/imports/strava/history", response_model=ImportJobOut)
async def import_history(
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return await sync_strava(background_tasks, True, db, current_user)


@app.get("/imports/strava/history/latest", response_model=ImportJobOut | None)
def latest_import(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return _latest_import_job(db, current_user.id)


@app.get("/map/coverage")
def get_coverage(
    start: datetime | None = Query(default=None, description="Only activities that started at or after this time"),
    end: datetime | None = Query(default=None, description="Only activities that started before this time"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if start or end:
        from .services.activity_sql import track_feature_collection

        return track_feature_collection(db, current_user.id, start, end)
    from .services.coverage_sql import coverage_feature_collection

    return coverage_feature_collection(db, current_user.id)


@app.get("/map/heatmap")
def get_heatmap(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from .services.heatmap import heatmap_feature_collection

    return heatmap_feature_collection(db, current_user.id)


@app.get("/map/activities", response_model=list[MapActivityOut])
def get_activities_near_point(
    longitude: float = Query(ge=-180, le=180),
    latitude: float = Query(ge=-90, le=90),
    radius_meters: float = Query(default=25, gt=0, le=50_000),
    atlas_type: list[ActivityType] | None = Query(default=None),
    start: datetime | None = Query(default=None),
    end: datetime | None = Query(default=None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from .services.activity_sql import activities_near_point

    return activities_near_point(
        db,
        current_user.id,
        longitude=longitude,
        latitude=latitude,
        radius_meters=radius_meters,
        atlas_types=atlas_type,
        start=start,
        end=end,
    )


@app.get("/map/stats", response_model=MapStatsOut)
def get_map_stats(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from .services.coverage_sql import total_unique_distance_meters

    return MapStatsOut(total_unique_distance_meters=total_unique_distance_meters(db, current_user.id))


@app.get("/activities", response_model=list[ActivityOut])
def list_activities(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return db.scalars(
        select(Activity).where(Activity.user_id == current_user.id).order_by(Activity.started_at.desc()).limit(100)
    ).all()


@app.post("/photos", response_model=PhotoOut)
async def create_photo(
    longitude: float = Form(...),
    latitude: float = Form(...),
    caption: str | None = Form(default=None),
    activity_id: int | None = Form(default=None),
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if activity_id:
        activity = db.get(Activity, activity_id)
        if not activity or activity.user_id != current_user.id:
            raise HTTPException(status_code=404, detail="Activity not found")
    from .services.storage import upload_photo

    image_url = await upload_photo(file)
    marker = PhotoMarker(
        user_id=current_user.id,
        activity_id=activity_id,
        image_url=image_url,
        caption=caption,
        longitude=longitude,
        latitude=latitude,
    )
    db.add(marker)
    db.commit()
    db.refresh(marker)
    return marker


@app.get("/photos", response_model=list[PhotoOut])
def list_photos(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return db.scalars(select(PhotoMarker).where(PhotoMarker.user_id == current_user.id)).all()


@app.patch("/photos/{photo_id}", response_model=PhotoOut)
def update_photo(
    photo_id: int,
    payload: PhotoUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    marker = db.get(PhotoMarker, photo_id)
    if not marker or marker.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Photo not found")
    if payload.longitude is not None:
        marker.longitude = payload.longitude
    if payload.latitude is not None:
        marker.latitude = payload.latitude
    if payload.caption is not None:
        marker.caption = payload.caption
    db.commit()
    db.refresh(marker)
    return marker


@app.delete("/photos/{photo_id}", status_code=204)
def delete_photo(
    photo_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    marker = db.get(PhotoMarker, photo_id)
    if not marker or marker.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Photo not found")
    image_url = marker.image_url
    db.delete(marker)
    db.commit()
    from .services.storage import delete_local_photo

    delete_local_photo(image_url)
    return Response(status_code=204)

@app.get("/webhooks/strava")
def verify_webhook(
    hub_mode: str = Query(alias="hub.mode"),
    hub_verify_token: str = Query(alias="hub.verify_token"),
    hub_challenge: str = Query(alias="hub.challenge"),
):
    if hub_mode != "subscribe" or hub_verify_token != settings.strava_verify_token:
        raise HTTPException(status_code=403, detail="Verification failed")
    return {"hub.challenge": hub_challenge}


def _verify_strava_signature(raw_body: bytes, header: str | None) -> bool:
    if not settings.strava_webhook_secret:
        return True
    if not header:
        return False
    try:
        parts = dict(part.split("=", 1) for part in header.split(","))
        timestamp = parts["t"]
        signature = parts["v1"]
    except (KeyError, ValueError):
        return False
    if abs(time.time() - int(timestamp)) > 300:
        return False
    signed_payload = timestamp.encode() + b"." + raw_body
    expected = hmac.new(settings.strava_webhook_secret.encode(), signed_payload, hashlib.sha256).hexdigest()
    return hmac.compare_digest(signature, expected)


@app.post("/webhooks/strava")
async def receive_webhook(request: Request, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    raw_body = await request.body()
    if not _verify_strava_signature(raw_body, request.headers.get("X-Strava-Signature")):
        raise HTTPException(status_code=401, detail="Invalid webhook signature")
    event = await request.json()
    from .services.webhooks import enqueue_webhook_job, process_pending_jobs

    job = enqueue_webhook_job(db, event)
    if job and settings.embedded_webhook_worker:
        background_tasks.add_task(process_pending_jobs, 1)
    return Response(status_code=200)

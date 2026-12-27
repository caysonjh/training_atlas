"""Date-aware map queries.

captured_geometries only holds the ground each activity was the *first* to cover, so it
cannot answer "where was I in June" or "what did I do on this road". Both questions are
answered from raw_tracks, which keeps every activity's full line.
"""

import json
from datetime import datetime, timezone

from sqlalchemy import text
from sqlalchemy.orm import Session

from ..models import ActivityType

MAX_NEARBY_ACTIVITIES = 100

# Activity.started_at is stored as UTC in a timestamp column without a time zone.
_DATE_RANGE = """
    and (cast(:start as timestamp) is null or activities.started_at >= cast(:start as timestamp))
    and (cast(:end as timestamp) is null or activities.started_at < cast(:end as timestamp))
"""


def to_naive_utc(value: datetime | None) -> datetime | None:
    if value is None or value.tzinfo is None:
        return value
    return value.astimezone(timezone.utc).replace(tzinfo=None)


def activity_properties(row) -> dict:
    """Map feature properties for a row with an activity's id, name, atlas_type and started_at."""
    return {
        "atlas_type": row.atlas_type,
        "activity_id": row.id,
        "name": row.name,
        "started_at": row.started_at.replace(tzinfo=timezone.utc).isoformat(),
    }


def track_feature_collection(db: Session, user_id: int, start: datetime | None, end: datetime | None) -> dict:
    """Full tracks of the activities that started in [start, end)."""
    rows = db.execute(
        text(
            f"""
            select activities.id, activities.name, activities.started_at, activities.atlas_type,
                ST_AsGeoJSON(raw_tracks.geometry) as geometry
            from raw_tracks
            join activities on activities.id = raw_tracks.activity_id
            where activities.user_id = :user_id
                and activities.atlas_type is not null
                and not activities.is_private
                {_DATE_RANGE}
            order by activities.started_at, activities.id
            """
        ),
        {"user_id": user_id, "start": to_naive_utc(start), "end": to_naive_utc(end)},
    ).all()
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": activity_properties(row),
                "geometry": json.loads(row.geometry),
            }
            for row in rows
        ],
    }


def activities_near_point(
    db: Session,
    user_id: int,
    *,
    longitude: float,
    latitude: float,
    radius_meters: float,
    atlas_types: list[ActivityType] | None = None,
    start: datetime | None = None,
    end: datetime | None = None,
) -> list[dict]:
    """Activities whose track passes within radius_meters of the point, newest first."""
    rows = db.execute(
        text(
            f"""
            with target as (
                select ST_SetSRID(ST_MakePoint(:longitude, :latitude), 4326)::geography as point
            )
            select activities.id, activities.name, activities.atlas_type, activities.started_at
            from target
            join raw_tracks on raw_tracks.geometry && ST_Buffer(target.point, :radius_meters * 1.1)::geometry
            join activities on activities.id = raw_tracks.activity_id
            where activities.user_id = :user_id
                and activities.atlas_type is not null
                and not activities.is_private
                and (cast(:atlas_types as text[]) is null
                     or activities.atlas_type::text = any(cast(:atlas_types as text[])))
                {_DATE_RANGE}
                and ST_DWithin(raw_tracks.geometry::geography, target.point, :radius_meters)
            order by activities.started_at desc, activities.id desc
            limit :limit
            """
        ),
        {
            "user_id": user_id,
            "longitude": longitude,
            "latitude": latitude,
            "radius_meters": radius_meters,
            "atlas_types": [item.value for item in atlas_types] if atlas_types else None,
            "start": to_naive_utc(start),
            "end": to_naive_utc(end),
            "limit": MAX_NEARBY_ACTIVITIES,
        },
    ).all()
    return [
        {
            "id": row.id,
            "name": row.name,
            "atlas_type": row.atlas_type,
            "started_at": row.started_at.replace(tzinfo=timezone.utc),
        }
        for row in rows
    ]

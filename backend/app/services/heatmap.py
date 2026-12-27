import json

from sqlalchemy import text
from sqlalchemy.orm import Session

# About 5 m: finer detail is hidden under the heatmap's line width, and dropping it keeps the payload small.
HEATMAP_SIMPLIFY_DEGREES = 0.00005


def heatmap_feature_collection(db: Session, user_id: int) -> dict:
    """Return one full track per mapped activity, so that repeated routes overlap when drawn."""
    rows = db.execute(
        text(
            """
            select
                activities.id,
                activities.name,
                activities.atlas_type,
                activities.started_at,
                ST_AsGeoJSON(ST_Simplify(raw_tracks.geometry, :simplify_degrees, true), 5) as geometry
            from raw_tracks
            join activities on activities.id = raw_tracks.activity_id
            where activities.user_id = :user_id
                and activities.atlas_type is not null
                and not activities.is_private
            order by activities.started_at, activities.id
            """
        ),
        {"user_id": user_id, "simplify_degrees": HEATMAP_SIMPLIFY_DEGREES},
    ).all()

    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {
                    "activity_id": activity_id,
                    "name": name,
                    "atlas_type": atlas_type,
                    "started_at": started_at.isoformat(),
                },
                "geometry": json.loads(geometry_json),
            }
            for activity_id, name, atlas_type, started_at, geometry_json in rows
            if geometry_json
        ],
    }

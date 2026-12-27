"""Write the finished map as one compressed file for the phone atlas.

    python -m app.phone_export data/phone/atlas.json.gz

Prints the file's fingerprint, which the phone uses to skip downloading a map it already has.
"""

import argparse
import gzip
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from .db import SessionLocal
from .models import Activity, User
from .services.heatmap import heatmap_feature_collection

# The most Cloudflare KV stores under one key.
MAX_BYTES = 25 * 1024 * 1024


def new_ground_feature_collection(db: Session, user_id: int) -> dict:
    """Unique coverage, with the activity that first covered each piece."""
    rows = db.execute(
        text(
            """
            select activities.id, activities.name, captured_geometries.atlas_type, activities.started_at,
                ST_AsGeoJSON(captured_geometries.geometry, 5) as geometry
            from captured_geometries
            join activities on activities.id = captured_geometries.source_activity_id
            where captured_geometries.user_id = :user_id and not activities.is_private
            order by captured_geometries.id
            """
        ),
        {"user_id": user_id},
    ).all()
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {
                    "activity_id": row.id,
                    "name": row.name,
                    "atlas_type": row.atlas_type,
                    "started_at": row.started_at.isoformat(),
                },
                "geometry": json.loads(row.geometry),
            }
            for row in rows
            if row.geometry
        ],
    }


def build_phone_atlas(db: Session, user_id: int) -> tuple[bytes, str]:
    """Return the compressed file and a fingerprint that changes only when the map does."""
    maps = {
        "heatmap": heatmap_feature_collection(db, user_id),
        "coverage": new_ground_feature_collection(db, user_id),
    }
    fingerprint = hashlib.sha256(json.dumps(maps, sort_keys=True).encode()).hexdigest()[:32]
    payload = {"generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), **maps}
    return gzip.compress(json.dumps(payload, separators=(",", ":")).encode()), fingerprint


def only_user(db: Session) -> int:
    ids = db.scalars(select(User.id).where(User.id.in_(select(Activity.user_id))).order_by(User.id)).all()
    if len(ids) != 1:
        found = "no saved activities" if not ids else f"more than one person's activities (ids {ids})"
        raise SystemExit(f"Found {found}. {'Sync first.' if not ids else 'Choose one with --user-id.'}")
    return ids[0]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("output", type=Path)
    parser.add_argument("--user-id", type=int)
    args = parser.parse_args()

    with SessionLocal() as db:
        content, fingerprint = build_phone_atlas(db, args.user_id or only_user(db))
    if len(content) > MAX_BYTES:
        raise SystemExit(f"The map is {len(content) / 1e6:.0f} MB compressed; free storage takes up to 25 MiB per file.")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(content)
    print(f"Map file: {len(content) / 1e6:.1f} MB compressed", file=sys.stderr)
    print(fingerprint)


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Add new Garmin activities to the phone map, without the computer that holds the atlas.

A scheduled Claude task runs this once a day, after the nightly Garmin sync:

    pip install shapely
    python3 scripts/update_phone_map.py key       # prints the hash that opens the updater
    python3 scripts/update_phone_map.py check     # lists activities the map lacks
    python3 scripts/update_phone_map.py publish   # adds the routes fetched for them

`publish` finds the routes in the saved results of the Garmin connector, or in
WORK/routes/<activity id>.json as [[latitude, longitude], ...].

It works out new ground as services/coverage_sql.py does. A map published from the
computer replaces this one; activities it lacks are then added again on the next run.
"""

import gzip
import hashlib
import json
import math
import secrets
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

UPDATER = "https://training-atlas-phone-upload.hamilton-cayson.workers.dev"
WORK = Path("/tmp/atlas-update")
RESULT_FOLDERS = ("/tmp/claude-tool-results", str(Path.home() / ".claude" / "projects"))
MOST_PER_RUN = 20  # Garmin allows about 100 downloads in a short while.

# Keep in step with SPORT_MAP in backend/app/services/garmin.py.
SPORTS = {
    "cycling": "road_cycling",
    "road_biking": "road_cycling",
    "mountain_biking": "mountain_biking",
    "downhill_biking": "mountain_biking",
    "enduro_mtb": "mountain_biking",
    "gravel_cycling": "gravel_biking",
    "cyclocross": "gravel_biking",
    "running": "running",
    "street_running": "running",
    "track_running": "running",
    "ultra_run": "running",
    "trail_running": "trail_running",
    "open_water_swimming": "open_water_swimming",
}
SAME_START_SECONDS = 60


def seconds(value: str) -> float:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return (parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)).timestamp()


def missing(atlas: dict, activities: list[dict]) -> list[dict]:
    """Activities the map should show but doesn't, oldest first."""
    shown = [seconds(track["properties"]["started_at"]) for track in atlas["heatmap"]["features"]]
    return [
        activity
        for activity in sorted(activities, key=lambda item: item["started_at"])
        if activity["type"] in SPORTS
        and activity["privacy"] != "private"
        and (activity["distance_km"] or 0) > 0
        and all(abs(start - seconds(activity["started_at"])) > SAME_START_SECONDS for start in shown)
    ]


def length_meters(line) -> float:
    total = 0.0
    for (lon1, lat1), (lon2, lat2) in zip(line, line[1:]):
        a = (
            math.sin(math.radians(lat2 - lat1) / 2) ** 2
            + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
        )
        total += 2 * 6371008.8 * math.asin(min(1, math.sqrt(a)))
    return total


def rounded(line) -> list[list[float]]:
    return [[round(lon, 5), round(lat, 5)] for lon, lat in line]


def add(atlas: dict, activity: dict, points: list[list[float]]) -> None:
    from shapely import LineString, MultiLineString, STRtree, unary_union

    route = LineString([(lon, lat) for lat, lon in points]).simplify(0.00002, preserve_topology=False)
    sport = SPORTS[activity["type"]]
    properties = {
        "activity_id": activity["id"],
        "name": activity["name"] or "Untitled activity",
        "atlas_type": sport,
        "started_at": activity["started_at"].replace(" ", "T"),
    }
    covered = [
        LineString(line)
        for feature in atlas["coverage"]["features"]
        if feature["properties"]["atlas_type"] == sport
        for line in feature["geometry"]["coordinates"]
        if len(line) > 1
    ]
    near = [covered[i] for i in STRtree(covered).query(route.buffer(0.001))]
    new = route.difference(unary_union(near).buffer(0.00003)) if near else route
    parts = [part for part in getattr(new, "geoms", [new]) if part.geom_type == "LineString" and not part.is_empty]
    parts = [part for part in parts if length_meters(part.coords) >= 10]

    # The whole route is drawn a little more simply than new ground, as in services/heatmap.py.
    whole = rounded(route.simplify(0.00005, preserve_topology=False).coords)
    atlas["heatmap"]["features"].append(
        {"type": "Feature", "properties": properties, "geometry": {"type": "LineString", "coordinates": whole}}
    )
    if parts:
        lines = [rounded(part.coords) for part in MultiLineString(parts).geoms]
        atlas["coverage"]["features"].append(
            {"type": "Feature", "properties": properties, "geometry": {"type": "MultiLineString", "coordinates": lines}}
        )


def pack(atlas: dict) -> tuple[bytes, str]:
    """The compressed map and its fingerprint, as backend/app/phone_export.py makes them."""
    maps = {key: atlas[key] for key in ("heatmap", "coverage")}
    fingerprint = hashlib.sha256(json.dumps(maps, sort_keys=True).encode()).hexdigest()[:32]
    payload = {"generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), **maps}
    return gzip.compress(json.dumps(payload, separators=(",", ":")).encode()), fingerprint


def read_garmin_result(text: str) -> tuple[int, list[list[float]]] | None:
    """The activity id and route in a saved garmin_activity_fit result."""
    try:
        data = json.loads(text)
        if isinstance(data, list):
            data = json.loads(data[0]["text"])
        return int(data["activity_id"]), [
            [sample["lat"], sample["lon"]]
            for sample in data["samples"]
            if sample.get("lat") is not None and sample.get("lon") is not None
        ]
    except (ValueError, KeyError, IndexError, TypeError):
        return None


def find_routes(wanted: dict[int, dict]) -> dict[int, list[list[float]]]:
    routes = {}
    for folder in RESULT_FOLDERS:
        for path in Path(folder).rglob("*"):
            if path.suffix not in {".json", ".txt"} or not path.is_file():
                continue
            text = path.read_text(errors="replace")
            found = read_garmin_result(text) if '"samples' in text or 'samples\\"' in text else None
            if found and found[0] in wanted and len(found[1]) > 1:
                routes[found[0]] = found[1]
    for activity_id, activity in wanted.items():
        path = WORK / "routes" / f"{activity_id}.json"
        if activity_id in routes or not path.exists():
            continue
        points = json.loads(path.read_text())
        # Copied by hand, so make sure nothing was dropped or mistyped.
        ratio = length_meters([(lon, lat) for lat, lon in points]) / 1000 / activity["distance_km"]
        if not 0.85 <= ratio <= 1.1:
            print(f"Skipped {activity_id}: the copied route is {ratio:.0%} of its real distance. Copy it again.")
            continue
        routes[activity_id] = points
    return routes


def call(method: str, path: str, body: bytes | None = None, headers: dict | None = None):
    request = urllib.request.Request(
        UPDATER + path,
        data=body,
        method=method,
        headers={"Authorization": f"Bearer {(WORK / 'key').read_text()}", "User-Agent": "atlas-update", **(headers or {})},
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return response.read(), response.headers
    except urllib.error.HTTPError as error:
        reason = error.read().decode(errors="replace")[:200]
        raise SystemExit(f"{method} {path} failed: {error.code} {reason}")


def main() -> None:
    command = sys.argv[1] if len(sys.argv) == 2 else ""
    WORK.mkdir(mode=0o700, exist_ok=True)
    if command == "key":
        key = secrets.token_hex(32)
        (WORK / "key").write_text(key)
        print(hashlib.sha256(key.encode()).hexdigest())
    elif command == "check":
        content, headers = call("GET", "/map")
        (WORK / "atlas.json.gz").write_bytes(content)
        (WORK / "fingerprint").write_text(headers["X-Fingerprint"])
        wanted = missing(json.loads(gzip.decompress(content)), json.loads(call("GET", "/activities")[0]))
        (WORK / "wanted.json").write_text(json.dumps(wanted[:MOST_PER_RUN]))
        if not wanted:
            print("Up to date. Nothing to add.")
        for activity in wanted[:MOST_PER_RUN]:
            print(activity["id"], activity["started_at"], activity["type"], f"{activity['distance_km']:.1f} km", activity["name"])
        if len(wanted) > MOST_PER_RUN:
            print(f"{len(wanted) - MOST_PER_RUN} more will wait for the next run.")
    elif command == "publish":
        atlas = json.loads(gzip.decompress((WORK / "atlas.json.gz").read_bytes()))
        wanted = {activity["id"]: activity for activity in json.loads((WORK / "wanted.json").read_text())}
        routes = find_routes(wanted)
        for activity_id, activity in wanted.items():
            if activity_id in routes:
                add(atlas, activity, routes[activity_id])
                print("Added", activity_id, activity["name"])
            else:
                print("No route for", activity_id, activity["name"])
        if not routes:
            raise SystemExit("Nothing was published.")
        content, fingerprint = pack(atlas)
        replaces = (WORK / "fingerprint").read_text()
        call("PUT", "/map", content, {"X-Fingerprint": fingerprint, "X-Replaces": replaces, "Content-Type": "application/gzip"})
        print(f"Published {len(atlas['heatmap']['features'])} routes, {len(content) / 1e6:.1f} MB.")
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    main()

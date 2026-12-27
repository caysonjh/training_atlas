import os
import uuid
from datetime import datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from app.auth import get_current_user
from app.db import Base, get_db
from app.main import app
from app.models import Activity, ActivityType, RawTrack, User

DATABASE_URL = os.environ.get("TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not DATABASE_URL, reason="needs PostGIS: set TEST_DATABASE_URL")

ROUTE = "SRID=4326;LINESTRING(-111.9 40.7, -111.89 40.71, -111.88 40.7)"


@pytest.fixture
def db():
    schema = f"heatmap_test_{uuid.uuid4().hex}"
    engine = create_engine(DATABASE_URL, connect_args={"options": f"-csearch_path={schema},public"})
    with engine.begin() as connection:
        connection.execute(text("CREATE EXTENSION IF NOT EXISTS postgis SCHEMA public"))
        connection.execute(text(f"CREATE SCHEMA {schema}"))
    try:
        Base.metadata.create_all(engine, checkfirst=False)
        with sessionmaker(bind=engine)() as session:
            yield session
    finally:
        with engine.begin() as connection:
            connection.execute(text(f"DROP SCHEMA {schema} CASCADE"))
        engine.dispose()


def add_track(db, user, number, atlas_type=ActivityType.running, is_private=False):
    activity = Activity(
        user_id=user.id,
        strava_activity_id=number,
        name=f"Activity {number}",
        sport_type="Run",
        atlas_type=atlas_type,
        started_at=datetime(2026, 1, number),
        is_private=is_private,
        has_gps=True,
    )
    db.add(activity)
    db.flush()
    db.add(RawTrack(activity_id=activity.id, geometry=ROUTE))
    return activity


def test_heatmap_returns_every_pass_of_a_repeated_route(db):
    me, other = User(display_name="Me"), User(display_name="Other")
    db.add_all([me, other])
    db.flush()
    second = add_track(db, me, 2)
    first = add_track(db, me, 1)
    ride = add_track(db, me, 3, ActivityType.road_cycling)
    add_track(db, me, 4, is_private=True)
    add_track(db, me, 5, atlas_type=None)
    add_track(db, other, 6)
    db.commit()

    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: me
    try:
        features = TestClient(app).get("/map/heatmap").json()["features"]
    finally:
        app.dependency_overrides.clear()

    assert [feature["properties"]["activity_id"] for feature in features] == [first.id, second.id, ride.id]
    assert features[0]["geometry"] == features[1]["geometry"]
    assert features[0]["geometry"]["type"] == "LineString"
    assert features[0]["properties"] == {
        "activity_id": first.id,
        "name": "Activity 1",
        "atlas_type": "running",
        "started_at": "2026-01-01T00:00:00",
    }


def test_heatmap_requires_sign_in(db):
    app.dependency_overrides[get_db] = lambda: db
    try:
        assert TestClient(app).get("/map/heatmap").status_code == 401
    finally:
        app.dependency_overrides.clear()

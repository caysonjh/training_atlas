"""Runs against a throwaway PostGIS database: set TEST_DATABASE_URL to enable."""

import os
from datetime import datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from app.auth import get_current_user
from app.db import Base, get_db, sqlalchemy_database_url
from app.main import app
from app.models import Activity, ActivityType, User
from app.services.coverage_sql import persist_track_and_new_coverage

TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not TEST_DATABASE_URL, reason="TEST_DATABASE_URL is not set")

ROAD = [[40.0, -111.0], [40.0, -110.99]]
ELSEWHERE = [[41.0, -111.0], [41.0, -110.99]]
ON_ROAD = {"longitude": -110.995, "latitude": 40.0}


@pytest.fixture
def client():
    engine = create_engine(sqlalchemy_database_url(TEST_DATABASE_URL))
    with engine.connect() as connection:
        # Everything, including the tables, is rolled back at the end of the test.
        transaction = connection.begin()
        connection.execute(text("create schema atlas_test"))
        connection.execute(text("create extension if not exists postgis"))
        connection.execute(text("set local search_path to atlas_test, public"))
        Base.metadata.create_all(connection)
        db = sessionmaker(bind=connection, autoflush=False)()
        user, other = User(display_name="Me"), User(display_name="Someone else")
        db.add_all([user, other])
        db.flush()
        rides = [
            (user, "First ride", ActivityType.road_cycling, datetime(2024, 6, 1, 12), ROAD, False),
            (user, "Repeat ride", ActivityType.road_cycling, datetime(2025, 6, 1, 12), ROAD, False),
            (user, "Road run", ActivityType.running, datetime(2025, 7, 1, 5, 30), ROAD, False),
            (user, "Far ride", ActivityType.road_cycling, datetime(2025, 8, 1, 12), ELSEWHERE, False),
            (user, "Private ride", ActivityType.road_cycling, datetime(2025, 6, 2, 12), ROAD, True),
            (other, "Not mine", ActivityType.road_cycling, datetime(2025, 6, 1, 12), ROAD, False),
        ]
        for number, (owner, name, atlas_type, started_at, points, is_private) in enumerate(rides):
            activity = Activity(
                user_id=owner.id,
                strava_activity_id=number,
                name=name,
                sport_type="Any",
                atlas_type=atlas_type,
                started_at=started_at,
                is_private=is_private,
                has_gps=True,
            )
            db.add(activity)
            db.flush()
            persist_track_and_new_coverage(db, activity, points)
        app.dependency_overrides[get_db] = lambda: db
        app.dependency_overrides[get_current_user] = lambda: user
        # Not used as a context manager, so the app's startup hook leaves the real database alone.
        yield TestClient(app)
        app.dependency_overrides.clear()
        db.close()
        transaction.rollback()
    engine.dispose()


def feature_names(response):
    assert response.status_code == 200, response.text
    return [feature["properties"]["name"] for feature in response.json()["features"]]


def names(response):
    assert response.status_code == 200, response.text
    return [activity["name"] for activity in response.json()]


def test_unfiltered_coverage_stays_deduplicated(client):
    response = client.get("/map/coverage")
    assert feature_names(response) == ["First ride", "Road run", "Far ride"]
    assert response.json()["features"][0]["properties"]["started_at"] == "2024-06-01T12:00:00+00:00"


def test_date_range_includes_repeats_of_older_routes(client):
    response = client.get("/map/coverage", params={"start": "2025-01-01T00:00:00Z", "end": "2025-07-01T00:00:00Z"})
    assert feature_names(response) == ["Repeat ride"]


def test_date_range_can_be_open_ended(client):
    assert feature_names(client.get("/map/coverage", params={"start": "2025-07-01T00:00:00Z"})) == ["Road run", "Far ride"]
    assert feature_names(client.get("/map/coverage", params={"end": "2025-01-01T00:00:00Z"})) == ["First ride"]


def test_date_range_honours_the_offset_of_the_bounds(client):
    # 05:30 UTC on July 1 is still June 30 in Denver.
    june = {"start": "2025-06-01T00:00:00-06:00", "end": "2025-07-01T00:00:00-06:00"}
    assert feature_names(client.get("/map/coverage", params=june)) == ["Repeat ride", "Road run"]


def test_point_lists_every_activity_that_passed_newest_first(client):
    response = client.get("/map/activities", params=ON_ROAD)
    assert names(response) == ["Road run", "Repeat ride", "First ride"]
    assert response.json()[0]["started_at"] == "2025-07-01T05:30:00Z"


def test_point_respects_sport_and_dates(client):
    params = {**ON_ROAD, "atlas_type": "road_cycling", "start": "2025-01-01T00:00:00Z"}
    assert names(client.get("/map/activities", params=params)) == ["Repeat ride"]


def test_point_respects_radius(client):
    # About 111 m north of the road.
    nearby = {**ON_ROAD, "latitude": 40.001}
    assert names(client.get("/map/activities", params={**nearby, "radius_meters": 50})) == []
    assert len(names(client.get("/map/activities", params={**nearby, "radius_meters": 150}))) == 3

"""Runs against a throwaway PostGIS database: set TEST_DATABASE_URL to enable."""

import gzip
import json
import os
from datetime import datetime

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from app.db import Base, sqlalchemy_database_url
from app.models import Activity, ActivityType, User
from app.phone_export import build_phone_atlas, only_user
from app.services.coverage_sql import persist_track_and_new_coverage

DATABASE_URL = os.environ.get("TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not DATABASE_URL, reason="needs PostGIS: set TEST_DATABASE_URL")

ROUTE = [[40.5, -111.9], [40.51, -111.89], [40.5, -111.88]]


@pytest.fixture
def db():
    engine = create_engine(sqlalchemy_database_url(DATABASE_URL), connect_args={"options": "-csearch_path=phone_export_test,public"})
    with engine.begin() as connection:
        connection.execute(text("create extension if not exists postgis with schema public"))
        connection.execute(text("drop schema if exists phone_export_test cascade"))
        connection.execute(text("create schema phone_export_test"))
    Base.metadata.create_all(engine, checkfirst=False)
    with Session(engine) as session:
        yield session
    with engine.begin() as connection:
        connection.execute(text("drop schema phone_export_test cascade"))
    engine.dispose()


def add_activity(db, user, number, points, private=False):
    activity = Activity(
        user_id=user.id, strava_activity_id=number, name=f"Run {number}", sport_type="Run",
        atlas_type=ActivityType.running, started_at=datetime(2026, 1, number, 14), has_gps=True, is_private=private,
    )
    db.add(activity)
    db.flush()
    persist_track_and_new_coverage(db, activity, points)
    db.flush()


def test_export_has_every_track_but_new_ground_only_once(db):
    user = User(display_name="Sample")
    db.add(user)
    db.flush()
    add_activity(db, user, 1, ROUTE)
    add_activity(db, user, 2, ROUTE)
    add_activity(db, user, 3, [[40.6, -111.9], [40.61, -111.9]], private=True)

    content, fingerprint = build_phone_atlas(db, only_user(db))
    atlas = json.loads(gzip.decompress(content))

    assert [f["properties"]["activity_id"] for f in atlas["heatmap"]["features"]] == [1, 2]
    assert [f["properties"]["name"] for f in atlas["coverage"]["features"]] == ["Run 1"]
    assert atlas["coverage"]["features"][0]["properties"]["started_at"] == "2026-01-01T14:00:00"
    assert build_phone_atlas(db, user.id)[1] == fingerprint

    add_activity(db, user, 4, [[40.7, -111.9], [40.71, -111.9]])
    assert build_phone_atlas(db, user.id)[1] != fingerprint


def test_refuses_to_guess_whose_map_to_publish(db):
    with pytest.raises(SystemExit, match="no saved activities"):
        only_user(db)
    for number in (1, 2):
        user = User(display_name=f"Person {number}")
        db.add(user)
        db.flush()
        add_activity(db, user, number, ROUTE)
    with pytest.raises(SystemExit, match="--user-id"):
        only_user(db)

import io
import os
import uuid
import zipfile
from datetime import datetime, timezone

import httpx
import pytest
from fastapi.testclient import TestClient
from garmin_fit_sdk import Encoder, Profile
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import sessionmaker

from app import main
from app.config import settings
from app.db import Base, get_db, sqlalchemy_database_url
from app.models import Activity, ActivityType, GarminImportFailure, ImportJob, RawTrack, User
from app.services import garmin_sync
from app.services.garmin import GarminClient, activity_from_payload, track_points

TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL")
needs_postgis = pytest.mark.skipif(not TEST_DATABASE_URL, reason="needs PostGIS: set TEST_DATABASE_URL")


def fit_archive(points):
    encoder = Encoder()
    encoder.write_mesg({"mesg_num": Profile["mesg_num"]["FILE_ID"], "type": "activity", "manufacturer": "garmin"})
    for second, point in enumerate(points):
        record = {"mesg_num": Profile["mesg_num"]["RECORD"], "timestamp": 1_000_000_000 + second, "heart_rate": 120}
        if point:
            record["position_lat"], record["position_long"] = (round(value * 2**31 / 180) for value in point)
        encoder.write_mesg(record)
    return archive("1_ACTIVITY.fit", encoder.close())


def archive(name, content):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as files:
        files.writestr(name, bytes(content))
    return buffer.getvalue()


def payload(activity_id, start, sport="running", latitude=40.0, privacy="groups"):
    return {
        "activityId": activity_id,
        "activityName": f"Garmin {activity_id}",
        "startTimeGMT": start,
        "activityType": {"typeKey": sport},
        "privacy": {"typeKey": privacy},
        "startLatitude": latitude,
    }


class FakeGarmin:
    def __init__(self, activities):
        self.activities = activities
        self.broken = set()
        self.limit_reached_at = None
        self.key_status = 200
        self.downloads = []
        self.searches = []

    def __call__(self, request):
        path = request.url.path
        if path.endswith("/token"):
            assert request.headers["Authorization"] == "ApiKey key"
            return httpx.Response(self.key_status, text="token")
        assert request.headers["Authorization"] == "Bearer token"
        if path.endswith("/search/activities"):
            query = request.url.params
            self.searches.append(dict(query))
            newest_first = sorted(self.activities, key=lambda item: item["startTimeGMT"], reverse=True)
            found = [item for item in newest_first if item["startTimeGMT"] >= query.get("startDate", "")]
            start = int(query["start"])
            return httpx.Response(200, json=found[start : start + int(query["limit"])])
        activity_id = int(path.rsplit("/", 1)[-1])
        self.downloads.append(activity_id)
        if activity_id == self.limit_reached_at:
            return httpx.Response(429)
        if activity_id in self.broken:
            return httpx.Response(500)
        latitude = 40 + activity_id / 100
        return httpx.Response(200, content=fit_archive([None, [latitude, -111.0], [latitude, -110.99]]))

    def client(self):
        return GarminClient("key", transport=httpx.MockTransport(self))


def test_fit_points_skip_records_without_a_position():
    points = track_points(fit_archive([None, [40.5, -111.8], [-33.25, 151.0]]))
    assert points == [pytest.approx([40.5, -111.8]), pytest.approx([-33.25, 151.0])]


def test_gpx_and_tcx_uploads_are_read():
    gpx = b'<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg><trkpt lat="40.5" lon="-111.8"/></trkseg></trk></gpx>'
    tcx = (
        b'<a xmlns="urn:tcx"><Trackpoint><Position><LatitudeDegrees>40.5</LatitudeDegrees>'
        b"<LongitudeDegrees>-111.8</LongitudeDegrees></Position></Trackpoint></a>"
    )
    assert track_points(archive("1.gpx", gpx)) == [[40.5, -111.8]]
    assert track_points(archive("1.tcx", tcx)) == [[40.5, -111.8]]


def test_activity_fields():
    activity = activity_from_payload(1, payload(7, "2026-12-26 16:46:37", "road_biking", privacy="private"))
    assert activity.atlas_type == ActivityType.road_cycling
    assert activity.started_at == datetime(2026, 12, 26, 16, 46, 37, tzinfo=timezone.utc)
    assert activity.is_private and activity.has_gps
    assert activity_from_payload(1, payload(8, "2026-12-26 16:46:37", "indoor_cycling", None)).atlas_type is None


@pytest.fixture
def db(monkeypatch):
    schema = f"garmin_test_{uuid.uuid4().hex}"
    engine = create_engine(
        sqlalchemy_database_url(TEST_DATABASE_URL), connect_args={"options": f"-csearch_path={schema},public"}
    )
    with engine.begin() as connection:
        connection.execute(text("CREATE EXTENSION IF NOT EXISTS postgis SCHEMA public"))
        connection.execute(text(f"CREATE SCHEMA {schema}"))
    try:
        Base.metadata.create_all(engine, checkfirst=False)
        sessions = sessionmaker(bind=engine, autoflush=False)
        monkeypatch.setattr(garmin_sync, "SessionLocal", sessions)
        with sessions() as session:
            yield session
    finally:
        with engine.begin() as connection:
            connection.execute(text(f"DROP SCHEMA {schema} CASCADE"))
        engine.dispose()


@pytest.fixture
def user(db):
    user = User(display_name="Me", strava_athlete_id=5)
    db.add(user)
    db.commit()
    return user


async def sync(db, user, garmin, **kwargs):
    job = ImportJob(user_id=user.id)
    db.add(job)
    db.commit()
    await garmin_sync.run_garmin_sync(job.id, client=garmin.client(), **kwargs)
    db.expire_all()
    return job


def saved_ids(db):
    return db.scalars(select(Activity.garmin_activity_id).order_by(Activity.started_at)).all()


@needs_postgis
@pytest.mark.asyncio
async def test_sync_imports_once(db, user):
    garmin = FakeGarmin(
        [
            payload(2, "2026-12-02 10:00:00"),
            payload(1, "2026-12-01 10:00:00"),
            payload(3, "2026-12-03 10:00:00", "strength_training", None),
            payload(4, "2026-12-04 10:00:00", privacy="private"),
        ]
    )
    job = await sync(db, user, garmin)
    assert (job.status.value, job.activities_imported, job.activities_with_new_coverage, job.error) == ("completed", 4, 2, None)
    assert garmin.downloads == [1, 2]

    again = await sync(db, user, garmin)
    assert (again.activities_seen, again.activities_imported) == (4, 0)
    assert garmin.downloads == [1, 2]
    assert garmin.searches[-1]["startDate"] == "2026-11-04"


@needs_postgis
@pytest.mark.asyncio
async def test_activity_from_strava_is_linked_not_duplicated(db, user):
    def strava(number, start):
        return Activity(
            user_id=user.id,
            strava_activity_id=number,
            name=f"Strava {number}",
            sport_type="Run",
            atlas_type=ActivityType.running,
            started_at=start,
            has_gps=True,
        )

    mapped, without_track = strava(91, datetime(2026, 12, 1, 10)), strava(92, datetime(2026, 12, 2, 10))
    db.add_all([mapped, without_track])
    db.flush()
    db.add(RawTrack(activity_id=mapped.id, geometry="SRID=4326;LINESTRING(-111 40, -110.9 40)"))
    db.commit()

    garmin = FakeGarmin([payload(1, "2026-12-01 10:00:00"), payload(2, "2026-12-02 10:00:01"), payload(3, "2026-12-03 10:00:00")])
    job = await sync(db, user, garmin)
    assert job.activities_imported == 1
    assert saved_ids(db) == [1, 2, 3]
    assert (mapped.name, mapped.strava_activity_id) == ("Strava 91", 91)
    # The Strava copy that never got its track is completed from Garmin.
    assert garmin.downloads == [2, 3]


@needs_postgis
@pytest.mark.asyncio
async def test_failed_activity_is_retried_even_when_it_is_old(db, user):
    garmin = FakeGarmin([payload(1, "2026-01-01 10:00:00"), payload(2, "2026-12-02 10:00:00")])
    garmin.broken = {1}
    job = await sync(db, user, garmin)
    assert job.status.value == "completed"
    assert job.error.startswith("1 activity could not be imported")
    assert (job.activities_seen, job.activities_imported) == (2, 1)
    assert saved_ids(db) == [2]

    garmin.broken = set()
    job = await sync(db, user, garmin)
    assert (job.activities_imported, job.error) == (1, None)
    assert saved_ids(db) == [1, 2]
    assert db.scalars(select(GarminImportFailure)).all() == []


@needs_postgis
@pytest.mark.asyncio
async def test_interrupted_first_import_resumes(db, user):
    garmin = FakeGarmin([payload(number, f"2026-0{number}-01 10:00:00") for number in (1, 2, 3)])
    garmin.limit_reached_at = 2
    job = await sync(db, user, garmin)
    assert job.status.value == "failed" and "limit" in job.error
    assert saved_ids(db) == [1]

    garmin.limit_reached_at = None
    await sync(db, user, garmin)
    assert saved_ids(db) == [1, 2, 3]


@needs_postgis
@pytest.mark.asyncio
async def test_rejected_key_is_explained(db, user):
    garmin = FakeGarmin([])
    garmin.key_status = 401
    job = await sync(db, user, garmin)
    assert job.status.value == "failed" and "GARMIN_PERSONAL_API_KEY" in job.error


@pytest.mark.asyncio
async def test_listing_reads_every_page():
    garmin = FakeGarmin([payload(number, f"2026-01-{number:02} 10:00:00") for number in range(1, 6)])
    async with garmin.client() as client:
        listed = await client.list_activities(page_size=2)
    assert [item["activityId"] for item in listed] == [1, 2, 3, 4, 5]


@needs_postgis
def test_connect_signs_in_the_local_user_only_from_this_computer(db, user, monkeypatch):
    garmin = FakeGarmin([])
    monkeypatch.setattr(settings, "garmin_personal_api_key", "key")
    monkeypatch.setattr("app.services.garmin.GarminClient", lambda key: garmin.client())
    main.app.dependency_overrides[get_db] = lambda: db
    try:
        local = TestClient(main.app, base_url="http://localhost:8000", client=("127.0.0.1", 1))
        assert local.get("/auth/garmin/status").json()["connected"] is False
        assert local.post("/auth/garmin/connect").json()["athlete_name"] == "Me"
        assert local.get("/auth/garmin/status").json()["connected"] is True

        for base_url, client in [("http://localhost:8000", ("10.0.0.2", 1)), ("http://atlas.example", ("127.0.0.1", 1))]:
            remote = TestClient(main.app, base_url=base_url, client=client)
            assert remote.post("/auth/garmin/connect").status_code == 403
    finally:
        main.app.dependency_overrides.clear()

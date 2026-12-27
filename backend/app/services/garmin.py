"""Garmin Connect Personal API: https://developer.garmin.com/gc-developer-program/personal/

Follows Garmin's own client (https://github.com/garmin/connect-personal-api-python), which is not
used directly because it is synchronous and needs a newer Python than Atlas does.
"""

import io
import xml.etree.ElementTree as ElementTree
import zipfile
from datetime import date, datetime, timezone

import httpx
from garmin_fit_sdk import Decoder, Stream

from ..models import Activity, ActivityType

BASE_URL = "https://personal.connectapi.garmin.com"
TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token"
SEARCH_PATH = "/activitylist-service/activities/search/activities"
DOWNLOAD_PATH = "/download-service/files/activity/{activity_id}"

# Indoor, virtual and e-bike activities are left out, as they were with Strava.
SPORT_MAP = {
    "cycling": ActivityType.road_cycling,
    "road_biking": ActivityType.road_cycling,
    "mountain_biking": ActivityType.mountain_biking,
    "downhill_biking": ActivityType.mountain_biking,
    "enduro_mtb": ActivityType.mountain_biking,
    "gravel_cycling": ActivityType.gravel_biking,
    "cyclocross": ActivityType.gravel_biking,
    "running": ActivityType.running,
    "street_running": ActivityType.running,
    "track_running": ActivityType.running,
    "ultra_run": ActivityType.running,
    "trail_running": ActivityType.trail_running,
    "open_water_swimming": ActivityType.open_water_swimming,
}

SEMICIRCLES_TO_DEGREES = 180 / 2**31


class GarminError(Exception):
    """A problem that stops the whole sync, worded for the person using Atlas."""


def _check_access(response: httpx.Response) -> None:
    if response.status_code in {401, 403}:
        raise GarminError(
            "Garmin did not accept the API key. It may have expired: create a new one in Garmin Connect, "
            "update GARMIN_PERSONAL_API_KEY in .env and restart Atlas."
        )
    if response.status_code == 429:
        raise GarminError("Garmin's request limit was reached. Sync again later to continue where this stopped.")


class GarminClient:
    """Use as an async context manager; entering it exchanges the API key for an access token."""

    def __init__(self, api_key: str, transport: httpx.AsyncBaseTransport | None = None):
        self._api_key = api_key.strip()
        self._http = httpx.AsyncClient(base_url=BASE_URL, timeout=30, transport=transport)

    async def __aenter__(self) -> "GarminClient":
        try:
            if not self._api_key:
                raise GarminError("GARMIN_PERSONAL_API_KEY is not set in .env.")
            response = await self._http.post(TOKEN_PATH, headers={"Authorization": f"ApiKey {self._api_key}"})
            _check_access(response)
            response.raise_for_status()
        except BaseException:
            await self._http.aclose()
            raise
        self._http.headers["Authorization"] = f"Bearer {response.text.strip()}"
        return self

    async def __aexit__(self, *exc_info) -> None:
        await self._http.aclose()

    async def _get(self, path: str, **kwargs) -> httpx.Response:
        response = await self._http.get(path, **kwargs)
        _check_access(response)
        response.raise_for_status()
        return response

    async def list_activities(self, since: date | None = None, page_size: int = 100) -> list[dict]:
        """Summaries of every activity since a day, or of all of them, oldest first."""
        params: dict[str, str | int] = {"limit": page_size}
        if since:
            params["startDate"] = since.isoformat()
        by_id: dict[int, dict] = {}
        start = 0
        while True:
            response = await self._get(SEARCH_PATH, params={**params, "start": start})
            page = response.json() if response.content else []
            by_id.update((activity["activityId"], activity) for activity in page)
            if len(page) < page_size:
                return sorted(by_id.values(), key=lambda activity: activity["startTimeGMT"])
            start += page_size

    async def download(self, activity_id: int) -> bytes:
        """The original activity file, zipped."""
        response = await self._get(DOWNLOAD_PATH.format(activity_id=activity_id), headers={"Accept": "application/zip"})
        return response.content


def started_at(payload: dict) -> datetime:
    return datetime.fromisoformat(payload["startTimeGMT"]).replace(tzinfo=timezone.utc)


def activity_from_payload(user_id: int, payload: dict) -> Activity:
    sport_type = (payload.get("activityType") or {}).get("typeKey") or "unknown"
    return Activity(
        user_id=user_id,
        garmin_activity_id=payload["activityId"],
        name=(payload.get("activityName") or "Untitled activity")[:255],
        sport_type=sport_type[:80],
        atlas_type=SPORT_MAP.get(sport_type),
        started_at=started_at(payload),
        is_private=(payload.get("privacy") or {}).get("typeKey") == "private",
        has_gps=payload.get("startLatitude") is not None,
    )


def track_points(archive: bytes) -> list[list[float]]:
    """[latitude, longitude] points from a downloaded activity: FIT, or GPX/TCX if it was uploaded as one."""
    points: list[list[float]] = []
    readable = False
    with zipfile.ZipFile(io.BytesIO(archive)) as files:
        for name in files.namelist():
            suffix = name.lower().rsplit(".", 1)[-1]
            readable = readable or suffix in {"fit", "gpx", "tcx"}
            if suffix == "fit":
                points += _fit_points(files.read(name))
            elif suffix in {"gpx", "tcx"}:
                points += _xml_points(files.read(name))
    if not readable:
        raise ValueError("the download has no FIT, GPX or TCX file")
    return points


def _fit_points(content: bytes) -> list[list[float]]:
    messages, errors = Decoder(Stream.from_byte_array(bytearray(content))).read(
        convert_datetimes_to_dates=False, merge_heart_rates=False
    )
    points = [
        [record["position_lat"] * SEMICIRCLES_TO_DEGREES, record["position_long"] * SEMICIRCLES_TO_DEGREES]
        for record in messages.get("record_mesgs", [])
        if record.get("position_lat") is not None and record.get("position_long") is not None
    ]
    if errors and not points:
        raise ValueError(f"unreadable FIT file: {errors[0]}")
    return points


def _xml_points(content: bytes) -> list[list[float]]:
    points = []
    for element in ElementTree.fromstring(content.strip()).iter():
        tag = element.tag.rsplit("}", 1)[-1]
        if tag == "trkpt":
            points.append([float(element.attrib["lat"]), float(element.attrib["lon"])])
        elif tag == "Position":
            values = {child.tag.rsplit("}", 1)[-1]: float(child.text or "nan") for child in element}
            points.append([values["LatitudeDegrees"], values["LongitudeDegrees"]])
    return points

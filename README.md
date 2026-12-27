# Atlas

Atlas is a local-first private training map. It connects to Garmin, stores your activities in your own local Postgres/PostGIS database, and renders the unique roads/trails/water you have covered by sport.

The hosted Render/Supabase path is no longer the primary workflow. For this personal atlas, the reliable path is:

```text
Browser UI on localhost:3000
        ↓
FastAPI on localhost:8000
        ↓
Local Postgres + PostGIS
```

## What works in the local-first app

- Garmin's official [Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-api). Do not enter your Garmin password into Atlas.
- One-click **Sync Garmin** from the UI.
- For a new atlas, the first sync imports your Garmin GPS history. An atlas that was filled from Strava keeps its activities and continues from the newest one.
- Later syncs are incremental, with an overlap window to catch late uploads.
- Existing activities are skipped, so repeated syncs should be fast and idempotent.

## Requirements

- Docker Desktop, for local Postgres/PostGIS
- Python 3.11+
- Node.js 18+
- A Garmin Connect account

## Setup

1. Copy the environment template:

   ```bash
   cp .env.example .env
   ```

2. Create a key on Garmin Connect's [Personal API Key page](https://connect.garmin.com/app/settings/personalApiToken). Garmin shows it once and it expires after at most a year. Then edit `.env` and set:

   ```env
   GARMIN_PERSONAL_API_KEY=your_key
   BACKEND_URL=http://localhost:8000
   FRONTEND_URL=http://localhost:3000
   ```

3. Start the app:

   ```bash
   ./scripts/start_app.sh
   ```

4. Open:

   ```text
   http://localhost:3000
   ```

5. Click **Connect Garmin**, then **Sync Garmin**.

## Manual startup

If you do not want to use the launcher script:

```bash
docker compose up -d db

cd backend
python -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
uvicorn app.main:app --reload --port 8000
```

In a second terminal:

```bash
cd frontend
npm install
npm run dev
```

## Sync behavior

The main endpoint is:

```text
POST /sync/garmin
```

By default it performs an incremental sync:

1. Find the newest saved activity in the local database.
2. Ask Garmin for activities after that date minus `GARMIN_SYNC_OVERLAP_DAYS`.
3. Skip activities already saved locally. One that came from Strava is recognized by its start time and linked, not added again.
4. Download the original file only for new supported activities, oldest first.
5. Store only newly captured geometry.

An activity that cannot be imported is tried again on every later sync, however old it is.

To check your whole Garmin history and fill any gaps, use:

```text
POST /sync/garmin?full=true
```

The Strava endpoints are still in the backend, but the app no longer uses them.

## On your phone

`phone/` is a separate version of Atlas made for a phone. It has the atlas and heatmap, 3D terrain with a height slider, year and sport filters, and a tap to see every activity that passed a spot. It works while your computer is off, and opens without a signal once it has loaded.

The phone works out unique miles itself, from the full routes: ground within about 20 m of an earlier route is a repeat, and a road used for two sports counts once in the total. The desktop still counts anything more than about 3 m away as new, so its total is higher.

Your computer sends a finished copy of the map to your own free Cloudflare account. The database stays on your computer.

1. Use your existing Cloudflare account, or create a free [Cloudflare account](https://dash.cloudflare.com/sign-up).
2. With the Atlas database running, run:

   ```bash
   ./scripts/publish_phone.sh
   ```

   It asks you to sign in to Cloudflare the first time, then prints the phone's web address and passcode. Save the passcode.
3. Open the address on your phone and sign in. In Safari, use **Share → Add to Home Screen** to keep it as an app. If the new icon asks for the passcode again, enter it once more.

After a sync, send the new activities with `./scripts/publish_phone.sh --map-only`. To sign every phone out, run it with `--new-passcode`.

### Daily updates without your computer

A scheduled Claude task can add each day's new activities to the phone map. It reads the list of activities from the D1 database that a nightly Garmin sync fills, gets the missing routes through the Garmin connector, and adds them with `scripts/update_phone_map.py`. The file explains the steps, and `phone/worker/updater.ts` is the small Worker it talks to. These routes have at most 500 points each.

Publishing from your computer replaces the phone map with your computer's. Any activity in the D1 list that it lacks is added again on the next daily run.

What leaves your computer: activity names, dates, sports and routes. Private activities and photos are not sent. The map is only returned after signing in, and it can only be replaced through your Cloudflare login, or with a key that expires within minutes and that only your login can create. Map backgrounds come from [OpenFreeMap](https://openfreemap.org) and the public terrain tiles on AWS, so those services see which areas you look at.

To work on it: `cd phone && npm install && npm test`. `npm run dev` expects `npx wrangler dev` alongside it, with `PHONE_PASSCODE` set in `phone/.dev.vars`.

## Dates and activity details

Set **From** and **To** in the sidebar to show only activities from those days, in your own time zone. Click a line to list the activities that passed there, newest first. Both follow the sport toggles and work in the heatmap too.

With no dates set, the map shows unique coverage, where each line belongs to the first activity that covered it. With dates set, it shows the full track of every activity in the range, so routes you had already covered still appear.

The tests for this need a PostGIS database, and are skipped without one:

```bash
cd backend
TEST_DATABASE_URL=postgresql+psycopg://atlas:atlas@localhost:5432/atlas pytest
```

They work in a temporary schema that is rolled back, so your own data is not touched.

## Photo storage

Photo uploads are saved locally under `backend/data/photos/` and served by FastAPI at `/media/photos/...`. MinIO/S3 settings are legacy and are not required for the local-first workflow.

## Environment knobs

Useful local settings in `.env`:

```env
DATABASE_URL=postgresql+psycopg://atlas:atlas@localhost:5432/atlas
DB_SEARCH_PATH=public
BOOTSTRAP_POSTGIS_EXTENSION=true
CREATE_TABLES_ON_STARTUP=true
RECOVER_JOBS_ON_STARTUP=true
EMBEDDED_WEBHOOK_WORKER=false
GARMIN_SYNC_OVERLAP_DAYS=30
SESSION_COOKIE_SECURE=false
SESSION_COOKIE_SAMESITE=lax
```

## Notes

- Atlas maps exact traveled GPS paths rather than official road segments.
- Repeated routes do not visually thicken the atlas. Switch to **Heatmap** above the map to see where you train most: it draws every saved track, so repeated routes get darker.
- The heatmap reads `GET /map/heatmap`, a GeoJSON FeatureCollection with one track per mapped activity.
- Pool swims are ignored; only GPS-bearing open-water swims are mapped.
- Photo markers are uploaded manually and stored under `backend/data/photos/` in the local-first app.
- Future hosted deployment can still be revisited later, but local-first removes the Render memory and Supabase pooler failure modes from daily use.

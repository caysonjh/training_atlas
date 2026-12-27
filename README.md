# Atlas

Atlas is a local-first private training map. It connects to Strava, stores your activities in your own local Postgres/PostGIS database, and renders the unique roads/trails/water you have covered by sport.

The hosted Render/Supabase path is no longer the primary workflow. For this personal atlas, the reliable path is:

```text
Browser UI on localhost:3000
        ↓
FastAPI on localhost:8000
        ↓
Local Postgres + PostGIS
```

## What works in the local-first app

- Strava OAuth through the normal Strava API. Do not enter Strava username/password into Atlas.
- One-click **Sync Strava** from the UI.
- First sync imports your available Strava GPS history.
- Later syncs are incremental: Atlas asks Strava only for activities after your newest saved activity, with a small overlap window to avoid missing recent edits.
- Existing activities are skipped, so repeated syncs should be fast and idempotent.
- Webhooks are optional and not needed for the local-first workflow.

## Requirements

- Docker Desktop, for local Postgres/PostGIS
- Python 3.11+
- Node.js 18+
- A Strava API app

In Strava API settings, set the callback domain to:

```text
localhost
```

## Setup

1. Copy the environment template:

   ```bash
   cp .env.example .env
   ```

2. Edit `.env` and set:

   ```env
   STRAVA_CLIENT_ID=your_client_id
   STRAVA_CLIENT_SECRET=your_client_secret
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

5. Click **Connect Strava**, approve access, then click **Sync Strava**.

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
POST /sync/strava
```

By default it performs an incremental sync:

1. Find the newest saved Strava activity in the local database.
2. Ask Strava for activities after that date minus `STRAVA_SYNC_OVERLAP_DAYS`.
3. Skip activities already saved locally.
4. Fetch GPS streams only for new supported activities.
5. Store only newly captured geometry.

For repair/backfill work, the old full-history endpoint still exists:

```text
POST /imports/strava/history
```

It is intentionally not the primary UI action anymore.

## On your phone

`phone/` is a separate version of Atlas made for a phone. It has the atlas and heatmap, 3D terrain with a height slider, year and sport filters, and a tap to see every activity that passed a spot. It works while your computer is off, and opens without a signal once it has loaded.

Your computer sends a finished copy of the map to your own free Cloudflare account. The database stays on your computer.

1. Use your existing Cloudflare account, or create a free [Cloudflare account](https://dash.cloudflare.com/sign-up).
2. With the Atlas database running, run:

   ```bash
   ./scripts/publish_phone.sh
   ```

   It asks you to sign in to Cloudflare the first time, then prints the phone's web address and passcode. Save the passcode.
3. Open the address on your phone and sign in. In Safari, use **Share → Add to Home Screen** to keep it as an app. If the new icon asks for the passcode again, enter it once more.

After a sync, send the new activities with `./scripts/publish_phone.sh --map-only`. To sign every phone out, run it with `--new-passcode`.

What leaves your computer: activity names, dates, sports and routes. Private activities and photos are not sent. The map is only returned after signing in, and it can only be uploaded through your Cloudflare login. Map backgrounds come from [OpenFreeMap](https://openfreemap.org) and the public terrain tiles on AWS, so those services see which areas you look at.

To work on it: `cd phone && npm install && npm test`. `npm run dev` expects `npx wrangler dev` alongside it, with `PHONE_PASSCODE` set in `phone/.dev.vars`.

## Dates and activity details

Set **From** and **To** in the sidebar to show only activities from those days, in your own time zone. Click a line to list the activities that passed there, newest first. Both follow the sport toggles.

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
STRAVA_IMPORT_PAGE_SIZE=30
STRAVA_SYNC_OVERLAP_DAYS=7
STRAVA_FULL_IMPORT_EXISTING_STOP_AFTER=30
SESSION_COOKIE_SECURE=false
SESSION_COOKIE_SAMESITE=lax
```

## Notes

- Atlas maps exact traveled GPS paths rather than official road segments.
- Repeated routes do not visually thicken the atlas.
- Pool swims are ignored; only GPS-bearing open-water swims are mapped.
- Photo markers are uploaded manually and stored under `backend/data/photos/` in the local-first app.
- Future hosted deployment can still be revisited later, but local-first removes the Render memory and Supabase pooler failure modes from daily use.

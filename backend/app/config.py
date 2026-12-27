from pathlib import Path

from pydantic import AliasChoices, Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=ROOT_DIR / ".env", extra="ignore")

    database_url: str = "postgresql+psycopg://atlas:atlas@localhost:5432/atlas"
    secret_key: str = "change-me"
    frontend_url: str = "http://localhost:3000"
    backend_url: str = "http://localhost:8000"
    strava_client_id: str = Field(default="", validation_alias=AliasChoices("STRAVA_CLIENT_ID", "client_id"))
    strava_client_secret: str = Field(default="", validation_alias=AliasChoices("STRAVA_CLIENT_SECRET", "client_secret"))
    strava_verify_token: str = "change-me"
    strava_webhook_secret: str = ""
    garmin_personal_api_key: str = Field(default="", repr=False)
    garmin_sync_overlap_days: int = 30
    local_photo_dir: Path = ROOT_DIR / "backend" / "data" / "photos"
    media_photos_path: str = "/media/photos"
    # Legacy S3 settings are ignored in the local-first photo flow.
    s3_endpoint_url: str = "http://localhost:9000"
    s3_access_key: str = "minioadmin"
    s3_secret_key: str = "minioadmin"
    s3_bucket: str = "atlas-photos"
    s3_public_base_url: str = "http://localhost:9000/atlas-photos"
    db_search_path: str = "public"
    bootstrap_postgis_extension: bool = True
    create_tables_on_startup: bool = True
    recover_jobs_on_startup: bool = True
    embedded_webhook_worker: bool = True
    webhook_worker_poll_seconds: float = 5.0
    session_cookie_secure: bool = False
    session_cookie_samesite: str = "lax"
    db_pool_size: int = 5
    db_max_overflow: int = 0
    db_pool_timeout_seconds: int = 10
    strava_import_page_size: int = 200
    strava_sync_overlap_days: int = 7
    strava_full_import_existing_stop_after: int = 200
    coverage_lookup_degrees: float = 0.02
    captured_min_segment_meters: float = 10.0

    @field_validator("local_photo_dir", mode="before")
    @classmethod
    def resolve_local_photo_dir(cls, value):
        path = Path(value)
        return path if path.is_absolute() else ROOT_DIR / path


settings = Settings()

"""Application configuration (pydantic-settings).

Values come from the process environment first, then from the repo-root ``.env``.
Attribute names are the lower-case form of the keys in docs/API.md section 6.
"""

from __future__ import annotations

import os
import tempfile
from collections.abc import Mapping
from functools import lru_cache
from pathlib import Path

from pydantic import PrivateAttr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

APP_VERSION = "0.1.0"
SERVICE_NAME = "queryflow-api"
DEFAULT_SECRET_KEY = "change-me-in-local-only"
# Values that appear in this repository (.env.example history, docker-compose.yml). They are
# never used to sign tokens: startup replaces them with a generated key or refuses to start.
PLACEHOLDER_SECRET_KEYS: frozenset[str] = frozenset(
    {"", DEFAULT_SECRET_KEY, "local-compose-only-secret-key-change-me"}
)
UPLOAD_ALLOWED_TYPES: tuple[str, ...] = ("image/png", "image/jpeg", "image/webp", "image/gif")

# Serverless hosts (Vercel) accept request bodies up to 4.5 MB, so uploads are capped below that.
SERVERLESS_MAX_UPLOAD_MB = 4
# Database URLs injected by hosting platforms, used as the managed-mode admin URL when nothing
# QueryFlow-specific is configured. Direct (unpooled) URLs come first: provisioning and
# migrations use session-level advisory locks, which a transaction-mode pooler breaks.
ADMIN_URL_FALLBACK_KEYS: tuple[str, ...] = (
    "DATABASE_URL_UNPOOLED",       # Neon (Vercel Marketplace)
    "POSTGRES_URL_NON_POOLING",    # Vercel Postgres / Neon legacy names
    "DATABASE_URL",                # Neon pooled, Heroku, Railway, ...
    "POSTGRES_URL",
)


def is_serverless_env(environ: Mapping[str, str] | None = None) -> bool:
    """True on Vercel (it sets VERCEL=1 at build and run time) or when QF_SERVERLESS=1."""
    env = os.environ if environ is None else environ
    flag = str(env.get("QF_SERVERLESS", "")).strip().lower()
    if flag in ("1", "true", "yes", "on"):
        return True
    if flag in ("0", "false", "no", "off"):
        return False
    return bool(str(env.get("VERCEL", "")).strip())


def platform_admin_url(environ: Mapping[str, str] | None = None) -> tuple[str, str]:
    """(url, env var name) of the first platform-injected database URL, or ("", "").
    A custom Neon prefix (for example STORAGE_DATABASE_URL_UNPOOLED) is found as a last resort."""
    env = os.environ if environ is None else environ
    for key in ADMIN_URL_FALLBACK_KEYS:
        value = str(env.get(key) or "").strip()
        if value:
            return value, key
    for suffix in ("_DATABASE_URL_UNPOOLED", "_POSTGRES_URL_NON_POOLING", "_DATABASE_URL"):
        for key in sorted(k for k in env if k.upper().endswith(suffix)):
            if key.upper().startswith(("QF_", "PLATFORM_", "TARGET_")):
                continue
            value = str(env.get(key) or "").strip()
            if value.startswith(("postgres://", "postgresql://", "postgresql+")):
                return value, key
    return "", ""


def _find_repo_root() -> Path:
    """Repo root: QF_REPO_ROOT if set, else the directory holding services/api."""
    override = os.environ.get("QF_REPO_ROOT")
    if override:
        return Path(override).resolve()
    here = Path(__file__).resolve()
    # services/api/app/core/config.py -> parents[4] is the repo root
    for candidate in here.parents:
        if (candidate / "services" / "api").is_dir():
            return candidate
    return here.parents[2]


REPO_ROOT: Path = _find_repo_root()
API_ROOT: Path = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(REPO_ROOT / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    # Application
    app_env: str = "local"
    app_secret_key: str = DEFAULT_SECRET_KEY
    app_host: str = "127.0.0.1"
    app_port: int = 8000
    jwt_access_ttl_min: int = 720
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    log_level: str = "INFO"
    web_dist_dir: str = ""

    # Databases
    platform_database_url: str = ""
    target_reader_url: str = ""
    target_writer_url: str = ""
    target_owner_url: str = ""
    qf_embedded_pg: bool = False
    # Managed single-instance mode (hosted): admin URL of ONE PostgreSQL instance. When set (and
    # QF_EMBEDDED_PG=0) startup provisions the "university" database and the reader/writer roles
    # inside that instance and derives any of the four URLs above that are not set explicitly.
    qf_admin_database_url: str = ""
    qf_data_dir: str = ""
    qf_seed_demo: bool = True
    # Serverless host (Vercel): read-only code directory, one short-lived instance per burst of
    # traffic, 4.5 MB request bodies. Detected from VERCEL; QF_SERVERLESS=1/0 forces it.
    qf_serverless: bool = False

    # Model provider
    model_provider: str = "gemini"
    model_api_key: str = ""
    gemini_model: str = "gemini-flash-latest"
    gemini_vision_model: str = ""
    # Used only when the main model answers 429 "per-day quota exceeded"; "" disables the fallback.
    gemini_fallback_model: str = "gemini-flash-lite-latest"
    gemini_api_base: str = "https://generativelanguage.googleapis.com/v1beta"
    model_timeout_s: float = 90.0
    ai_rate_limit_per_min: int = 30

    # Uploads / retention
    upload_max_mb: int = 10
    upload_max_pixels: int = 40_000_000
    upload_dir: str = ""
    retain_uploads_days: int = 30
    # Also keep uploaded files (images, import staging) in the platform database, so another
    # server instance can read them. Unset = on for serverless hosts, off elsewhere.
    store_uploads_in_db: bool | None = None
    retain_sql_text: bool = True
    retain_prompts: bool = True

    # SQL limits
    sql_statement_timeout_ms: int = 5000
    sql_lock_timeout_ms: int = 2000
    sql_max_rows: int = 200
    sql_max_result_bytes: int = 2_000_000
    sql_max_query_chars: int = 20_000
    table_page_size_max: int = 200
    export_max_rows: int = 5000
    import_max_mb: int = 5
    import_max_rows: int = 5000

    @field_validator(
        "platform_database_url",
        "target_reader_url",
        "target_writer_url",
        "target_owner_url",
        "qf_admin_database_url",
        "model_api_key",
        "gemini_vision_model",
        "web_dist_dir",
        "qf_data_dir",
        "upload_dir",
        mode="before",
    )
    @classmethod
    def _strip(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else ("" if value is None else value)

    # Name of the platform variable the admin URL was taken from ("" when set explicitly).
    _admin_url_source: str = PrivateAttr(default="")

    @property
    def admin_url_source(self) -> str:
        return self._admin_url_source

    def model_post_init(self, __context: object) -> None:
        if is_serverless_env():
            self.qf_serverless = True
        if self.qf_serverless:
            # The deployed code directory is read-only; only the temp directory is writable.
            self.qf_embedded_pg = False
            self.upload_max_mb = max(1, min(self.upload_max_mb, SERVERLESS_MAX_UPLOAD_MB))
            self.import_max_mb = max(1, min(self.import_max_mb, SERVERLESS_MAX_UPLOAD_MB))
        if self.store_uploads_in_db is None:
            self.store_uploads_in_db = self.qf_serverless
        # Platform-injected database URLs (DATABASE_URL, POSTGRES_URL, ...) are only picked up on a
        # serverless host. Elsewhere those generic names often point at an unrelated database (a
        # developer shell, a CI runner), and managed provisioning creates roles and revokes PUBLIC
        # CONNECT on the database it is given.
        if (self.qf_serverless and not self.qf_embedded_pg and not self.qf_admin_database_url
                and not self.platform_database_url):
            url, source = platform_admin_url()
            if url:
                self.qf_admin_database_url = url
                self._admin_url_source = source
        if not self.qf_data_dir:
            if self.qf_serverless or not os.access(REPO_ROOT, os.W_OK):
                self.qf_data_dir = str(Path(tempfile.gettempdir()) / "queryflow")
            else:
                self.qf_data_dir = str(REPO_ROOT / ".qf-data")
        if not self.upload_dir:
            self.upload_dir = str(Path(self.qf_data_dir) / "uploads")
        if not self.web_dist_dir:
            self.web_dist_dir = str(REPO_ROOT / "apps" / "web" / "dist")
        if not self.gemini_vision_model:
            self.gemini_vision_model = self.gemini_model

    # Convenience (not configuration keys)
    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def is_production(self) -> bool:
        return self.app_env.lower() == "production"

    @property
    def data_dir_path(self) -> Path:
        return Path(self.qf_data_dir)

    @property
    def upload_dir_path(self) -> Path:
        return Path(self.upload_dir)

    @property
    def web_dist_path(self) -> Path:
        return Path(self.web_dist_dir)

    @property
    def infra_sql_dir(self) -> Path:
        override = os.environ.get("QF_INFRA_SQL_DIR")
        return Path(override) if override else REPO_ROOT / "infra" / "sql"

    @property
    def model_configured(self) -> bool:
        return bool(self.model_api_key)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()

"""Vercel / serverless deployment: platform database URLs, serverless defaults, lazy start-up
with a plain 503 while the database is missing, upload storage that survives a change of
server instance, and the repo-root Vercel files."""

from __future__ import annotations

import importlib.util
import io
import json
import re
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sql_helpers import commit_body, drop_sandbox_table, refresh_schema, unique
from sqlalchemy.dialects.postgresql.psycopg import PGDialect_psycopg
from sqlalchemy.engine import make_url

from app.core import config
from app.core.config import DEFAULT_SECRET_KEY, Settings, get_settings
from app.db import bootstrap
from app.db.session import unpooled_neon_url

REPO = Path(__file__).resolve().parents[3]
NEON_POOLED = ("postgresql://neondb_owner:npg_Secret123456@ep-cool-name-a1b2c3-pooler.us-east-1.aws.neon.tech"
               "/neondb?sslmode=require&channel_binding=require")
NEON_DIRECT = NEON_POOLED.replace("-pooler.", ".")
_PLATFORM_KEYS = ("DATABASE_URL_UNPOOLED", "POSTGRES_URL_NON_POOLING", "DATABASE_URL", "POSTGRES_URL",
                  "STORAGE_DATABASE_URL_UNPOOLED", "QF_ADMIN_DATABASE_URL", "PLATFORM_DATABASE_URL",
                  "TARGET_READER_URL", "TARGET_WRITER_URL", "TARGET_OWNER_URL", "QF_DATA_DIR", "UPLOAD_DIR",
                  "VERCEL", "QF_SERVERLESS", "UPLOAD_MAX_MB", "IMPORT_MAX_MB", "STORE_UPLOADS_IN_DB")


@pytest.fixture()
def clean_env(monkeypatch):
    for key in _PLATFORM_KEYS:
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("QF_EMBEDDED_PG", "0")
    return monkeypatch


def _settings(**env) -> Settings:
    return Settings(_env_file=None, **env)


# ------------------------------------------------------------------ configuration

def test_serverless_detection():
    assert config.is_serverless_env({"VERCEL": "1"}) is True
    assert config.is_serverless_env({}) is False
    assert config.is_serverless_env({"QF_SERVERLESS": "1"}) is True
    assert config.is_serverless_env({"VERCEL": "1", "QF_SERVERLESS": "0"}) is False


def test_platform_admin_url_order_and_custom_prefix():
    env = {"DATABASE_URL": "postgres://pooled", "DATABASE_URL_UNPOOLED": "postgres://direct",
           "POSTGRES_URL": "postgres://legacy"}
    assert config.platform_admin_url(env) == ("postgres://direct", "DATABASE_URL_UNPOOLED")
    assert config.platform_admin_url({"POSTGRES_URL": "postgres://x"}) == ("postgres://x", "POSTGRES_URL")
    assert config.platform_admin_url({"POSTGRES_URL_NON_POOLING": " postgres://y "})[0] == "postgres://y"
    assert config.platform_admin_url({"DATABASE_URL": "  "}) == ("", "")
    # A Neon custom prefix is found; QueryFlow's own variables and non-URLs are not.
    prefixed = {"STORAGE_DATABASE_URL_UNPOOLED": "postgresql://a:b@h/db", "TARGET_DATABASE_URL": "postgresql://no"}
    assert config.platform_admin_url(prefixed) == ("postgresql://a:b@h/db", "STORAGE_DATABASE_URL_UNPOOLED")
    assert config.platform_admin_url({"FOO_DATABASE_URL": "not a url"}) == ("", "")


def test_vercel_defaults(clean_env):
    clean_env.setenv("VERCEL", "1")
    clean_env.setenv("QF_EMBEDDED_PG", "1")  # ignored: there is no local PostgreSQL on Vercel
    clean_env.setenv("DATABASE_URL", NEON_POOLED)
    clean_env.setenv("DATABASE_URL_UNPOOLED", NEON_DIRECT)
    s = _settings()
    assert s.qf_serverless is True and s.qf_embedded_pg is False
    assert s.qf_admin_database_url == NEON_DIRECT and s.admin_url_source == "DATABASE_URL_UNPOOLED"
    tmp = Path(tempfile.gettempdir()).resolve()
    assert s.data_dir_path.resolve().is_relative_to(tmp)
    assert s.upload_dir_path.resolve().is_relative_to(tmp)
    assert s.upload_max_mb == 4 and s.import_max_mb == 4  # Vercel accepts bodies up to 4.5 MB
    assert s.store_uploads_in_db is True

    # Explicit values still win (within the serverless cap).
    clean_env.setenv("QF_ADMIN_DATABASE_URL", "postgresql://u:p@db.example/platform")
    clean_env.setenv("UPLOAD_MAX_MB", "2")
    clean_env.setenv("STORE_UPLOADS_IN_DB", "0")
    s = _settings()
    assert s.qf_admin_database_url == "postgresql://u:p@db.example/platform" and s.admin_url_source == ""
    assert s.upload_max_mb == 2 and s.store_uploads_in_db is False


def test_platform_url_does_not_override_explicit_or_embedded_setups(clean_env):
    clean_env.setenv("DATABASE_URL", NEON_POOLED)
    clean_env.setenv("QF_EMBEDDED_PG", "1")
    assert _settings().qf_admin_database_url == ""            # local embedded mode
    clean_env.setenv("QF_EMBEDDED_PG", "0")
    clean_env.setenv("PLATFORM_DATABASE_URL", "postgresql://u:p@platform/queryflow")
    assert _settings().qf_admin_database_url == ""            # Docker Compose (explicit URLs)
    clean_env.delenv("PLATFORM_DATABASE_URL")
    # Outside a serverless host a generic DATABASE_URL (developer shell, CI) is never provisioned.
    s = _settings()
    assert s.qf_admin_database_url == "" and s.admin_url_source == "" and s.qf_serverless is False
    assert s.upload_max_mb == 10 and s.store_uploads_in_db is False
    clean_env.setenv("QF_SERVERLESS", "1")
    s = _settings()
    assert s.qf_admin_database_url == NEON_POOLED and s.admin_url_source == "DATABASE_URL"


# ------------------------------------------------------------------ URLs

def test_unpooled_neon_url():
    assert unpooled_neon_url(NEON_POOLED) == NEON_DIRECT
    assert unpooled_neon_url(NEON_DIRECT) == NEON_DIRECT
    assert unpooled_neon_url("postgres://u:p@EP-X-POOLER.eu-central-1.aws.neon.tech:5432/db") == \
        "postgres://u:p@ep-x.eu-central-1.aws.neon.tech:5432/db"
    for other in ("postgresql://u:p@db-pooler.example.com/db", "postgresql://u:p@127.0.0.1:5432/db",
                  "postgresql://u:p@/db?host=/tmp/pg", ""):
        assert unpooled_neon_url(other) == other


def test_managed_urls_keep_host_and_query_parameters():
    admin = bootstrap.parse_admin_url(NEON_POOLED.replace("postgresql://", "postgres://"))
    assert admin.host == "ep-cool-name-a1b2c3.us-east-1.aws.neon.tech"   # direct host, not the pooler
    assert admin.drivername == "postgresql+psycopg"
    passwords = {bootstrap.READER_ROLE: "reader-pw", bootstrap.WRITER_ROLE: "writer-pw"}
    urls = bootstrap.managed_urls(admin, passwords)
    expected = {"PLATFORM_DATABASE_URL": ("neondb_owner", "neondb"), "TARGET_OWNER_URL": ("neondb_owner", "university"),
                "TARGET_READER_URL": ("queryflow_reader", "university"),
                "TARGET_WRITER_URL": ("queryflow_writer", "university")}
    assert set(urls) == set(expected)
    for key, (user, database) in expected.items():
        url = make_url(urls[key])
        assert (url.username, url.database, url.host) == (user, database, admin.host), key
        assert url.query == {"sslmode": "require", "channel_binding": "require"}, key
        # ...and the parameters reach libpq when SQLAlchemy connects.
        _, kwargs = PGDialect_psycopg().create_connect_args(url)
        assert kwargs["sslmode"] == "require" and kwargs["channel_binding"] == "require", key
    assert make_url(urls["TARGET_READER_URL"]).password == "reader-pw"


def test_parse_admin_url_rejects_non_postgres_urls_without_echoing_them():
    for bad in ("mysql://u:secret-pw@h/db", "not a url at all"):
        with pytest.raises(bootstrap.BootstrapConfigError) as excinfo:
            bootstrap.parse_admin_url(bad)
        assert "secret-pw" not in str(excinfo.value)


def test_derived_app_secret():
    first = bootstrap.derived_app_secret(NEON_DIRECT)
    assert first and len(first) >= 40
    assert first == bootstrap.derived_app_secret(NEON_POOLED)      # same on every instance and host form
    assert "npg_Secret123456" not in first
    assert first != bootstrap.derived_app_secret(NEON_DIRECT.replace("Secret123456", "Other1234567"))
    assert bootstrap.derived_app_secret("postgresql://u:short@h/db") is None
    assert bootstrap.derived_app_secret("postgresql://u@h/db") is None


def test_serverless_config_check(monkeypatch):
    monkeypatch.delenv("APP_SECRET_KEY", raising=False)
    base = get_settings().model_copy(update={
        "qf_serverless": True, "qf_admin_database_url": "", "platform_database_url": "",
        "target_reader_url": "", "target_writer_url": "", "target_owner_url": "",
        "app_secret_key": DEFAULT_SECRET_KEY,
    })
    with pytest.raises(bootstrap.BootstrapConfigError, match="Neon"):
        bootstrap._check_serverless_config(base)

    no_password = base.model_copy(update={"qf_admin_database_url": "postgresql://u@h/db"})
    with pytest.raises(bootstrap.BootstrapConfigError, match="APP_SECRET_KEY"):
        bootstrap._check_serverless_config(no_password)

    derived = base.model_copy(update={"qf_admin_database_url": NEON_DIRECT})
    bootstrap._check_serverless_config(derived)
    assert derived.app_secret_key == bootstrap.derived_app_secret(NEON_DIRECT)

    chosen = base.model_copy(update={"qf_admin_database_url": NEON_DIRECT, "app_secret_key": "a-private-key-123"})
    bootstrap._check_serverless_config(chosen)
    assert chosen.app_secret_key == "a-private-key-123"


# ------------------------------------------------------------------ lazy start-up

@pytest.fixture()
def not_started(client, monkeypatch):
    """Pretends this process has not started yet. Everything is restored afterwards
    (the session app stays bootstrapped)."""
    calls: list[int] = []
    monkeypatch.setattr(bootstrap, "_bootstrapped", False)
    monkeypatch.setattr(bootstrap, "_failure", None)
    from app.main import create_app

    return calls, TestClient(create_app())   # no ``with``: no lifespan event, like some hosts


def test_failed_start_answers_a_plain_503_and_retries_later(not_started, monkeypatch):
    calls, fresh = not_started

    def missing_database(**_):
        calls.append(1)
        raise bootstrap.BootstrapConfigError("No database is connected to this deployment.")

    monkeypatch.setattr(bootstrap, "bootstrap", missing_database)
    for path in ("/api/v1/health", "/api/v1/auth/login"):
        r = fresh.get(path) if path.endswith("health") else fresh.post(path, json={"email": "a@b.c", "password": "x"})
        assert r.status_code == 503, r.text
        error = r.json()["error"]
        assert error["code"] == "SERVICE_NOT_CONFIGURED"
        assert "isn't set up" in error["message"]
        assert error["details"]["server_note"] == "No database is connected to this deployment."
        assert int(r.headers["Retry-After"]) >= 1
        assert r.headers.get("X-Request-ID")
    assert len(calls) == 1, "a failed start must not be retried on every request"
    # Non-API paths (the web app) are not blocked.
    assert fresh.get("/login").status_code == 200

    # After the back-off the next request tries again, and succeeds.
    monkeypatch.setattr(bootstrap, "RETRY_AFTER_FAILURE_S", 0.0)

    def works(**_):
        calls.append(1)
        bootstrap._bootstrapped = True

    monkeypatch.setattr(bootstrap, "bootstrap", works)
    r = fresh.get("/api/v1/health")
    assert r.status_code == 200 and r.json()["status"] == "ok"
    assert len(calls) == 2
    assert bootstrap.bootstrap_failure() is None


def test_temporary_failure_is_reported_as_unavailable(not_started, monkeypatch):
    _, fresh = not_started

    def asleep(**_):
        raise ConnectionError("postgresql://admin:pw-that-must-not-leak@db/x is asleep")

    monkeypatch.setattr(bootstrap, "bootstrap", asleep)
    r = fresh.get("/api/v1/health")
    assert r.status_code == 503
    error = r.json()["error"]
    assert error["code"] == "SERVICE_UNAVAILABLE"
    assert "pw-that-must-not-leak" not in r.text and error["details"]["server_note"] == "ConnectionError"


def test_lifespan_failure_does_not_crash_the_app(not_started, monkeypatch):
    _, _ = not_started
    from app.main import create_app

    def broken(**_):
        raise bootstrap.BootstrapConfigError("APP_SECRET_KEY is not set.")

    monkeypatch.setattr(bootstrap, "bootstrap", broken)
    monkeypatch.setattr(bootstrap, "shutdown", lambda: None)
    with TestClient(create_app()) as fresh:   # runs the lifespan
        r = fresh.get("/api/v1/health")
        assert r.status_code == 503 and r.json()["error"]["code"] == "SERVICE_NOT_CONFIGURED"


def test_failure_reason_reaches_the_client(not_started, monkeypatch):
    _, fresh = not_started

    def no_key(**_):
        raise bootstrap.BootstrapConfigError("APP_SECRET_KEY is not set.", reason="secret_key")

    monkeypatch.setattr(bootstrap, "bootstrap", no_key)
    r = fresh.post("/api/v1/auth/login", json={"email": "a@b.c", "password": "x"})
    assert r.status_code == 503
    assert r.json()["error"]["details"]["reason"] == "secret_key"


def test_database_errors_are_classified():
    import psycopg
    from sqlalchemy import exc as sa_exc

    from app.main import is_database_unavailable

    refused = psycopg.OperationalError("connection failed: Connection refused")
    assert is_database_unavailable(refused)
    assert is_database_unavailable(sa_exc.OperationalError("SELECT 1", {}, refused))
    assert is_database_unavailable(psycopg.errors.AdminShutdown("terminating connection"))
    assert is_database_unavailable(psycopg.InterfaceError("the connection is closed"))
    # Statement / lock timeouts and ordinary bugs are not outages.
    assert not is_database_unavailable(psycopg.errors.QueryCanceled("canceling statement due to statement timeout"))
    assert not is_database_unavailable(sa_exc.ProgrammingError("SELECT x", {}, psycopg.errors.UndefinedColumn("x")))
    assert not is_database_unavailable(ValueError("boom"))


def test_database_lost_after_start_answers_a_plain_503(app):
    """The database stops answering after the server has started: requests get the same plain
    503 as a failed start, not a generic 500."""
    import psycopg
    from sqlalchemy import exc as sa_exc

    from app.api.v1.deps import get_db

    def gone():
        raise sa_exc.OperationalError("SELECT 1", {}, psycopg.OperationalError("server closed the connection"))
        yield  # pragma: no cover

    app.dependency_overrides[get_db] = gone
    try:
        raw = TestClient(app, raise_server_exceptions=False)   # no ``with``: the session app stays up
        r = raw.post("/api/v1/auth/login", json={"email": bootstrap.DEMO_EMAIL, "password": "whatever"})
    finally:
        app.dependency_overrides.pop(get_db, None)
    assert r.status_code == 503, r.text
    error = r.json()["error"]
    assert error["code"] == "SERVICE_UNAVAILABLE" and "database" in error["message"]
    assert r.headers["Retry-After"] == "5" and r.headers.get("X-Request-ID")


def test_migrations_skip_a_database_that_is_ahead():
    """A newer deployment (a Vercel Preview sharing the database) migrated past this code's head:
    start-up keeps the database as it is instead of failing."""
    cfg = bootstrap.alembic_config()
    assert bootstrap._revision_is_known(cfg, None)
    assert bootstrap._revision_is_known(cfg, bootstrap.head_revision())
    assert not bootstrap._revision_is_known(cfg, "9999_from_a_newer_deployment")


def test_role_passwords_do_not_depend_on_the_deployment_key():
    admin = bootstrap.parse_admin_url(NEON_DIRECT)
    production = bootstrap.role_password_key(admin, "production-key-1234567")
    preview = bootstrap.role_password_key(admin, "a-different-preview-key")
    assert production == preview      # Production and Preview set the same role passwords
    short = bootstrap.parse_admin_url("postgresql://u:short@h/db")
    assert bootstrap.role_password_key(short, "the-app-secret") == "the-app-secret"


# ------------------------------------------------------------------ uploads across instances

def test_import_survives_a_change_of_server_instance(demo_client, monkeypatch):
    """With STORE_UPLOADS_IN_DB the staged import is also kept in the database, so the commit
    works even when it runs on an instance that never saw the preview (no file on disk)."""
    monkeypatch.setattr(get_settings(), "store_uploads_in_db", True)
    fields = {"workspace_id": demo_client.context["workspace_id"], "connection_id": demo_client.context["connection_id"]}
    preview = demo_client.post("/imports/csv/preview", data=fields,
                               files={"file": ("moved.csv", io.BytesIO(b"name,score\nA,1\nB,2\n"), "text/csv")})
    assert preview.status_code == 200, preview.text
    body = preview.json()
    staged = get_settings().upload_dir_path / "imports" / demo_client.context["workspace_id"] / f"{body['import_id']}.json"
    assert staged.is_file()
    staged.unlink()   # "another instance": its temporary disk does not have the file

    table = unique("moved")
    try:
        done = demo_client.post("/imports/csv/commit", json=commit_body(demo_client, body, table))
        assert done.status_code == 201, done.text
        assert done.json()["rows_inserted"] == 2
    finally:
        drop_sandbox_table(table)
        refresh_schema(demo_client)


def test_stored_image_falls_back_to_the_database_copy(tmp_path, monkeypatch):
    from app.models import UploadedAsset
    from app.services import images

    monkeypatch.setattr(get_settings(), "upload_dir", str(tmp_path))
    asset = UploadedAsset(object_key="images/" + "a" * 36 + "/" + "b" * 32 + ".png", content=b"\x89PNG-db-copy")
    assert images.read_stored_image(asset) == b"\x89PNG-db-copy"
    asset.content = None
    assert images.read_stored_image(asset) is None


# ------------------------------------------------------------------ repo-root Vercel files

def _requirement_lines(path: Path) -> dict[str, str]:
    pins: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.split("#", 1)[0].strip()
        if line:
            name, _, version = line.partition("==")
            pins[re.sub(r"\[.*\]", "", name).lower()] = line
    return pins


def test_vercel_requirements_match_the_api_pins():
    api = _requirement_lines(REPO / "services" / "api" / "requirements.txt")
    vercel = _requirement_lines(REPO / "requirements.txt")
    local_only = {"pgserver", "pytest", "pytest-asyncio", "ruff", "uvicorn"}
    assert set(vercel) == set(api) - local_only
    for name, line in vercel.items():
        assert line == api[name], name
    # fastapi imports opentelemetry at start-up; an unpinned release could break every cold start.
    assert vercel["opentelemetry-api"].startswith("opentelemetry-api==")
    # The function's Python version is explicit, not Vercel's moving default.
    assert (REPO / ".python-version").read_text(encoding="utf-8").strip() == "3.12"


def test_vercel_json():
    cfg = json.loads((REPO / "vercel.json").read_text(encoding="utf-8"))
    assert cfg["framework"] is None and cfg["outputDirectory"] == "apps/web/dist"
    function = cfg["functions"]["api/index.py"]
    assert 60 <= function["maxDuration"] <= 300          # Vercel Hobby allows up to 300 s
    for pattern in function["includeFiles"].strip("{}").split(","):
        assert (REPO / pattern.split("/**")[0]).exists(), pattern
    rewrites = cfg["rewrites"]
    assert rewrites[0]["source"] == "/api/:path*" and rewrites[0]["destination"].startswith("/api/index?")
    spa = re.compile("^" + rewrites[-1]["source"] + "$")
    assert spa.match("/login") and spa.match("/data/public/students")
    assert not spa.match("/api/v1/health") and not spa.match("/assets/index-abc.js")
    assert (REPO / "api" / "index.py").is_file()
    assert not any((REPO / name).exists() for name in ("app.py", "main.py", "index.py", "server.py", "pyproject.toml")), \
        "a Python entry file at the repo root would make Vercel ignore api/index.py"


def test_vercel_entry_restores_the_original_path(monkeypatch):
    # The entry sets serverless defaults with setdefault; pre-set them so this test session is untouched.
    for key, value in (("QF_SERVERLESS", "0"), ("QF_REPO_ROOT", str(REPO)), ("APP_ENV", "test"),
                       ("QF_EMBEDDED_PG", "1"), ("QF_SEED_DEMO", "1")):
        monkeypatch.setenv(key, value)
    spec = importlib.util.spec_from_file_location("qf_vercel_entry", REPO / "api" / "index.py")
    entry = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(entry)

    rewritten = {"type": "http", "path": "/api/index", "raw_path": b"/api/index",
                 "query_string": b"__qf_path=/api/v1/tables/public.students&workspace_id=w%201&x=a%2Bb"}
    scope = entry._restore_path(rewritten)
    assert scope["path"] == "/api/v1/tables/public.students"
    assert scope["query_string"] == b"workspace_id=w%201&x=a%2Bb"     # other parameters keep their bytes

    # "+" and escapes in the path: "+" stays "+", %XX is decoded once, raw_path stays encoded.
    plus = {"type": "http", "path": "/api/index", "raw_path": b"/api/index",
            "query_string": b"a=1&__qf_path=/api/v1/x/a+b%20c"}
    scope = entry._restore_path(plus)
    assert scope["path"] == "/api/v1/x/a+b c" and scope["raw_path"] == b"/api/v1/x/a+b%20c"
    assert scope["query_string"] == b"a=1"
    encoded = {"type": "http", "path": "/api/index", "query_string": b"__qf_path=%2Fapi%2Fv1%2Fhealth"}
    scope = entry._restore_path(encoded)
    assert scope["path"] == "/api/v1/health" and scope["raw_path"] == b"/api/v1/health"

    original = {"type": "http", "path": "/api/v1/auth/login", "query_string": b"__qf_path=/api/v1/auth/login"}
    scope = entry._restore_path(original)
    assert scope["path"] == "/api/v1/auth/login" and scope["query_string"] == b""

    untouched = {"type": "http", "path": "/api/v1/health", "query_string": b"a=1"}
    assert entry._restore_path(untouched) is untouched

    r = TestClient(entry.app).get("/api/index", params={"__qf_path": "/api/v1/health"})
    assert r.status_code == 200 and r.json()["status"] == "ok"


def test_login_page_demo_buttons_use_the_seeded_accounts():
    page = (REPO / "apps" / "web" / "src" / "features" / "auth" / "LoginPage.tsx").read_text(encoding="utf-8")
    pairs = re.findall(r'email: "([^"]+)", password: "([^"]+)"', page)
    assert pairs == [(bootstrap.DEMO_EMAIL, bootstrap.DEMO_PASSWORD), (bootstrap.VIEWER_EMAIL, bootstrap.VIEWER_PASSWORD)]


def test_demo_and_viewer_sign_in(client):
    for email, password in ((bootstrap.DEMO_EMAIL, bootstrap.DEMO_PASSWORD),
                            (bootstrap.VIEWER_EMAIL, bootstrap.VIEWER_PASSWORD)):
        r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
        assert r.status_code == 200, r.text
        assert r.json()["access_token"] and r.json()["user"]["email"] == email

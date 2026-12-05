"""Database bootstrap.

Explicit mode (Docker Compose / hosted): PLATFORM_DATABASE_URL and the three
TARGET_*_URL values are provided; the target schema and roles were created by
``infra/sql/*.sql``. Embedded mode (``QF_EMBEDDED_PG=1``): start/reuse a local
PostgreSQL through ``pgserver`` under ``QF_DATA_DIR``, create the databases,
roles, schema and seed data, and derive the four URLs in memory. Managed mode
(``QF_ADMIN_DATABASE_URL``, hosted single instance): provision the "university"
database and the reader/writer roles inside one existing PostgreSQL instance and
derive the URLs that are not set explicitly (see ``provision_managed``).

All modes then run Alembic migrations to head and seed the demo accounts."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import threading
import time
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit

import psycopg
from psycopg import sql as pgsql
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core.config import API_ROOT, PLACEHOLDER_SECRET_KEYS, Settings, get_settings
from app.core.logging import get_logger, redact, register_secret
from app.core.security import hash_password
from app.db import session as platform_session
from app.db import targets
from app.models import User, Workspace, WorkspaceMember

log = get_logger("bootstrap")

PLATFORM_DB = "queryflow"
TARGET_DB = "university"
PLATFORM_OWNER_ROLE = "queryflow_owner"
TARGET_OWNER_ROLE = "db_owner"
READER_ROLE = "queryflow_reader"
WRITER_ROLE = "queryflow_writer"
SQL_FILES = ("01-university.sql", "02-roles.sql")
MIGRATION_LOCK_ID = 7_265_001  # advisory lock so parallel workers migrate once

DEMO_EMAIL = "demo@queryflow.test"
DEMO_PASSWORD = "demo-password-123"  # local test value (documented in README/.env.example)
VIEWER_EMAIL = "viewer@queryflow.test"
VIEWER_PASSWORD = "viewer-password-123"  # local test value
DEMO_WORKSPACE_NAME = "Demo Workspace"

_lock = threading.Lock()
_pg_server = None  # keeps the pgserver handle (and therefore the server) alive
_bootstrapped = False

# Lazy start-up (ensure_bootstrapped): some hosts do not deliver ASGI lifespan events, and a
# failed start must not take the whole process down. After a failure the next request retries
# once this many seconds have passed.
RETRY_AFTER_FAILURE_S = 10.0
_ensure_lock = threading.Lock()
_failure: dict | None = None


class BootstrapConfigError(RuntimeError):
    """The deployment is not configured (or not permitted) to run QueryFlow. The message is
    meant for whoever deploys the app and never contains a password. ``reason`` tells the web
    app which plain explanation to show: "no_database" (nothing connected yet), "secret_key"
    (APP_SECRET_KEY missing) or "setup" (anything else the owner has to fix)."""

    def __init__(self, message: str, *, reason: str = "setup") -> None:
        super().__init__(message)
        self.reason = reason


# --------------------------------------------------------------------------- #
# Embedded PostgreSQL
# --------------------------------------------------------------------------- #

def _load_local_secrets(data_dir: Path) -> dict:
    """Locally generated secrets live only under QF_DATA_DIR (never in the repo)."""
    path = data_dir / "secrets.json"
    data: dict = {}
    if path.exists():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            data = {}
    changed = False
    for key in ("platform_owner_password", "target_owner_password", "reader_password", "writer_password",
                "app_secret_key"):
        if not data.get(key):
            data[key] = secrets.token_urlsafe(32)
            changed = True
    if changed:
        data_dir.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
        os.replace(tmp, path)
    return data


def _generated_app_secret(data_dir: Path) -> str:
    """A random signing key kept in ``<QF_DATA_DIR>/app_secret.key`` (created on
    first use). Used when APP_SECRET_KEY was left at a placeholder that is
    published in this repository, so tokens are never signed with a known key."""
    path = data_dir / "app_secret.key"
    try:
        value = path.read_text(encoding="utf-8").strip()
    except OSError:
        value = ""
    if len(value) < 32:
        value = secrets.token_urlsafe(48)
        data_dir.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".key.tmp")
        tmp.write_text(value, encoding="utf-8")
        os.replace(tmp, path)
    return value


def _superuser_parts(uri: str) -> dict:
    """pgserver listens on 127.0.0.1:<port> on Windows and on a unix socket only on
    Linux/macOS, where its URI is ``postgresql://postgres:@/postgres?host=<socket dir>``."""
    parts = urlsplit(uri)
    query = parse_qs(parts.query)
    socket_dir = (query.get("host") or [""])[0]
    query_port = (query.get("port") or [""])[0]
    return {
        "host": parts.hostname or socket_dir or "127.0.0.1",
        "port": parts.port or (int(query_port) if query_port.isdigit() else 5432),
        "user": unquote(parts.username or "postgres"),
        "password": unquote(parts.password or ""),
    }


def _connect(base: dict, dbname: str, *, user: str | None = None, password: str | None = None) -> psycopg.Connection:
    return psycopg.connect(
        host=base["host"],
        port=base["port"],
        dbname=dbname,
        user=user or base["user"],
        password=(password if user else base["password"]) or None,
        autocommit=True,
        connect_timeout=15,
        application_name="queryflow-bootstrap",
    )


def _ensure_role(conn: psycopg.Connection, role: str, password: str) -> None:
    exists = conn.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", (role,)).fetchone()
    if not exists:
        conn.execute(
            pgsql.SQL(
                "CREATE ROLE {} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS"
            ).format(pgsql.Identifier(role))
        )
    _set_role_password(conn, role, password)


def _set_role_password(conn: psycopg.Connection, role: str, password: str) -> None:
    conn.execute(
        pgsql.SQL("ALTER ROLE {} LOGIN PASSWORD {}").format(pgsql.Identifier(role), pgsql.Literal(password))
    )


def _ensure_database(conn: psycopg.Connection, name: str, owner: str) -> bool:
    exists = conn.execute("SELECT 1 FROM pg_database WHERE datname = %s", (name,)).fetchone()
    if exists:
        return False
    conn.execute(
        pgsql.SQL("CREATE DATABASE {} OWNER {} ENCODING 'UTF8' TEMPLATE template0").format(
            pgsql.Identifier(name), pgsql.Identifier(owner)
        )
    )
    return True


def _apply_sql_file(conn: psycopg.Connection, path: Path) -> None:
    # No parameters -> simple query protocol, so a multi-statement script runs as-is.
    conn.execute(path.read_text(encoding="utf-8"))


def _url(base: dict, user: str, password: str, dbname: str) -> str:
    host = str(base["host"])
    if host.startswith("/"):  # unix socket directory (embedded PostgreSQL on Linux/macOS)
        return (
            f"postgresql+psycopg://{quote(user, safe='')}:{quote(password, safe='')}"
            f"@/{quote(dbname, safe='')}?host={quote(host, safe='/')}&port={base['port']}"
        )
    return (
        f"postgresql+psycopg://{quote(user, safe='')}:{quote(password, safe='')}"
        f"@{base['host']}:{base['port']}/{quote(dbname, safe='')}"
    )


def prune_stale_pg_users(server) -> None:
    """pgserver stops PostgreSQL when the last *registered* user process exits, but a
    hard-killed process never unregisters. Drop registrations of dead processes so
    the server can actually stop (best effort; relies on a pgserver internal)."""
    try:
        import psutil

        registry = server.global_process_id_list
        for pid in registry.get():
            if pid != os.getpid() and not psutil.pid_exists(pid):
                registry.get_and_remove(pid)
    except Exception as exc:  # noqa: BLE001 - never block startup/shutdown on housekeeping
        log.warning("could not prune stale embedded PostgreSQL registrations: %s", type(exc).__name__)


def _get_server_with_recovery(pgserver, pg_dir, attempts: int = 8, delay_s: float = 8.0):
    """pgserver gives PostgreSQL 10 s to start. After an unclean stop (terminal closed,
    process killed) crash recovery can take longer than that, so the first attempt times
    out while the postmaster is still recovering. Keep retrying: a later call finds the
    recovered server through postmaster.pid and reuses it."""
    import subprocess
    import time

    last: Exception | None = None
    for attempt in range(1, attempts + 1):
        try:
            return pgserver.get_server(pg_dir)
        except subprocess.TimeoutExpired as exc:
            last = exc
            # pgserver caches the half-started instance by path before it times out; a
            # later get_server() would return that object with no postmaster info. Drop it
            # so the next attempt builds a fresh handle and finds the recovering server.
            instances = getattr(getattr(pgserver, "PostgresServer", None), "_instances", None)
            if isinstance(instances, dict):
                for key in [k for k in instances if Path(k).resolve() == Path(pg_dir).resolve()]:
                    instances.pop(key, None)
            log.warning(
                "embedded PostgreSQL is still starting (crash recovery after an unclean stop?); "
                "retrying %s/%s",
                attempt,
                attempts,
            )
            time.sleep(delay_s)
    assert last is not None
    raise last


def start_embedded(settings: Settings) -> dict[str, str]:
    """Starts/reuses embedded PostgreSQL and provisions everything. Idempotent.
    Returns the four derived URLs (also applied to ``settings`` and os.environ)."""
    global _pg_server
    import pgserver  # imported lazily: not needed in explicit mode

    data_dir = settings.data_dir_path
    pg_dir = data_dir / "pg"
    pg_dir.mkdir(parents=True, exist_ok=True)
    local = _load_local_secrets(data_dir)
    for value in local.values():
        register_secret(value)

    log.info("starting embedded PostgreSQL under %s", pg_dir)
    _pg_server = _get_server_with_recovery(pgserver, pg_dir)
    prune_stale_pg_users(_pg_server)
    base = _superuser_parts(_pg_server.get_uri())

    with _connect(base, "postgres") as admin:
        _ensure_role(admin, PLATFORM_OWNER_ROLE, local["platform_owner_password"])
        _ensure_role(admin, TARGET_OWNER_ROLE, local["target_owner_password"])
        created_platform = _ensure_database(admin, PLATFORM_DB, PLATFORM_OWNER_ROLE)
        created_target = _ensure_database(admin, TARGET_DB, TARGET_OWNER_ROLE)
        # Only the platform owner may connect to the platform database.
        admin.execute(pgsql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(pgsql.Identifier(PLATFORM_DB)))
    if created_platform or created_target:
        log.info("created databases: platform=%s target=%s", created_platform, created_target)

    sql_dir = settings.infra_sql_dir
    # Schema + seed as the target owner, so the owner role owns the tables.
    with _connect(base, TARGET_DB, user=TARGET_OWNER_ROLE, password=local["target_owner_password"]) as owner:
        _apply_sql_file(owner, sql_dir / SQL_FILES[0])
    # Roles + privileges need CREATEROLE: run as the embedded superuser.
    with _connect(base, TARGET_DB) as admin:
        _apply_sql_file(admin, sql_dir / SQL_FILES[1])
        _set_role_password(admin, READER_ROLE, local["reader_password"])
        _set_role_password(admin, WRITER_ROLE, local["writer_password"])

    urls = {
        "PLATFORM_DATABASE_URL": _url(base, PLATFORM_OWNER_ROLE, local["platform_owner_password"], PLATFORM_DB),
        "TARGET_OWNER_URL": _url(base, TARGET_OWNER_ROLE, local["target_owner_password"], TARGET_DB),
        "TARGET_READER_URL": _url(base, READER_ROLE, local["reader_password"], TARGET_DB),
        "TARGET_WRITER_URL": _url(base, WRITER_ROLE, local["writer_password"], TARGET_DB),
    }
    for key, value in urls.items():
        # In memory only: the process environment (so a settings reload sees them)
        # and the cached settings object. Never written to disk.
        os.environ[key] = value
        setattr(settings, key.lower(), value)
    if settings.app_secret_key in PLACEHOLDER_SECRET_KEYS:
        # Local convenience: replace the well-known default with a generated key
        # that persists under QF_DATA_DIR so sessions survive restarts.
        settings.app_secret_key = local["app_secret_key"]
        os.environ["APP_SECRET_KEY"] = local["app_secret_key"]
    log.info("embedded PostgreSQL ready on %s:%s", base["host"], base["port"])
    return urls


def stop_embedded() -> None:
    """Stops the embedded server if this process started it (pgserver also does
    this at interpreter exit once the last user process is gone)."""
    global _pg_server
    server, _pg_server = _pg_server, None
    if server is not None:
        try:
            prune_stale_pg_users(server)
            server.cleanup()
        except Exception as exc:  # noqa: BLE001 - shutdown must not raise
            log.warning("embedded PostgreSQL cleanup failed: %s", type(exc).__name__)


# --------------------------------------------------------------------------- #
# Managed single-instance PostgreSQL (hosted: Render, Railway, Fly.io, ...)
# --------------------------------------------------------------------------- #

def derived_role_password(secret_key: str, role: str) -> str:
    """Deterministic password for a target role, derived from APP_SECRET_KEY, so a
    stateless host needs no extra secret storage. Rotating the key rotates it."""
    digest = hmac.new(
        secret_key.encode("utf-8"), f"queryflow/target-role/{role}/v1".encode(), hashlib.sha256
    ).digest()
    return base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")


def role_password_key(admin_url, app_secret_key: str) -> str:
    """Key the reader/writer role passwords are derived from: the admin database password when
    it is long enough, else APP_SECRET_KEY. Every deployment that shares the database (Vercel
    Production and Preview, two Render services) then sets the same role passwords, even when
    their APP_SECRET_KEY values differ; with a per-deployment key each cold start would reset the
    passwords and lock the other deployment's connections out. Knowing the admin password
    already grants full access, so this adds no exposure."""
    password = admin_url.password or ""
    if len(password) >= 12:
        return f"admin-password:{admin_url.username or ''}:{password}"
    return app_secret_key


def derived_app_secret(admin_database_url: str) -> str | None:
    """A stable signing key derived from the database password in the admin URL, for
    serverless hosts where APP_SECRET_KEY was not set. Every instance derives the same
    value, and nobody can derive it without the database password (which already grants
    full access). Rotating the database password rotates the key (everyone signs in again).
    Returns None when the URL carries no usable password."""
    from sqlalchemy.engine import make_url

    try:
        url = make_url(platform_session.normalize_db_url(admin_database_url))
    except Exception:  # noqa: BLE001 - never echo the URL
        return None
    password = url.password or ""
    if len(password) < 12:
        return None
    digest = hmac.new(
        password.encode("utf-8"), f"queryflow/app-secret/{url.username or ''}/v1".encode(), hashlib.sha256
    ).digest()
    return base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")


def managed_urls(admin_url, passwords: dict[str, str]) -> dict[str, str]:
    """The four application URLs derived from the managed-mode admin URL (a SQLAlchemy
    URL). Only user, password and database name change: host, port and the query string
    (sslmode, channel_binding, options, ...) are kept for every URL."""
    target_url = admin_url.set(database=TARGET_DB)

    def app_url(url) -> str:
        return url.set(drivername="postgresql+psycopg").render_as_string(hide_password=False)

    return {
        "PLATFORM_DATABASE_URL": app_url(admin_url),
        "TARGET_OWNER_URL": app_url(target_url),
        "TARGET_READER_URL": app_url(target_url.set(username=READER_ROLE, password=passwords[READER_ROLE])),
        "TARGET_WRITER_URL": app_url(target_url.set(username=WRITER_ROLE, password=passwords[WRITER_ROLE])),
    }


def parse_admin_url(raw: str):
    """QF_ADMIN_DATABASE_URL -> SQLAlchemy URL (psycopg driver, Neon pooled host switched to
    the direct host). Raises BootstrapConfigError; never echoes the URL."""
    from sqlalchemy.engine import make_url

    try:
        admin_url = make_url(platform_session.normalize_db_url(platform_session.unpooled_neon_url(raw)))
    except Exception:  # noqa: BLE001 - never echo the URL (it holds a password)
        raise BootstrapConfigError("QF_ADMIN_DATABASE_URL is not a valid PostgreSQL URL.") from None
    if not admin_url.drivername.startswith("postgresql"):
        raise BootstrapConfigError("QF_ADMIN_DATABASE_URL is not a valid PostgreSQL URL.")
    return admin_url


def provision_managed(settings: Settings) -> dict[str, str]:
    """Provisions QueryFlow inside ONE PostgreSQL instance reachable through
    ``QF_ADMIN_DATABASE_URL`` (a non-superuser role with CREATEDB + CREATEROLE is
    enough, which is what managed providers hand out).

    - The database named in the admin URL becomes the platform database.
    - Database "university" is created when missing and ``infra/sql/*.sql`` is
      applied to it as the admin role (which therefore is the target owner).
    - ``queryflow_reader`` / ``queryflow_writer`` are created when missing; their
      passwords are derived from the admin password (or APP_SECRET_KEY when that password
      is short, see role_password_key) and re-applied on every start.
    - CONNECT on the platform database is revoked from PUBLIC and the result is
      verified: the target roles must not be able to reach platform data.

    Idempotent and serialised with an advisory lock. Returns the four URLs; the
    caller decides where to apply them. Raises RuntimeError with an actionable
    message when the admin role lacks a privilege."""
    if settings.app_secret_key in PLACEHOLDER_SECRET_KEYS:
        raise BootstrapConfigError(
            "QF_ADMIN_DATABASE_URL requires APP_SECRET_KEY to be set to a private value "
            "(it signs sign-in tokens on every instance).",
            reason="secret_key",
        )
    admin_url = parse_admin_url(settings.qf_admin_database_url)
    platform_db = admin_url.database
    if not platform_db or not admin_url.username or not admin_url.host:
        raise BootstrapConfigError("QF_ADMIN_DATABASE_URL must include a user, a host and a database name.")
    if platform_db == TARGET_DB:
        raise BootstrapConfigError(
            f'QF_ADMIN_DATABASE_URL must point at the platform database, not at "{TARGET_DB}" '
            "(that name is reserved for the demo target database created next to it)."
        )
    register_secret(admin_url.password or "")
    passwords = {role: derived_role_password(role_password_key(admin_url, settings.app_secret_key), role)
                 for role in (READER_ROLE, WRITER_ROLE)}
    for value in passwords.values():
        register_secret(value)

    target_url = admin_url.set(database=TARGET_DB)

    def conninfo(url) -> str:
        return url.set(drivername="postgresql").render_as_string(hide_password=False)

    def connect(url) -> psycopg.Connection:
        return psycopg.connect(
            # 10 s covers a Neon compute waking from suspend (usually well under a second to a few
            # seconds) without holding the first request for long when the database is truly gone.
            conninfo(url), autocommit=True, connect_timeout=10, application_name="queryflow-bootstrap"
        )

    log.info("provisioning managed PostgreSQL (platform database %s, target database %s)", platform_db, TARGET_DB)
    try:
        with connect(admin_url) as admin:
            admin.execute("SELECT pg_advisory_lock(%s)", (MIGRATION_LOCK_ID + 2,))
            is_super, can_createdb, can_createrole = admin.execute(
                "SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user"
            ).fetchone()
            existing = {
                row[0]
                for row in admin.execute(
                    "SELECT rolname FROM pg_roles WHERE rolname = ANY(%s)", ([READER_ROLE, WRITER_ROLE],)
                )
            }
            for role, password in passwords.items():
                if role in existing:
                    _set_role_password(admin, role, password)
                    continue
                if not (is_super or can_createrole):
                    raise BootstrapConfigError(
                        f"The role in QF_ADMIN_DATABASE_URL cannot create the role {role} (it lacks CREATEROLE). "
                        "Create the roles yourself with infra/sql/02-roles.sql and set the four explicit "
                        "database URLs instead (see docs/DEPLOYMENT.md)."
                    )
                # Created with the final password, so the placeholder in 02-roles.sql is never live.
                admin.execute(
                    pgsql.SQL("CREATE ROLE {} LOGIN NOINHERIT PASSWORD {}").format(
                        pgsql.Identifier(role), pgsql.Literal(password)
                    )
                )
            has_target = admin.execute("SELECT 1 FROM pg_database WHERE datname = %s", (TARGET_DB,)).fetchone()
            if not has_target:
                if not (is_super or can_createdb):
                    raise BootstrapConfigError(
                        f'The role in QF_ADMIN_DATABASE_URL cannot create the database "{TARGET_DB}" (it lacks '
                        "CREATEDB). Create that database for this role, or set the four explicit database URLs "
                        "(see docs/DEPLOYMENT.md)."
                    )
                admin.execute(
                    pgsql.SQL("CREATE DATABASE {} ENCODING 'UTF8' TEMPLATE template0").format(
                        pgsql.Identifier(TARGET_DB)
                    )
                )
                log.info("created target database %s", TARGET_DB)

            with connect(target_url) as target:
                sql_dir = settings.infra_sql_dir
                for name in SQL_FILES:
                    _apply_sql_file(target, sql_dir / name)

            # Platform isolation: only the admin (platform owner) may connect to the platform database.
            admin.execute(pgsql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(pgsql.Identifier(platform_db)))
            for role in (READER_ROLE, WRITER_ROLE):
                admin.execute(
                    pgsql.SQL("REVOKE ALL ON DATABASE {} FROM {}").format(
                        pgsql.Identifier(platform_db), pgsql.Identifier(role)
                    )
                )
                reachable = admin.execute(
                    "SELECT has_database_privilege(%s, %s, 'CONNECT')", (role, platform_db)
                ).fetchone()[0]
                if reachable:
                    raise BootstrapConfigError(
                        f"Refusing to start: {role} can still connect to the platform database. The role in "
                        "QF_ADMIN_DATABASE_URL must own that database so CONNECT can be revoked from PUBLIC."
                    )
    except psycopg.Error as exc:
        # The message can never contain a password: statements are not echoed and the
        # connection string is not part of psycopg's server error text.
        detail = (exc.diag.message_primary if exc.diag else None) or redact(
            (str(exc).strip().splitlines() or [type(exc).__name__])[0]
        )[:300]
        raise RuntimeError(f"Managed PostgreSQL provisioning failed ({type(exc).__name__}): {detail}") from None

    log.info("managed PostgreSQL ready")
    return managed_urls(admin_url, passwords)


# --------------------------------------------------------------------------- #
# Migrations
# --------------------------------------------------------------------------- #

def alembic_config():
    from alembic.config import Config

    cfg = Config(str(API_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_ROOT / "migrations").replace("%", "%%"))
    return cfg


def _revision_is_known(cfg, revision: str | None) -> bool:
    from alembic.script import ScriptDirectory

    if revision is None:
        return True
    try:
        return ScriptDirectory.from_config(cfg).get_revision(revision) is not None
    except Exception:  # noqa: BLE001 - alembic raises various "can't locate revision" errors
        return False


def run_migrations() -> str | None:
    """``alembic upgrade head`` on the platform database. Returns the revision.

    When the database is already at a revision this code does not know (a newer deployment,
    for example a Vercel Preview sharing the database, migrated it), the upgrade is skipped
    with a warning instead of failing: an older deployment or an Instant Rollback keeps
    serving rather than answering 503 on every request."""
    from alembic import command

    engine = platform_session.get_engine()
    cfg = alembic_config()
    with engine.connect() as conn:
        conn.execute(text("SELECT pg_advisory_lock(:id)"), {"id": MIGRATION_LOCK_ID})
        conn.commit()
        try:
            exists = conn.execute(text("SELECT to_regclass('alembic_version')")).scalar()
            found = conn.execute(text("SELECT version_num FROM alembic_version LIMIT 1")).scalar() if exists else None
            conn.commit()
            if not _revision_is_known(cfg, found):
                log.warning(
                    "platform database is at revision %s, which this version does not know (a newer "
                    "deployment migrated it); skipping migrations", found,
                )
                return found
            cfg.attributes["connection"] = conn
            command.upgrade(cfg, "head")
            conn.commit()
        finally:
            conn.rollback()
            conn.execute(text("SELECT pg_advisory_unlock(:id)"), {"id": MIGRATION_LOCK_ID})
            conn.commit()
    return current_revision()


def current_revision() -> str | None:
    engine = platform_session.get_engine()
    with engine.connect() as conn:
        exists = conn.execute(text("SELECT to_regclass('alembic_version')")).scalar()
        if not exists:
            return None
        return conn.execute(text("SELECT version_num FROM alembic_version LIMIT 1")).scalar()


def head_revision() -> str | None:
    from alembic.script import ScriptDirectory

    return ScriptDirectory.from_config(alembic_config()).get_current_head()


# --------------------------------------------------------------------------- #
# Demo seed
# --------------------------------------------------------------------------- #

def _ensure_user(db: Session, email: str, display_name: str, password: str) -> User:
    user = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
    if user is None:
        user = User(email=email, display_name=display_name, password_hash=hash_password(password))
        db.add(user)
        db.flush()
    return user


def seed_demo(db: Session) -> dict[str, str]:
    """Creates the demo/viewer users, "Demo Workspace" and its "University (demo)"
    connection when missing. Idempotent. Commits."""
    from app.services.connections import create_default_connection, default_connection_for

    # Serialise concurrent seeders (parallel workers starting at once).
    db.execute(text("SELECT pg_advisory_xact_lock(:id)"), {"id": MIGRATION_LOCK_ID + 1})
    demo = _ensure_user(db, DEMO_EMAIL, "Demo Owner", DEMO_PASSWORD)
    viewer = _ensure_user(db, VIEWER_EMAIL, "Demo Viewer", VIEWER_PASSWORD)

    workspace = db.execute(
        select(Workspace)
        .where(Workspace.owner_user_id == demo.id, Workspace.name == DEMO_WORKSPACE_NAME)
        .order_by(Workspace.created_at)
    ).scalars().first()
    if workspace is None:
        workspace = Workspace(name=DEMO_WORKSPACE_NAME, owner_user_id=demo.id)
        db.add(workspace)
        db.flush()

    for user, role in ((demo, "owner"), (viewer, "viewer")):
        member = db.get(WorkspaceMember, (workspace.id, user.id))
        if member is None:
            db.add(WorkspaceMember(workspace_id=workspace.id, user_id=user.id, role=role))
    db.flush()

    connection = default_connection_for(db, workspace.id)
    if connection is None:
        connection = create_default_connection(db, workspace.id, demo.id)
    db.commit()
    return {
        "workspace_id": workspace.id,
        "connection_id": connection.id,
        "owner_id": demo.id,
        "viewer_id": viewer.id,
    }


# --------------------------------------------------------------------------- #
# Entry point
# --------------------------------------------------------------------------- #

def bootstrap(*, force: bool = False) -> None:
    """Called once from the application lifespan (and by the CLI / tests)."""
    global _bootstrapped
    with _lock:
        if _bootstrapped and not force:
            return
        settings = get_settings()
        register_secret(settings.model_api_key)
        register_secret(settings.app_secret_key)

        if settings.qf_serverless:
            _check_serverless_config(settings)
        if settings.is_production and settings.app_secret_key in PLACEHOLDER_SECRET_KEYS:
            raise BootstrapConfigError(
                "APP_SECRET_KEY must be set to a private value when APP_ENV=production.", reason="secret_key"
            )
        if (not settings.qf_embedded_pg and not settings.qf_admin_database_url
                and settings.app_secret_key in PLACEHOLDER_SECRET_KEYS):
            # Explicit database URLs (Docker Compose) with the placeholder key from the repository:
            # anyone could forge a token with it, so sign with a generated key instead.
            settings.app_secret_key = _generated_app_secret(settings.data_dir_path)
            os.environ["APP_SECRET_KEY"] = settings.app_secret_key
            register_secret(settings.app_secret_key)
            log.warning(
                "APP_SECRET_KEY is unset or a published placeholder; using a generated key stored under "
                "QF_DATA_DIR. Set APP_SECRET_KEY to a private value for anything beyond one machine."
            )

        if settings.qf_embedded_pg:
            start_embedded(settings)
            register_secret(settings.app_secret_key)
        else:
            if settings.qf_admin_database_url:
                for key, value in provision_managed(settings).items():
                    if not getattr(settings, key.lower()):  # an explicitly configured URL wins
                        os.environ[key] = value  # in memory only, as in embedded mode
                        setattr(settings, key.lower(), value)
            missing = [
                key
                for key in ("PLATFORM_DATABASE_URL", "TARGET_READER_URL", "TARGET_WRITER_URL", "TARGET_OWNER_URL")
                if not getattr(settings, key.lower())
            ]
            if missing:
                raise BootstrapConfigError(
                    "Database configuration is incomplete. Set QF_EMBEDDED_PG=1 for the embedded "
                    "local database, QF_ADMIN_DATABASE_URL for a managed instance, or provide: "
                    + ", ".join(missing)
                )

        platform_session.dispose_engine()
        targets.dispose_target_engines()
        revision = run_migrations()
        log.info("platform database migrated to %s", revision)

        settings.upload_dir_path.mkdir(parents=True, exist_ok=True)

        if settings.qf_seed_demo:
            with platform_session.SessionLocal() as db:
                seed_demo(db)
            log.info("demo accounts ready")
        _bootstrapped = True


def _check_serverless_config(settings: Settings) -> None:
    """Serverless hosts (Vercel): a database must come from the platform, and the signing
    key must be the same on every instance (a key generated per instance would sign people
    out at random)."""
    explicit = all(
        getattr(settings, key)
        for key in ("platform_database_url", "target_reader_url", "target_writer_url", "target_owner_url")
    )
    if not settings.qf_admin_database_url and not explicit:
        raise BootstrapConfigError(
            "No database is connected to this deployment. On Vercel: open the project, go to Storage, "
            "add a Neon Postgres database, connect it to this project, then redeploy "
            "(docs/DEPLOYMENT.md, \"Vercel\").",
            reason="no_database",
        )
    if settings.app_secret_key in PLACEHOLDER_SECRET_KEYS:
        derived = derived_app_secret(settings.qf_admin_database_url) if settings.qf_admin_database_url else None
        if not derived:
            raise BootstrapConfigError(
                "APP_SECRET_KEY is not set. Add it under Settings > Environment Variables (a long random "
                "value), then redeploy.",
                reason="secret_key",
            )
        settings.app_secret_key = derived
        os.environ["APP_SECRET_KEY"] = derived
        register_secret(derived)
        log.warning(
            "APP_SECRET_KEY is not set; using a key derived from the database password. Changing that "
            "password signs everyone out. Set APP_SECRET_KEY to a private value to avoid this."
        )


def bootstrap_failure() -> dict | None:
    """The last start-up failure ({"code", "message", "hint", "retry_after_s"}) or None."""
    failure = _failure
    if failure is None:
        return None
    remaining = max(1, int(round(RETRY_AFTER_FAILURE_S - (time.monotonic() - failure["at"]))))
    return {k: v for k, v in failure.items() if k != "at"} | {"retry_after_s": remaining}


def is_ready() -> bool:
    return _bootstrapped


def _describe_failure(exc: BaseException) -> dict:
    if isinstance(exc, BootstrapConfigError):
        return {
            "code": "SERVICE_NOT_CONFIGURED",
            "message": "QueryFlow's database isn't set up on this server yet, so nobody can sign in. "
                       "Whoever runs this site needs to finish the setup.",
            "hint": redact(str(exc))[:600],
            "reason": getattr(exc, "reason", "setup"),
            "at": time.monotonic(),
        }
    # Anything else (database asleep or unreachable, a failed migration...) may be temporary.
    hint = redact(str(exc).strip().splitlines()[0])[:300] if isinstance(exc, RuntimeError) and str(exc).strip() \
        else type(exc).__name__
    return {
        "code": "SERVICE_UNAVAILABLE",
        "message": "QueryFlow couldn't connect to its database. It tries again automatically; "
                   "wait a few seconds and try again.",
        "hint": hint,
        "at": time.monotonic(),
    }


def ensure_bootstrapped() -> dict | None:
    """Runs bootstrap() once per process, from the lifespan or lazily from the first API
    request (for hosts that do not send lifespan events). Never raises: returns None when
    ready, else the failure (see bootstrap_failure). A failure is retried by the first call
    made RETRY_AFTER_FAILURE_S seconds later, so a database that was still waking up does
    not leave the instance broken. Thread-safe."""
    global _failure

    if _bootstrapped:
        return None
    with _ensure_lock:
        if _bootstrapped:
            return None
        if _failure is not None and time.monotonic() - _failure["at"] < RETRY_AFTER_FAILURE_S:
            return bootstrap_failure()
        try:
            bootstrap()
        except Exception as exc:  # noqa: BLE001 - reported to clients as a 503 envelope
            _failure = _describe_failure(exc)
            log.error("QueryFlow could not start (%s): %s", _failure["code"], _failure["hint"])
            return bootstrap_failure()
        _failure = None
        return None


def shutdown() -> None:
    global _bootstrapped, _failure
    with _lock:
        targets.dispose_target_engines()
        platform_session.dispose_engine()
        stop_embedded()
        _bootstrapped = False
        _failure = None

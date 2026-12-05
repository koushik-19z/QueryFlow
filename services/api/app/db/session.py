"""Platform database engine and sessions (sync SQLAlchemy 2 + psycopg 3)."""

from __future__ import annotations

import threading
from collections.abc import Iterator
from contextlib import contextmanager
from urllib.parse import urlsplit, urlunsplit

from sqlalchemy import create_engine
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.core.errors import ServiceUnavailableError

_engine: Engine | None = None
_engine_url: str | None = None
_lock = threading.Lock()

# Bound lazily by get_engine(); importable before the database URL is known.
SessionLocal: sessionmaker[Session] = sessionmaker(autoflush=False, expire_on_commit=False, future=True)


def normalize_db_url(url: str) -> str:
    """Forces the psycopg 3 driver for any postgres URL spelling."""
    url = (url or "").strip()
    for prefix in ("postgresql+psycopg://", "postgresql+psycopg2://", "postgresql://", "postgres://"):
        if url.startswith(prefix):
            return "postgresql+psycopg://" + url[len(prefix):]
    return url


def unpooled_neon_url(url: str) -> str:
    """Neon's pooled host ``ep-x-pooler.<region>.aws.neon.tech`` -> the direct host
    ``ep-x.<region>.aws.neon.tech``. QueryFlow takes session-level advisory locks and
    sends libpq startup options, which Neon's transaction-mode pooler does not support.
    Everything else in the URL (user, password, database, query string) is unchanged."""
    parts = urlsplit(url or "")
    host = parts.hostname or ""
    first, _, rest = host.partition(".")
    if not (first.endswith("-pooler") and (rest == "neon.tech" or rest.endswith(".neon.tech"))):
        return url
    direct = first[: -len("-pooler")] + "." + rest
    userinfo, at, hostport = parts.netloc.rpartition("@")
    # hostname is lower-cased by urlsplit; replace case-insensitively in the host part only.
    index = hostport.lower().find(host)
    if index < 0:
        return url
    hostport = hostport[:index] + direct + hostport[index + len(host):]
    return urlunsplit(parts._replace(netloc=f"{userinfo}{at}{hostport}"))


def engine_pool_kwargs(*, pool_size: int, max_overflow: int, pool_timeout: float | None = None) -> dict:
    """Pool settings. On serverless hosts every instance would keep its own idle
    connections open (and keep a scale-to-zero database awake), so no pool is kept there."""
    if get_settings().qf_serverless:
        return {"poolclass": NullPool}
    kwargs: dict = {"pool_size": pool_size, "max_overflow": max_overflow, "pool_pre_ping": True, "pool_recycle": 1800}
    if pool_timeout is not None:
        kwargs["pool_timeout"] = pool_timeout
    return kwargs


def connect_timeout_s(default: int) -> int:
    """A serverless database may be waking from suspend: allow it more time."""
    return max(default, 15) if get_settings().qf_serverless else default


def get_engine() -> Engine:
    global _engine, _engine_url
    url = normalize_db_url(get_settings().platform_database_url)
    if not url:
        raise ServiceUnavailableError(
            "The platform database is not configured.", details={"resource": "platform_db"}
        )
    with _lock:
        if _engine is None or _engine_url != url:
            if _engine is not None:
                _engine.dispose()
            _engine = create_engine(
                url,
                **engine_pool_kwargs(pool_size=10, max_overflow=10),
                connect_args={
                    "application_name": "queryflow-platform",
                    "connect_timeout": connect_timeout_s(10),
                    # Timestamps always come back with a zero offset so responses serialize
                    # with "Z". "GMT" is built into PostgreSQL; "UTC" needs the tz database,
                    # which the embedded Windows build does not ship.
                    "options": "-c timezone=GMT",
                },
            )
            _engine_url = url
            SessionLocal.configure(bind=_engine)
        return _engine


def dispose_engine() -> None:
    global _engine, _engine_url
    with _lock:
        if _engine is not None:
            _engine.dispose()
        _engine = None
        _engine_url = None


def get_db() -> Iterator[Session]:
    """FastAPI dependency. Commits nothing implicitly; callers commit."""
    get_engine()
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


@contextmanager
def session_scope() -> Iterator[Session]:
    """For scripts/tests: commits on success, rolls back on error."""
    get_engine()
    db = SessionLocal()
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()

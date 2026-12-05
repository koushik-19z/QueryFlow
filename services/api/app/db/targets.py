"""Target database access. This module is the ONLY way to reach a target.

The role is always chosen by the server from the operation, never from the
request: ``reader`` for every read, ``writer`` for approved mutations, ``owner``
for introspection and approved sandbox DDL. Credentials come from server-side
configuration; they are never stored on a connection row or returned to clients."""

from __future__ import annotations

import threading
from collections.abc import Iterator
from contextlib import contextmanager
from typing import TYPE_CHECKING, Literal

from sqlalchemy import create_engine
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import DBAPIError, InterfaceError, OperationalError
from sqlalchemy.exc import TimeoutError as PoolTimeoutError

from app.core.config import get_settings
from app.core.errors import ForbiddenError, ServiceUnavailableError
from app.core.logging import get_logger
from app.db.session import normalize_db_url

if TYPE_CHECKING:  # pragma: no cover
    from app.models import DbConnection

TargetRole = Literal["reader", "writer", "owner"]
TARGET_ROLES: tuple[str, ...] = ("reader", "writer", "owner")

# target_key -> the settings attribute prefix that holds its three URLs.
# The MVP has exactly one preconfigured target; arbitrary hosts are not allowed.
_TARGET_URL_ATTRS: dict[str, dict[str, str]] = {
    "university": {
        "reader": "target_reader_url",
        "writer": "target_writer_url",
        "owner": "target_owner_url",
    },
}

IDLE_IN_TX_TIMEOUT_MS = 15_000

log = get_logger("targets")
_engines: dict[tuple[str, str], tuple[str, Engine]] = {}
_lock = threading.Lock()


def known_target_keys() -> list[str]:
    return list(_TARGET_URL_ATTRS)


def _unknown_target() -> ForbiddenError:
    return ForbiddenError(
        "Only preconfigured server-side targets can be used. Arbitrary hosts are not allowed.",
        code="ARBITRARY_HOST_NOT_ALLOWED",
        details={"allowed_targets": known_target_keys()},
    )


def _unavailable(target_key: str) -> ServiceUnavailableError:
    return ServiceUnavailableError(
        "The target database is currently unreachable. Try again shortly.",
        details={"target_key": target_key},
    )


def get_target_engine(target_key: str, role: TargetRole) -> Engine:
    attrs = _TARGET_URL_ATTRS.get(target_key)
    if attrs is None:
        raise _unknown_target()
    if role not in attrs:
        raise ValueError(f"Unknown target role: {role!r}")
    url = normalize_db_url(getattr(get_settings(), attrs[role], ""))
    if not url:
        raise _unavailable(target_key)
    key = (target_key, role)
    with _lock:
        cached = _engines.get(key)
        if cached is not None and cached[0] == url:
            return cached[1]
        if cached is not None:
            cached[1].dispose()
        connect_args: dict = {"application_name": f"queryflow-{role}", "connect_timeout": 5}
        if role == "reader":
            # Defence in depth on top of the role-level default and BEGIN READ ONLY.
            connect_args["options"] = "-c default_transaction_read_only=on"
        engine = create_engine(
            url,
            pool_size=5,
            max_overflow=5,
            pool_pre_ping=True,
            pool_recycle=1800,
            pool_timeout=10,
            connect_args=connect_args,
        )
        _engines[key] = (url, engine)
        return engine


def dispose_target_engines() -> None:
    with _lock:
        for _, engine in _engines.values():
            engine.dispose()
        _engines.clear()


@contextmanager
def target_connection(connection: "DbConnection", role: TargetRole) -> Iterator[Connection]:
    """Yields a SQLAlchemy Connection with NO transaction begun. The caller begins
    (``conn.begin()``), applies SET LOCAL limits, and commits / rolls back.

    Raises ServiceUnavailableError(CONNECTION_UNAVAILABLE) when the target is
    unreachable and ForbiddenError(ARBITRARY_HOST_NOT_ALLOWED) for an unknown
    target_key. Errors raised by the caller's statements propagate unchanged."""
    target_key = connection.target_key
    engine = get_target_engine(target_key, role)
    try:
        conn = engine.connect()
    except (OperationalError, InterfaceError, PoolTimeoutError) as exc:
        log.warning("target %s unreachable as %s: %s", target_key, role, type(exc).__name__)
        raise _unavailable(target_key) from None
    try:
        yield conn
    finally:
        try:
            if conn.in_transaction():
                conn.rollback()
        except DBAPIError:  # connection already broken; closing invalidates it
            pass
        finally:
            conn.close()


def _set_local(conn: Connection, name: str, value_ms: int) -> None:
    # SET does not accept bind parameters; the value is a server-side integer.
    conn.exec_driver_sql(f"SET LOCAL {name} = {int(value_ms)}")


def apply_read_limits(
    conn: Connection, *, statement_timeout_ms: int | None = None, lock_timeout_ms: int | None = None
) -> None:
    """Inside an open transaction: SET TRANSACTION READ ONLY + SET LOCAL
    statement_timeout / lock_timeout / idle_in_transaction_session_timeout."""
    settings = get_settings()
    conn.exec_driver_sql("SET TRANSACTION READ ONLY")
    _set_local(conn, "statement_timeout", statement_timeout_ms or settings.sql_statement_timeout_ms)
    _set_local(conn, "lock_timeout", lock_timeout_ms or settings.sql_lock_timeout_ms)
    _set_local(conn, "idle_in_transaction_session_timeout", IDLE_IN_TX_TIMEOUT_MS)


def apply_write_limits(
    conn: Connection, *, statement_timeout_ms: int | None = None, lock_timeout_ms: int | None = None
) -> None:
    """Inside an open transaction (writer or owner): SET LOCAL timeouts only."""
    settings = get_settings()
    _set_local(conn, "statement_timeout", statement_timeout_ms or settings.sql_statement_timeout_ms)
    _set_local(conn, "lock_timeout", lock_timeout_ms or settings.sql_lock_timeout_ms)
    _set_local(conn, "idle_in_transaction_session_timeout", IDLE_IN_TX_TIMEOUT_MS)


__all__ = [
    "TargetRole",
    "TARGET_ROLES",
    "get_target_engine",
    "target_connection",
    "apply_read_limits",
    "apply_write_limits",
    "known_target_keys",
    "dispose_target_engines",
]

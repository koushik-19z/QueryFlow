"""Connection profiles over preconfigured server-side targets.

MVP boundary: a connection never carries a host, port, user, password or URL.
It names a ``target_key`` from the server-side registry; credentials for the
three roles live only in server configuration (see app.db.targets)."""

from __future__ import annotations

import re
import time
from dataclasses import asdict, dataclass

from sqlalchemy import select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.crypto import decrypt_secret_ref, encrypt_secret_ref
from app.core.errors import AppError, ForbiddenError
from app.core.logging import get_logger
from app.core.time import iso, utcnow
from app.db.targets import TARGET_ROLES, get_target_engine, known_target_keys
from app.models import DbConnection, SchemaSnapshot

log = get_logger("connections")

DEFAULT_TARGET_KEY = "university"
DEFAULT_CONNECTION_NAME = "University (demo)"


@dataclass(frozen=True)
class TargetInfo:
    target_key: str
    display_name: str
    dialect: str
    database_name: str
    description: str


_TARGETS: dict[str, TargetInfo] = {
    "university": TargetInfo(
        target_key="university",
        display_name=DEFAULT_CONNECTION_NAME,
        dialect="postgres",
        database_name="university",
        description="Seeded university sample database (students, courses, enrollments, departments).",
    ),
}


def list_targets() -> list[TargetInfo]:
    return [info for key, info in _TARGETS.items() if key in known_target_keys()]


def get_target(target_key: str) -> TargetInfo:
    """Raises ForbiddenError(ARBITRARY_HOST_NOT_ALLOWED) for anything not preconfigured."""
    info = _TARGETS.get(target_key) if isinstance(target_key, str) else None
    if info is None or target_key not in known_target_keys():
        raise ForbiddenError(
            "Only preconfigured server-side targets can be used. Arbitrary hosts are not allowed.",
            code="ARBITRARY_HOST_NOT_ALLOWED",
            details={"allowed_targets": [t.target_key for t in list_targets()]},
        )
    return info


def secret_ref_for(target_key: str) -> str:
    """The (non-secret) reference that is stored encrypted on the connection row."""
    return f"env:TARGET_*:{target_key}"


def resolve_secret_ref(connection: DbConnection) -> str | None:
    return decrypt_secret_ref(connection.encrypted_secret_ref)


def create_connection(
    db: Session, *, workspace_id: str, target_key: str, display_name: str, created_by: str | None
) -> DbConnection:
    """Adds a connection row (flushes, does not commit)."""
    info = get_target(target_key)
    connection = DbConnection(
        workspace_id=workspace_id,
        display_name=display_name,
        dialect=info.dialect,
        target_key=info.target_key,
        encrypted_secret_ref=encrypt_secret_ref(secret_ref_for(info.target_key)),
        status="unknown",
        created_by=created_by,
    )
    db.add(connection)
    db.flush()
    return connection


def default_connection_for(db: Session, workspace_id: str) -> DbConnection | None:
    return db.execute(
        select(DbConnection)
        .where(DbConnection.workspace_id == workspace_id, DbConnection.display_name == DEFAULT_CONNECTION_NAME)
        .limit(1)
    ).scalar_one_or_none()


def create_default_connection(db: Session, workspace_id: str, created_by: str) -> DbConnection:
    """The "University (demo)" connection every workspace gets. Flushes; the caller commits."""
    return create_connection(
        db,
        workspace_id=workspace_id,
        target_key=DEFAULT_TARGET_KEY,
        display_name=DEFAULT_CONNECTION_NAME,
        created_by=created_by,
    )


def list_connections(db: Session, workspace_id: str) -> list[DbConnection]:
    return list(
        db.execute(
            select(DbConnection)
            .where(DbConnection.workspace_id == workspace_id)
            .order_by(DbConnection.created_at, DbConnection.id)
        ).scalars()
    )


def connection_to_dict(db: Session, connection: DbConnection) -> dict:
    """Connection JSON (docs/API.md 3.4). Never includes credentials or the secret ref."""
    info = _TARGETS.get(connection.target_key)
    latest = db.execute(
        select(SchemaSnapshot.version, SchemaSnapshot.captured_at)
        .where(SchemaSnapshot.connection_id == connection.id)
        .order_by(SchemaSnapshot.version.desc())
        .limit(1)
    ).first()
    return {
        "id": connection.id,
        "workspace_id": connection.workspace_id,
        "display_name": connection.display_name,
        "dialect": connection.dialect,
        "target_key": connection.target_key,
        "database_name": info.database_name if info else connection.target_key,
        "status": connection.status,
        "read_only_default": True,
        "last_checked_at": iso(connection.last_checked_at),
        "last_schema_sync_at": iso(latest.captured_at) if latest else None,
        "schema_version": latest.version if latest else None,
        "created_by": connection.created_by,
        "created_at": iso(connection.created_at),
    }


# --------------------------------------------------------------------------- #
# Live checks
# --------------------------------------------------------------------------- #

_VERSION_RE = re.compile(r"^(\d+(?:\.\d+)*)")
_SAFE_UNREACHABLE = "The target database did not respond. Check that it is running and try again."


def _short_version(raw: str | None) -> str | None:
    if not raw:
        return None
    match = _VERSION_RE.match(raw.strip())
    return f"PostgreSQL {match.group(1)}" if match else "PostgreSQL"


def _safe_failure_message(exc: Exception) -> str:
    """Never echoes driver text (it can contain hosts, users or connection strings)."""
    if isinstance(exc, AppError):
        return exc.message
    name = type(getattr(exc, "orig", None) or exc).__name__
    if "Timeout" in name:
        return "The target database did not respond in time."
    return _SAFE_UNREACHABLE


def probe_role(target_key: str, role: str) -> dict:
    """Opens one role server-side. -> {"ok","read_only","message","server_version","latency_ms"}."""
    started = time.perf_counter()
    try:
        engine = get_target_engine(target_key, role)  # type: ignore[arg-type]
        with engine.connect() as conn:
            row = conn.execute(
                text(
                    "SELECT current_setting('server_version') AS version, "
                    "current_setting('transaction_read_only') AS tx_read_only, "
                    "current_setting('default_transaction_read_only') AS default_read_only"
                )
            ).one()
            conn.rollback()
        read_only = row.tx_read_only == "on" or row.default_read_only == "on"
        return {
            "ok": True,
            "read_only": read_only,
            "message": None,
            "server_version": _short_version(row.version),
            "latency_ms": int((time.perf_counter() - started) * 1000),
        }
    except ForbiddenError:
        raise
    except (SQLAlchemyError, AppError, OSError) as exc:
        log.warning("probe of target %s as %s failed: %s", target_key, role, type(exc).__name__)
        return {
            "ok": False,
            "read_only": False,
            "message": _safe_failure_message(exc),
            "server_version": None,
            "latency_ms": None,
        }


def run_target_test(target_key: str) -> dict:
    """ConnectionTestResult dict: opens reader, writer and owner server-side."""
    info = get_target(target_key)
    probes = {role: probe_role(info.target_key, role) for role in TARGET_ROLES}
    reader = probes["reader"]
    all_ok = all(p["ok"] for p in probes.values())
    reader_safe = reader["ok"] and reader["read_only"]
    if all_ok and reader_safe:
        message = "Connection healthy. Reads use a read-only role."
    elif all_ok:
        message = "Connected, but the reader role is not read-only. Reads are blocked until this is fixed."
    else:
        failed = ", ".join(role for role, p in probes.items() if not p["ok"])
        message = f"Connection problem with role(s): {failed}."
    return {
        "ok": bool(all_ok and reader_safe),
        "target_key": info.target_key,
        "database_name": info.database_name,
        "server_version": reader["server_version"] or probes["owner"]["server_version"],
        "latency_ms": reader["latency_ms"],
        "roles": {
            role: {"ok": p["ok"], "read_only": p["read_only"], "message": p["message"]}
            for role, p in probes.items()
        },
        "message": message,
    }


def check_health(db: Session, connection: DbConnection) -> dict:
    """ConnectionHealth dict from a live reader check; updates ``status`` and
    ``last_checked_at`` and commits."""
    probe = probe_role(connection.target_key, "reader")
    checked_at = utcnow()
    status = "healthy" if probe["ok"] else "unreachable"
    message = probe["message"]
    if probe["ok"] and not probe["read_only"]:
        message = "The reader role is not read-only."
    connection.status = status
    connection.last_checked_at = checked_at
    db.add(connection)
    db.commit()
    return {
        "connection_id": connection.id,
        "status": status,
        "latency_ms": probe["latency_ms"],
        "server_version": probe["server_version"],
        "reader_read_only": probe["read_only"] if probe["ok"] else None,
        "checked_at": iso(checked_at),
        "message": message,
    }


def target_info_dict(info: TargetInfo) -> dict:
    return asdict(info)


__all__ = [
    "TargetInfo",
    "list_targets",
    "get_target",
    "create_connection",
    "create_default_connection",
    "default_connection_for",
    "list_connections",
    "connection_to_dict",
    "check_health",
    "run_target_test",
    "probe_role",
    "resolve_secret_ref",
    "target_info_dict",
    "DEFAULT_CONNECTION_NAME",
    "DEFAULT_TARGET_KEY",
]

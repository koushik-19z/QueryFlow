"""Bounded execution of validated statements (plan 7.3 steps 6-8).

Reads always use the reader role inside a READ ONLY transaction with
SET LOCAL statement_timeout / lock_timeout. User SQL is executed unmodified
through a server-side cursor, so at most ``max_rows + 1`` rows ever leave the
database and the row cap cannot be bypassed by the query text. Result rows are
serialized to JSON-safe values and never stored."""

from __future__ import annotations

import json
import math
import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from datetime import time as dt_time
from decimal import Decimal
from typing import Any

import psycopg
from psycopg import errors as pg_errors
from sqlalchemy.orm import Session

from app.api.v1.deps import ConnectionContext
from app.core.config import get_settings
from app.core.errors import AppError, ForbiddenError, ServiceUnavailableError
from app.core.logging import get_logger
from app.core.time import iso, utcnow
from app.db.targets import apply_read_limits, target_connection
from app.models import DbConnection, QueryDraft
from app.services.audit import record_event, record_run, sql_hash
from app.services.execution import plans
from app.services.schema import get_snapshot
from app.services.sql_policy import DML_TYPES, PolicyDecision, deny, validate_sql

log = get_logger("execution")

MAX_CELL_CHARS = 10_000
MAX_BYTEA_BYTES = 64
EXECUTE_SOURCES = ("studio", "ask", "builder", "history_replay", "saved_query", "image")
TIMEOUT_SUGGESTIONS = [
    "Add or tighten a WHERE filter so fewer rows are scanned.",
    "Use a smaller date range or add LIMIT.",
    "Select only the columns you need and avoid joining tables without a join condition.",
]
PERMISSION_MESSAGE = (
    "The connected database role does not have the required access for this statement. "
    "QueryFlow does not bypass database permissions."
)


# --------------------------------------------------------------------------- #
# Value serialization (docs/API.md section 1)
# --------------------------------------------------------------------------- #

def to_json_value(value: object) -> object:
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else str(value)
    if isinstance(value, Decimal):
        if not value.is_finite():
            return str(value)
        if value == value.to_integral_value() and value.as_tuple().exponent >= 0:  # type: ignore[operator]
            return int(value)
        return float(value)
    if isinstance(value, str):
        return value if len(value) <= MAX_CELL_CHARS else value[:MAX_CELL_CHARS] + "…"
    if isinstance(value, (datetime, date, dt_time)):
        return value.isoformat()
    if isinstance(value, timedelta):
        return str(value)
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, (bytes, bytearray, memoryview)):
        data = bytes(value)
        return "\\x" + data[:MAX_BYTEA_BYTES].hex() + ("…" if len(data) > MAX_BYTEA_BYTES else "")
    if isinstance(value, dict):
        return {str(k): to_json_value(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [to_json_value(v) for v in value]
    text = str(value)
    return text if len(text) <= MAX_CELL_CHARS else text[:MAX_CELL_CHARS] + "…"


def type_name(raw: psycopg.Connection, oid: int | None) -> str:
    """PostgreSQL type name for a result column (int4, varchar, numeric, ...)."""
    if not oid:
        return "unknown"
    info = raw.adapters.types.get(oid)
    if info is None:
        return "unknown"
    return f"_{info.name}" if info.array_oid == oid and info.oid != oid else info.name


# --------------------------------------------------------------------------- #
# Error mapping (plan 7.5)
# --------------------------------------------------------------------------- #

def map_db_error(exc: BaseException, *, timeout_ms: int | None = None) -> AppError | None:
    """Database / driver exception -> structured AppError. None when ``exc`` is not
    a database error (the caller re-raises)."""
    if isinstance(exc, AppError):
        return exc
    original = getattr(exc, "orig", None) or exc
    if not isinstance(original, psycopg.Error):
        return None
    diag = getattr(original, "diag", None)
    primary = (getattr(diag, "message_primary", None) or str(original).split("\n")[0] or "Database error").strip()
    code = getattr(original, "sqlstate", None)
    if isinstance(original, pg_errors.QueryCanceled):
        limit = timeout_ms or get_settings().sql_statement_timeout_ms
        return AppError(
            "QUERY_TIMEOUT",
            f"The query was cancelled because it ran longer than the {limit} ms limit.",
            status_code=408, details={"timeout_ms": limit, "suggestions": list(TIMEOUT_SUGGESTIONS)},
        )
    if isinstance(original, pg_errors.LockNotAvailable):
        limit = get_settings().sql_lock_timeout_ms
        return AppError(
            "QUERY_TIMEOUT",
            f"The statement was cancelled because it waited more than {limit} ms for a lock held by another session.",
            status_code=408,
            details={"timeout_ms": limit, "suggestions": ["Try again in a moment; another session is using the rows."]},
        )
    if isinstance(original, (pg_errors.InsufficientPrivilege, pg_errors.ReadOnlySqlTransaction)):
        return ForbiddenError(PERMISSION_MESSAGE, code="DB_PERMISSION_DENIED", details={"pg_code": code})
    if isinstance(original, (psycopg.OperationalError, psycopg.InterfaceError)) and not code:
        return ServiceUnavailableError("The target database connection was lost. Try again shortly.")
    position = getattr(diag, "statement_position", None)
    try:
        position_value = int(position) if position is not None else None
    except (TypeError, ValueError):
        position_value = None
    return AppError(
        "SQL_EXECUTION_ERROR", primary[:500], status_code=400,
        details={"pg_code": code, "position": position_value, "hint": getattr(diag, "message_hint", None)},
    )


# --------------------------------------------------------------------------- #
# Low-level bounded reads
# --------------------------------------------------------------------------- #

@contextmanager
def reader_transaction(connection: DbConnection, *, statement_timeout_ms: int | None = None
                       ) -> Iterator[psycopg.Connection]:
    """READ ONLY transaction on the reader role with the configured limits.
    Yields the psycopg connection."""
    with target_connection(connection, "reader") as conn:
        with conn.begin():
            apply_read_limits(conn, statement_timeout_ms=statement_timeout_ms)
            yield conn.connection.driver_connection  # type: ignore[misc]


def fetch_bounded(raw: psycopg.Connection, query: Any, params: Any = None, *, max_rows: int,
                  max_bytes: int | None = None) -> tuple[list[dict], list[list], bool, str | None]:
    """Runs ``query`` through a server-side cursor and returns at most ``max_rows``
    rows / ``max_bytes`` serialized bytes."""
    max_rows = max(0, int(max_rows))
    with raw.cursor(name=f"qf_{uuid.uuid4().hex}") as cursor:
        cursor.execute(query, params)
        description = cursor.description or []
        columns = [{"name": d.name, "type": type_name(raw, d.type_code)} for d in description]
        fetched = cursor.fetchmany(max_rows + 1)
    truncated = len(fetched) > max_rows
    reason: str | None = "row_limit" if truncated else None
    rows: list[list] = []
    size = 0
    for record in fetched[:max_rows]:
        row = [to_json_value(v) for v in record]
        if max_bytes is not None:
            size += len(json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
            if size > max_bytes:
                truncated, reason = True, "byte_limit"
                break
        rows.append(row)
    return columns, rows, truncated, reason


def run_reader_query(connection: DbConnection, sql: Any, params: Any = None, *, max_rows: int | None = None,
                     max_bytes: int | None = None, statement_timeout_ms: int | None = None
                     ) -> tuple[list[dict], list[list], bool, str | None]:
    """Bounded read with the reader role for statements that already passed the
    gate or were built server-side. -> (columns, rows, truncated, truncation_reason).
    No audit, no run."""
    settings = get_settings()
    with reader_transaction(connection, statement_timeout_ms=statement_timeout_ms) as raw:
        return fetch_bounded(
            raw, sql, params,
            max_rows=settings.sql_max_rows if max_rows is None else max_rows,
            max_bytes=settings.sql_max_result_bytes if max_bytes is None else max_bytes,
        )


# --------------------------------------------------------------------------- #
# /sql/execute
# --------------------------------------------------------------------------- #

@dataclass
class ExecutionResult:
    run_id: str
    status: str
    statement_type: str
    columns: list[dict]
    rows: list[list]
    row_count: int
    truncated: bool
    truncation_reason: str | None
    duration_ms: int
    executed_at: datetime
    limits: dict
    policy: PolicyDecision

    def to_dict(self) -> dict:
        return {
            "run_id": self.run_id, "status": self.status, "statement_type": self.statement_type,
            "columns": self.columns, "rows": self.rows, "row_count": self.row_count,
            "truncated": self.truncated, "truncation_reason": self.truncation_reason,
            "duration_ms": self.duration_ms, "executed_at": iso(self.executed_at),
            "limits": self.limits, "policy": self.policy.to_dict(),
        }


def current_limits(max_rows: int | None = None) -> dict:
    settings = get_settings()
    cap = settings.sql_max_rows
    if max_rows is not None:
        cap = max(1, min(cap, int(max_rows)))
    return {
        "max_rows": cap,
        "max_bytes": settings.sql_max_result_bytes,
        "statement_timeout_ms": settings.sql_statement_timeout_ms,
    }


def _draft_prompt(db: Session, ctx: ConnectionContext, draft_id: str | None) -> tuple[str | None, str | None]:
    """The prompt of the caller's own draft in this workspace, if ``draft_id`` names one."""
    if not draft_id:
        return None, None
    draft = db.get(QueryDraft, draft_id) if len(draft_id) <= 36 else None
    if draft is None or draft.workspace_id != ctx.workspace_id or draft.user_id != ctx.user.id:
        return None, None
    return draft.id, draft.prompt or None


def _elapsed_ms(started: float) -> int:
    return int((time.perf_counter() - started) * 1000)


def _record_failure(db: Session, ctx: ConnectionContext, *, run_type: str, source: str, sql: str,
                    decision: PolicyDecision | None, error: AppError, draft_id: str | None, prompt: str | None,
                    duration_ms: int | None, store_sql: bool = True) -> str:
    """Stores the run + audit event for a denial, timeout or database error and
    returns the run id."""
    if error.code in ("POLICY_DENIED", "APPROVAL_REQUIRED", "PAYLOAD_TOO_LARGE"):
        status, event, outcome = "denied", "sql.denied", "denied"
    elif error.code == "QUERY_TIMEOUT":
        status, event, outcome = "timeout", "sql.timeout", "error"
    else:
        status, event, outcome = "failed", "sql.failed", "error"
    statement_type = decision.statement_type if decision else "unknown"
    # A refused INSERT/UPDATE/DELETE or DDL statement is recorded as what it was, not as a read.
    if statement_type in ("insert", "update", "delete"):
        run_type = "mutation"
    elif statement_type in ("create", "alter", "drop", "truncate"):
        run_type = "ddl"
    run = record_run(
        db, workspace_id=ctx.workspace_id, connection_id=ctx.connection.id, actor_id=ctx.user.id,
        run_type=run_type, source=source, status=status, statement_type=statement_type,  # type: ignore[arg-type]
        sql_text=sql if store_sql else None, query_hash=sql_hash(sql), prompt=prompt, draft_id=draft_id,
        tables_used=decision.tables_used if decision else [], duration_ms=duration_ms,
        error_code=error.code, error_message=error.message,
        policy=decision.compact() if decision else None, commit=False,
    )
    if status == "denied":
        label = statement_type.upper() if statement_type not in ("unknown", "other") else "Statement"
        summary = f"{label} statement denied by policy" if error.code != "APPROVAL_REQUIRED" else \
            f"{label} statement needs approval; it was not executed"
    elif status == "timeout":
        summary = "Query cancelled after reaching the time limit"
    else:
        summary = f"Query failed: {error.code}"
    record_event(
        db, workspace_id=ctx.workspace_id, actor_id=ctx.user.id, event_type=event, outcome=outcome,  # type: ignore[arg-type]
        target_type="query_run", target_id=run.id, summary=summary,
        metadata={
            "statement_type": statement_type, "violations": decision.violation_codes() if decision else [],
            "query_hash": run.query_hash, "source": source, "run_type": run_type, "error_code": error.code,
            "pg_code": error.details.get("pg_code"), "duration_ms": duration_ms,
            "tables": decision.tables_used if decision else [],
        },
    )
    return run.id


def _too_large(sql: str) -> AppError | None:
    limit = get_settings().sql_max_query_chars
    if len(sql) > limit:
        return AppError("PAYLOAD_TOO_LARGE", f"The SQL text is longer than {limit} characters.",
                        status_code=413, details={"limit": limit})
    return None


def execute_select(db: Session, ctx: ConnectionContext, sql: str, *, source: str = "studio",
                   draft_id: str | None = None, max_rows: int | None = None) -> ExecutionResult:
    """Validate (read_only) -> reader role -> READ ONLY tx with limits -> bounded
    fetch -> query_runs row + audit event. Every failure is recorded before the
    AppError is raised (``details.run_id``)."""
    limits = current_limits(max_rows)
    draft_ref, prompt = _draft_prompt(db, ctx, draft_id)

    def fail(error: AppError, decision: PolicyDecision | None, duration_ms: int | None = None,
             store_sql: bool = True) -> AppError:
        run_id = _record_failure(db, ctx, run_type="select", source=source, sql=sql, decision=decision,
                                 error=error, draft_id=draft_ref, prompt=prompt, duration_ms=duration_ms,
                                 store_sql=store_sql)
        return error.with_details({"run_id": run_id})

    oversize = _too_large(sql)
    if oversize is not None:
        raise fail(oversize, None, store_sql=False)

    snapshot = get_snapshot(db, ctx.connection)
    decision = validate_sql(sql, snapshot, "read_only", ctx.role)
    if decision.is_explain and not decision.denied:
        decision = deny(decision, "STATEMENT_NOT_ALLOWED",
                        "EXPLAIN is not run from here; use the Explain action for a query plan.",
                        {"statement_type": "explain"})
    if decision.denied and decision.statement_type in DML_TYPES:
        writable = validate_sql(sql, snapshot, "read_write", ctx.role)
        if writable.requires_approval:
            raise fail(AppError(
                "APPROVAL_REQUIRED",
                f"{writable.statement_type.upper()} changes data, so it was not executed. "
                "Review the preview and request approval.",
                status_code=409, details={"policy": writable.to_dict()},
            ), writable)
        decision = writable
    if not decision.allowed:
        raise fail(ForbiddenError(decision.first_message(), code="POLICY_DENIED",
                                  details={"policy": decision.to_dict()}), decision)

    started = time.perf_counter()
    try:
        columns, rows, truncated, reason = run_reader_query(
            ctx.connection, sql, max_rows=limits["max_rows"], max_bytes=limits["max_bytes"],
        )
    except Exception as exc:  # noqa: BLE001 - mapped below; unknown errors are re-raised
        error = map_db_error(exc, timeout_ms=limits["statement_timeout_ms"])
        if error is None:
            raise
        raise fail(error, decision, _elapsed_ms(started)) from None
    duration_ms = _elapsed_ms(started)
    executed_at = utcnow()

    run = record_run(
        db, workspace_id=ctx.workspace_id, connection_id=ctx.connection.id, actor_id=ctx.user.id,
        run_type="select", source=source, status="succeeded", statement_type="select", sql_text=sql,
        query_hash=decision.query_hash, prompt=prompt, draft_id=draft_ref, tables_used=decision.tables_used,
        column_names=[c["name"] for c in columns], row_count=len(rows), truncated=truncated,
        truncation_reason=reason, duration_ms=duration_ms, policy=decision.compact(), commit=False,
    )
    record_event(
        db, workspace_id=ctx.workspace_id, actor_id=ctx.user.id, event_type="sql.executed",
        target_type="query_run", target_id=run.id,
        summary=f"SELECT returned {len(rows)} row{'s' if len(rows) != 1 else ''}"
                + (f" (truncated: {reason})" if truncated else ""),
        metadata={
            "statement_type": "select", "query_hash": decision.query_hash, "source": source,
            "row_count": len(rows), "truncated": truncated, "truncation_reason": reason,
            "duration_ms": duration_ms, "tables": decision.tables_used, "schema_version": decision.schema_version,
        },
    )
    return ExecutionResult(
        run_id=run.id, status="succeeded", statement_type="select", columns=columns, rows=rows,
        row_count=len(rows), truncated=truncated, truncation_reason=reason, duration_ms=duration_ms,
        executed_at=executed_at, limits=limits, policy=decision,
    )


# --------------------------------------------------------------------------- #
# /sql/explain
# --------------------------------------------------------------------------- #

def explain_select(db: Session, ctx: ConnectionContext, sql: str, *, analyze: bool = False) -> dict:
    """EXPLAIN (FORMAT JSON[, ANALYZE, BUFFERS]) of a validated SELECT with the
    reader role in a READ ONLY transaction. -> ExplainResult dict."""
    limits = current_limits()

    def fail(error: AppError, decision: PolicyDecision | None, duration_ms: int | None = None,
             store_sql: bool = True) -> AppError:
        run_id = _record_failure(db, ctx, run_type="explain", source="studio", sql=sql, decision=decision,
                                 error=error, draft_id=None, prompt=None, duration_ms=duration_ms,
                                 store_sql=store_sql)
        return error.with_details({"run_id": run_id})

    oversize = _too_large(sql)
    if oversize is not None:
        raise fail(oversize, None, store_sql=False)

    snapshot = get_snapshot(db, ctx.connection)
    decision = validate_sql(sql, snapshot, "read_only", ctx.role)
    if not decision.is_explain:
        # Validate as "EXPLAIN <sql>" so a non-SELECT gets EXPLAIN_TARGET_NOT_SELECT.
        decision = validate_sql("EXPLAIN " + sql, snapshot, "read_only", ctx.role)
    if not decision.allowed or not decision.inner_sql:
        raise fail(ForbiddenError(decision.first_message(), code="POLICY_DENIED",
                                  details={"policy": decision.to_dict()}), decision)
    analyzed = bool(analyze or decision.explain_analyze)
    options = "FORMAT JSON, ANALYZE, BUFFERS" if analyzed else "FORMAT JSON"
    statement = f"EXPLAIN ({options}) {decision.inner_sql}"

    started = time.perf_counter()
    try:
        with reader_transaction(ctx.connection) as raw:
            with raw.cursor() as cursor:
                cursor.execute(statement)
                record = cursor.fetchone()
        plan = record[0] if record else []
        if isinstance(plan, str):
            plan = json.loads(plan)
    except Exception as exc:  # noqa: BLE001
        error = map_db_error(exc, timeout_ms=limits["statement_timeout_ms"])
        if error is None:
            raise
        raise fail(error, decision, _elapsed_ms(started)) from None
    duration_ms = _elapsed_ms(started)

    summary = plans.summarize(plan, analyzed)
    hints = plans.build_hints(plan, snapshot, decision.warnings, analyzed)
    run = record_run(
        db, workspace_id=ctx.workspace_id, connection_id=ctx.connection.id, actor_id=ctx.user.id,
        run_type="explain", source="studio", status="succeeded", statement_type="explain", sql_text=sql,
        query_hash=sql_hash(sql), tables_used=decision.tables_used, duration_ms=duration_ms,
        policy=decision.compact(), commit=False,
    )
    record_event(
        db, workspace_id=ctx.workspace_id, actor_id=ctx.user.id, event_type="sql.explained",
        target_type="query_run", target_id=run.id,
        summary="Query plan produced" + (" with ANALYZE (the query was executed)" if analyzed else ""),
        metadata={"query_hash": run.query_hash, "analyzed": analyzed, "duration_ms": duration_ms,
                  "tables": decision.tables_used, "node_types": summary["node_types"], "hint_count": len(hints)},
    )
    return {
        "run_id": run.id,
        "plan": to_json_value(plan),
        "plan_text": plans.render_text(plan),
        "summary": summary,
        "hints": hints,
        "policy": decision.to_dict(),
        "duration_ms": duration_ms,
    }


__all__ = [
    "ExecutionResult", "execute_select", "explain_select", "run_reader_query", "reader_transaction",
    "fetch_bounded", "to_json_value", "map_db_error", "current_limits", "type_name", "EXECUTE_SOURCES",
]

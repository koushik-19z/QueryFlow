"""Visual data browser routes (docs/API.md 3.7).

``{table}`` is checked against the schema snapshot allow-list; it never reaches
SQL text unless it names a table of the snapshot."""

from __future__ import annotations

import re

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.api.v1.deps import ConnectionContext, get_connection_for_user, get_current_user, get_db, role_at_least
from app.core.errors import AppError
from app.models import User
from app.schemas.tables import SortDirection
from app.services import tables as svc
from app.services.audit import record_event
from app.services.schema import get_snapshot

router = APIRouter(prefix="/tables", tags=["tables"])

_FILE_RE = re.compile(r"[^A-Za-z0-9_.-]+")


def _audit_failure(db: Session, ctx: ConnectionContext, table: str, event_type: str, error: AppError) -> None:
    if error.code not in ("QUERY_TIMEOUT", "SQL_EXECUTION_ERROR", "DB_PERMISSION_DENIED", "CONNECTION_UNAVAILABLE"):
        return  # request errors (unknown column, bad filter) are not executions
    record_event(
        db, workspace_id=ctx.workspace_id, actor_id=ctx.user.id, event_type=event_type, outcome="error",
        target_type="table", target_id=table, summary=f"Reading {table} failed: {error.code}",
        metadata={"table": table, "error_code": error.code, "pg_code": error.details.get("pg_code")},
    )


@router.get("/{table}/rows")
def table_rows(
    table: str,
    connection_id: str = Query(..., min_length=1, max_length=64),
    page: int = Query(1, ge=1, le=1_000_000),
    page_size: int = Query(50, ge=1, le=100_000),
    sort: str | None = Query(None, max_length=200),
    dir: SortDirection = Query("asc"),
    filters: str | None = Query(None, max_length=50_000),
    search: str | None = Query(None, max_length=1000),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    ctx = get_connection_for_user(db, user, connection_id)
    info = svc.get_table(get_snapshot(db, ctx.connection), table)
    parsed = svc.parse_filters(filters)
    try:
        result = svc.browse_rows(
            ctx.connection, info, page=page, page_size=page_size, sort=sort or None, direction=dir,
            filters=parsed, search=search,
        )
    except AppError as exc:
        _audit_failure(db, ctx, info.qualified_name, "table.browsed", exc)
        raise
    record_event(
        db, workspace_id=ctx.workspace_id, actor_id=user.id, event_type="table.browsed",
        target_type="table", target_id=info.qualified_name,
        summary=f"Browsed {info.qualified_name} (page {page}, {len(result['rows'])} rows)",
        metadata={"table": info.qualified_name, "page": page, "page_size": page_size, "sort": result["sort"],
                  "dir": dir, "filter_count": len(parsed), "filter_columns": [f["column"] for f in parsed],
                  "searched": bool((search or "").strip()), "row_count": len(result["rows"]),
                  "total_rows": result["total_rows"], "duration_ms": result["duration_ms"]},
    )
    return result


@router.get("/{table}/meta")
def table_meta(
    table: str,
    connection_id: str = Query(..., min_length=1, max_length=64),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    ctx = get_connection_for_user(db, user, connection_id)
    snapshot = get_snapshot(db, ctx.connection)
    info = svc.get_table(snapshot, table)
    count = svc.exact_count(ctx.connection, info)
    editable, reason, rules = svc.editability(info)
    return {
        "table": info.model_dump(mode="json", by_alias=True),
        "row_count": count if count is not None else int(info.row_estimate or 0),
        "referenced_by": svc.referenced_by(snapshot, info),
        "permissions": {
            "can_browse": True,
            "can_request_mutation": role_at_least(ctx.role, "editor"),
            "can_approve": role_at_least(ctx.role, "admin"),
        },
        "editable": editable,
        "editable_reason": reason,
        "column_rules": rules,
    }


@router.get("/{table}/export")
def table_export(
    table: str,
    connection_id: str = Query(..., min_length=1, max_length=64),
    sort: str | None = Query(None, max_length=200),
    dir: SortDirection = Query("asc"),
    filters: str | None = Query(None, max_length=50_000),
    search: str | None = Query(None, max_length=1000),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> Response:
    ctx = get_connection_for_user(db, user, connection_id)
    info = svc.get_table(get_snapshot(db, ctx.connection), table)
    parsed = svc.parse_filters(filters)
    try:
        content, truncated, count = svc.export_csv(
            ctx.connection, info, sort=sort or None, direction=dir, filters=parsed, search=search,
        )
    except AppError as exc:
        _audit_failure(db, ctx, info.qualified_name, "table.exported", exc)
        raise
    record_event(
        db, workspace_id=ctx.workspace_id, actor_id=user.id, event_type="table.exported",
        target_type="table", target_id=info.qualified_name,
        summary=f"Exported {count} rows of {info.qualified_name} as CSV" + (" (truncated)" if truncated else ""),
        metadata={"table": info.qualified_name, "row_count": count, "truncated": truncated,
                  "filter_count": len(parsed), "searched": bool((search or "").strip()), "bytes": len(content)},
    )
    file_name = _FILE_RE.sub("_", info.qualified_name) + ".csv"
    return Response(
        content=content,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{file_name}"',
            "X-QueryFlow-Truncated": "true" if truncated else "false",
        },
    )

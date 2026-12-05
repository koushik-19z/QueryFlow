"""Run history and audit trail (docs/API.md 3.10). Read-only; result rows are
never stored, so there is nothing here that could return them."""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Query
from sqlalchemy import String, cast, func, or_, select
from sqlalchemy.orm import Session

from app.api.v1.deps import (
    PageParams,
    get_current_user,
    get_db,
    page_params,
    require_workspace_role,
    role_at_least,
)
from app.core.errors import NotFoundError
from app.core.time import iso
from app.models import QueryRun, User
from app.schemas.common import paginated
from app.schemas.history import ActorScope, AuditOutcome, RunSource, RunStatus, RunType
from app.services import audit
from app.services.execution import current_limits

router = APIRouter(tags=["history"])

SQL_PREVIEW_CHARS = 300


def _utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _summary(run: QueryRun, actors: dict[str, dict]) -> dict:
    preview = None
    if run.sql_text is not None:
        text = " ".join(run.sql_text.split())
        preview = text if len(text) <= SQL_PREVIEW_CHARS else text[:SQL_PREVIEW_CHARS]
    return {
        "id": run.id,
        "workspace_id": run.workspace_id,
        "connection_id": run.connection_id,
        "actor": actors.get(run.actor_id) if run.actor_id else None,
        "run_type": run.run_type,
        "source": run.source,
        "statement_type": run.statement_type,
        "status": run.status,
        "sql_preview": preview,
        "query_hash": run.query_hash,
        "duration_ms": run.duration_ms,
        "row_count": run.row_count,
        "truncated": bool(run.truncated),
        "error_code": run.error_code,
        "draft_id": run.draft_id,
        "approval_id": run.approval_id,
        "created_at": iso(run.created_at),
    }


@router.get("/history")
def list_history(
    workspace_id: str = Query(..., min_length=1, max_length=64),
    status: RunStatus | None = Query(None),
    run_type: RunType | None = Query(None),
    source: RunSource | None = Query(None),
    search: str | None = Query(None, max_length=200),
    actor: ActorScope = Query("me"),
    created_from: datetime | None = Query(None, alias="from"),
    created_to: datetime | None = Query(None, alias="to"),
    pages: PageParams = Depends(page_params),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    require_workspace_role(db, user, workspace_id, "admin" if actor == "all" else "viewer")
    conditions = [QueryRun.workspace_id == workspace_id]
    if actor == "me":
        conditions.append(QueryRun.actor_id == user.id)
    if status:
        conditions.append(QueryRun.status == status)
    if run_type:
        conditions.append(QueryRun.run_type == run_type)
    if source:
        conditions.append(QueryRun.source == source)
    if created_from:
        conditions.append(QueryRun.created_at >= _utc(created_from))
    if created_to:
        conditions.append(QueryRun.created_at <= _utc(created_to))
    if search and search.strip():
        needle = search.strip()
        conditions.append(or_(
            QueryRun.sql_text.icontains(needle, autoescape=True),
            QueryRun.prompt.icontains(needle, autoescape=True),
            cast(QueryRun.tables_used, String).icontains(needle, autoescape=True),
        ))
    total = db.execute(select(func.count()).select_from(QueryRun).where(*conditions)).scalar_one()
    runs = list(db.execute(
        select(QueryRun).where(*conditions).order_by(QueryRun.created_at.desc(), QueryRun.id.desc())
        .offset(pages.offset).limit(pages.page_size)
    ).scalars().all())
    actors = audit.user_refs(db, {r.actor_id for r in runs})
    return paginated([_summary(r, actors) for r in runs], total, pages.page, pages.page_size)


@router.get("/history/{run_id}")
def get_run(run_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    run = db.get(QueryRun, run_id) if 0 < len(run_id) <= 36 else None
    if run is None:
        raise NotFoundError("run", run_id)
    try:
        member = require_workspace_role(db, user, run.workspace_id)
    except NotFoundError:
        raise NotFoundError("run", run_id) from None
    if run.actor_id != user.id and not role_at_least(member.role, "admin"):
        raise NotFoundError("run", run_id)  # other members' runs are not confirmed to exist
    detail = _summary(run, audit.user_refs(db, {run.actor_id}))
    events = audit.events_for_target(db, workspace_id=run.workspace_id, target_type="query_run", target_id=run.id)
    detail.update({
        "sql_text": run.sql_text,
        "prompt": run.prompt,
        "tables_used": list(run.tables_used or []),
        "column_names": list(run.column_names or []),
        "truncation_reason": run.truncation_reason,
        "error_message": run.error_message,
        "policy": run.policy_json,
        "limits": current_limits(),
        # Only reads can be replayed; mutations, DDL and other refused statements never are.
        "replayable": run.run_type in ("select", "explain") and bool(run.sql_text)
        and (run.statement_type or run.run_type) in ("select", "explain", "unknown"),
        "audit_events": audit.events_to_dicts(db, events),
    })
    return detail


@router.get("/audit-events")
def list_audit_events(
    workspace_id: str = Query(..., min_length=1, max_length=64),
    event_type: str | None = Query(None, max_length=64, pattern=r"^[a-z_]+(\.[a-z_]+)*\.?$"),
    outcome: AuditOutcome | None = Query(None),
    actor_id: str | None = Query(None, max_length=64),
    search: str | None = Query(None, max_length=200),
    created_from: datetime | None = Query(None, alias="from"),
    created_to: datetime | None = Query(None, alias="to"),
    pages: PageParams = Depends(page_params),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    member = require_workspace_role(db, user, workspace_id)
    if not role_at_least(member.role, "admin"):
        actor_id = user.id  # non-admins only ever see their own events
    events, total = audit.list_events(
        db, workspace_id=workspace_id, event_type=event_type, outcome=outcome, actor_id=actor_id or None,
        search=search, created_from=_utc(created_from), created_to=_utc(created_to),
        offset=pages.offset, limit=pages.page_size,
    )
    return paginated(audit.events_to_dicts(db, events), total, pages.page, pages.page_size)

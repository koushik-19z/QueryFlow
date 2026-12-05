"""Approval workflow for data changes (plan F-024, docs/API.md 3.9).

Editors request; admins and owners decide. Approving re-validates the stored
request against the CURRENT schema snapshot and policy before anything runs, so
a stored approval can never replay a statement that is no longer valid."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.v1.deps import (
    ConnectionContext,
    PageParams,
    get_connection_for_user,
    get_current_user,
    get_db,
    page_params,
    require_workspace_role,
    role_at_least,
)
from app.core.errors import AppError, BadRequestError, ConflictError, ForbiddenError, NotFoundError
from app.core.time import iso, utcnow
from app.models import Approval, DbConnection, QueryDraft, User
from app.schemas.common import paginated
from app.schemas.mutations import (
    ApprovalCreateRequest,
    ApprovalDecisionRequest,
    ApprovalRejectRequest,
    ApprovalStatus,
    EmptyRequest,
)
from app.services import mutations as svc
from app.services.audit import record_event, user_refs
from app.services.schema import get_snapshot

router = APIRouter(prefix="/approvals", tags=["approvals"])

_REBUILD_ERRORS = ("POLICY_DENIED", "TABLE_NOT_FOUND", "UNKNOWN_COLUMN", "INVALID_FILTER", "BAD_REQUEST",
                   "SQL_PARSE_ERROR", "PAYLOAD_TOO_LARGE", "VALIDATION_ERROR")


# --------------------------------------------------------------------------- #
# Serialization
# --------------------------------------------------------------------------- #

def _to_dict(approval: Approval, users: dict[str, dict], *, detail: bool = False, preview: dict | None = None,
             preview_error: str | None = None) -> dict:
    payload = approval.payload_json or {}
    risk, reasons, estimate = approval.risk, list(approval.risk_reasons or []), approval.affected_rows_estimate
    if approval.status == "pending" and preview is not None:  # live values for a pending request
        risk, reasons, estimate = preview["risk"], preview["risk_reasons"], preview["affected_rows_estimate"]
        typed, phrase = preview["requires_typed_confirmation"], preview["confirmation_phrase"]
    else:
        typed = risk == "high"
        phrase = svc.confirmation_phrase(approval.statement_type, estimate, approval.target_table) if typed else None
    data: dict[str, Any] = {
        "id": approval.id,
        "workspace_id": approval.workspace_id,
        "connection_id": approval.connection_id,
        "kind": "mutation",
        "status": approval.status,
        "statement_type": approval.statement_type,
        "target_table": approval.target_table,
        "sql": approval.sql_text,
        "purpose": approval.purpose,
        "risk": risk,
        "risk_reasons": reasons,
        "affected_rows_estimate": estimate,
        "requires_typed_confirmation": typed,
        "confirmation_phrase": phrase,
        "requested_by": users.get(approval.requested_by) if approval.requested_by else None,
        "reviewer": users.get(approval.reviewer_id) if approval.reviewer_id else None,
        "decision": approval.decision,
        "decision_reason": approval.decision_reason,
        "decided_at": iso(approval.decided_at),
        "executed_at": iso(approval.executed_at),
        "affected_rows": approval.affected_rows,
        "run_id": approval.query_run_id,
        "error_message": approval.error_message,
        "rolled_back": approval.rolled_back,
        "schema_version": approval.schema_version,
        "draft_id": approval.draft_id,
        "created_at": iso(approval.created_at),
    }
    if detail:
        data["parameterized_sql"] = payload.get("parameterized_sql") or approval.sql_text
        data["parameters"] = payload.get("parameters") or []
        data["preview"] = preview if approval.status == "pending" else None
        data["preview_error"] = preview_error if approval.status == "pending" else None
    return data


def _users(db: Session, approvals: list[Approval]) -> dict[str, dict]:
    return user_refs(db, {a.requested_by for a in approvals} | {a.reviewer_id for a in approvals})


def _load(db: Session, user: User, approval_id: str, minimum: str = "viewer") -> tuple[Approval, str]:
    """-> (approval, caller's role). 404 for unknown ids and other workspaces."""
    approval = db.get(Approval, approval_id) if 0 < len(approval_id) <= 36 else None
    if approval is None:
        raise NotFoundError("approval", approval_id)
    try:
        member = require_workspace_role(db, user, approval.workspace_id, minimum)  # type: ignore[arg-type]
    except NotFoundError:
        raise NotFoundError("approval", approval_id) from None
    return approval, member.role


def _context(db: Session, user: User, approval: Approval, role: str) -> ConnectionContext | None:
    connection = db.get(DbConnection, approval.connection_id) if approval.connection_id else None
    if connection is None or connection.workspace_id != approval.workspace_id:
        return None
    member = require_workspace_role(db, user, approval.workspace_id)
    return ConnectionContext(connection=connection, workspace_id=approval.workspace_id, member=member,
                             role=role, user=user)  # type: ignore[arg-type]


def _live_preview(db: Session, user: User, approval: Approval, role: str
                  ) -> tuple[svc.Built | None, dict | None, str | None, AppError | None]:
    """Rebuilds the stored request against the current schema. The gate is asked
    with at least the editor role: whether the change may run is decided by the
    reviewer's role on approve, not by who happens to be looking at it."""
    ctx = _context(db, user, approval, role)
    if ctx is None:
        return None, None, "The connection this request was made for no longer exists.", None
    try:
        gate_role = role if role_at_least(role, "editor") else "editor"
        built = svc.build(db, ctx, svc.spec_from_approval(approval), role=gate_role)
        return built, svc.preview_dict(ctx, built), None, None
    except AppError as exc:
        return None, None, exc.message, exc
    except ValueError as exc:  # stored payload no longer matches the request schema
        return None, None, "The stored request is no longer valid.", BadRequestError(str(exc)[:200])


def _detail(db: Session, user: User, approval: Approval, role: str) -> dict:
    preview = error = None
    if approval.status == "pending":
        _, preview, error, _ = _live_preview(db, user, approval, role)
    return _to_dict(approval, _users(db, [approval]), detail=True, preview=preview, preview_error=error)


def _require_pending(approval: Approval) -> None:
    if approval.status != "pending":
        raise ConflictError(
            f"This request is already {approval.status}; only pending requests can be decided.",
            code="INVALID_STATE", details={"state": approval.status, "allowed": ["pending"]},
        )


def _lock_pending(db: Session, approval: Approval) -> Approval:
    """Row lock + status re-check so two reviewers cannot both execute a request."""
    locked = db.execute(
        select(Approval).where(Approval.id == approval.id).with_for_update().execution_options(populate_existing=True)
    ).scalar_one()
    _require_pending(locked)
    return locked


# --------------------------------------------------------------------------- #
# Routes
# --------------------------------------------------------------------------- #

@router.post("", status_code=201)
def create_approval(
    body: ApprovalCreateRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)
) -> dict:
    require_workspace_role(db, user, body.workspace_id, "editor")
    ctx = get_connection_for_user(db, user, body.connection_id, "editor")
    if ctx.workspace_id != body.workspace_id:
        raise NotFoundError("connection", body.connection_id)
    draft_id = None
    if body.draft_id:
        draft = db.get(QueryDraft, body.draft_id) if len(body.draft_id) <= 36 else None
        if draft is None or draft.workspace_id != body.workspace_id:
            raise NotFoundError("draft", body.draft_id)
        draft_id = draft.id
    built = svc.build(db, ctx, body.mutation)
    preview = svc.preview_dict(ctx, built)
    if preview["mutation_hash"] != body.mutation_hash:
        raise ConflictError(
            "The preview is out of date (the request or the schema changed). Preview the change again.",
            code="STALE_PREVIEW", details={"expected": preview["mutation_hash"]},
        )
    approval = Approval(
        workspace_id=body.workspace_id, connection_id=ctx.connection.id, draft_id=draft_id, kind="mutation",
        requested_by=user.id, purpose=body.purpose, statement_type=built.statement_type,
        target_table=built.table.qualified_name, sql_text=built.display_sql,
        payload_json={"mutation": body.mutation.spec_dict(), "parameterized_sql": built.parameterized_sql,
                      "parameters": built.parameters},
        mutation_hash=preview["mutation_hash"], risk=preview["risk"], risk_reasons=preview["risk_reasons"],
        affected_rows_estimate=preview["affected_rows_estimate"], schema_version=built.schema_version,
        status="pending",
    )
    db.add(approval)
    db.flush()
    record_event(
        db, workspace_id=body.workspace_id, actor_id=user.id, event_type="approval.requested",
        target_type="approval", target_id=approval.id,
        summary=f"Requested approval for {built.statement_type.upper()} on {built.table.qualified_name} "
                f"(risk {preview['risk']})",
        metadata={"statement_type": built.statement_type, "table": built.table.qualified_name, "kind": built.kind,
                  "risk": preview["risk"], "affected_rows_estimate": preview["affected_rows_estimate"],
                  "mutation_hash": preview["mutation_hash"], "draft_id": draft_id},
    )
    return _to_dict(approval, _users(db, [approval]), detail=True, preview=preview)


@router.get("")
def list_approvals(
    workspace_id: str = Query(..., min_length=1, max_length=64),
    status: ApprovalStatus | None = Query(None),
    pages: PageParams = Depends(page_params),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    require_workspace_role(db, user, workspace_id)
    conditions = [Approval.workspace_id == workspace_id]
    if status:
        conditions.append(Approval.status == status)
    total = db.execute(select(func.count()).select_from(Approval).where(*conditions)).scalar_one()
    rows = list(db.execute(
        select(Approval).where(*conditions).order_by(Approval.created_at.desc(), Approval.id.desc())
        .offset(pages.offset).limit(pages.page_size)
    ).scalars().all())
    users = _users(db, rows)
    return paginated([_to_dict(a, users) for a in rows], total, pages.page, pages.page_size)


@router.get("/{approval_id}")
def get_approval(approval_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    approval, role = _load(db, user, approval_id)
    return _detail(db, user, approval, role)


@router.post("/{approval_id}/approve")
def approve(
    approval_id: str, body: ApprovalDecisionRequest, db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    approval, role = _load(db, user, approval_id, "admin")
    _require_pending(approval)
    built, preview, message, error = _live_preview(db, user, approval, role)
    if built is None or preview is None:
        if error is not None and error.code not in _REBUILD_ERRORS:
            raise error  # for example 503 CONNECTION_UNAVAILABLE: nothing was decided
        ctx = _context(db, user, approval, role)
        version = get_snapshot(db, ctx.connection).version if ctx is not None else approval.schema_version
        record_event(
            db, workspace_id=approval.workspace_id, actor_id=user.id, event_type="approval.approved",
            outcome="denied", target_type="approval", target_id=approval.id,
            summary="Approval refused: the stored request no longer validates against the current schema",
            metadata={"error_code": error.code if error else "INVALID_STATE", "schema_version": version,
                      "requested_schema_version": approval.schema_version},
        )
        raise ConflictError(
            "This request no longer validates against the current schema or policy and was not executed: "
            + (message or "it cannot be rebuilt."),
            code="SCHEMA_CHANGED",
            details={"policy": error.details.get("policy") if error else None, "schema_version": version,
                     "reason": message},
        )
    if preview["requires_typed_confirmation"]:
        expected_text = preview["confirmation_phrase"] or ""
        if (body.confirmation_text or "").strip().lower() != expected_text.lower():
            raise BadRequestError(
                f'Type "{expected_text}" to confirm this high-risk change.', code="CONFIRMATION_MISMATCH",
                details={"expected": expected_text},
            )
    # Every UPDATE/DELETE (and any typed-confirmation change) is held to the previewed row count.
    expected_rows = svc.guarded_row_count(built, preview, body.expected_affected_rows)
    ctx = _context(db, user, approval, role)
    assert ctx is not None  # _live_preview succeeded with this connection
    approval = _lock_pending(db, approval)
    try:
        execution = svc.execute_approval(
            db, ctx, approval, reviewer=user, expected_affected_rows=expected_rows, built=built, reason=body.reason,
        )
    except AppError:
        db.rollback()
        raise
    db.refresh(approval)
    return {"approval": _to_dict(approval, _users(db, [approval]), detail=True), "execution": execution}


@router.post("/{approval_id}/reject")
def reject(
    approval_id: str, body: ApprovalRejectRequest, db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    approval, role = _load(db, user, approval_id, "admin")
    approval = _lock_pending(db, approval)
    approval.status = "rejected"
    approval.decision = "rejected"
    approval.decision_reason = body.reason
    approval.reviewer_id = user.id
    approval.decided_at = utcnow()
    record_event(
        db, workspace_id=approval.workspace_id, actor_id=user.id, event_type="approval.rejected",
        target_type="approval", target_id=approval.id,
        summary=f"Rejected {approval.statement_type.upper()} on {approval.target_table}; nothing was executed",
        metadata={"statement_type": approval.statement_type, "table": approval.target_table,
                  "requested_by": approval.requested_by, "reason": body.reason},
    )
    db.refresh(approval)
    return _detail(db, user, approval, role)


@router.post("/{approval_id}/cancel")
def cancel(
    approval_id: str, body: EmptyRequest | None = None, db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    approval, role = _load(db, user, approval_id)
    if approval.requested_by != user.id and not role_at_least(role, "admin"):
        raise ForbiddenError(
            "Only the requester or a workspace admin can cancel this request.",
            details={"required": "admin", "actual": role},
        )
    approval = _lock_pending(db, approval)
    approval.status = "cancelled"
    approval.decided_at = utcnow()
    record_event(
        db, workspace_id=approval.workspace_id, actor_id=user.id, event_type="approval.cancelled",
        target_type="approval", target_id=approval.id,
        summary=f"Cancelled the request for {approval.statement_type.upper()} on {approval.target_table}",
        metadata={"statement_type": approval.statement_type, "table": approval.target_table,
                  "requested_by": approval.requested_by},
    )
    db.refresh(approval)
    return _detail(db, user, approval, role)

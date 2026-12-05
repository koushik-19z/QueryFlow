"""Proposal lifecycle: read, edit, DDL preview, reject (docs/API.md 3.14).

Approval (the only step that touches the target database) lives in
``app/api/v1/proposals.py`` so that nothing under ``services/images`` can open
a target connection for execution."""

from __future__ import annotations

import re

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.v1.deps import require_workspace_role
from app.core.errors import AppError, ConflictError, NotFoundError
from app.core.time import iso, utcnow
from app.models import DbConnection, ImageProposal, UploadedAsset, User, WorkspaceMember
from app.schemas.images import ProposalBodyIn
from app.services.audit import record_event, user_refs
from app.services.images import ddl as ddl_builder
from app.services.images.proposal import confidence_summary, normalize_body
from app.services.schema import get_snapshot, refresh_snapshot, sandbox_names_in_use

_ID_RE = re.compile(r"^[0-9a-fA-F-]{1,64}$")
REVIEW_STATES = ("draft", "approved", "rejected")


def proposal_to_dict(db: Session, proposal: ImageProposal, *, asset: UploadedAsset | None = None,
                     users: dict[str, dict] | None = None) -> dict:
    users = users if users is not None else user_refs(db, {proposal.created_by, proposal.decided_by})
    return {
        "id": proposal.id,
        "asset_id": proposal.asset_id,
        "workspace_id": proposal.workspace_id,
        "connection_id": proposal.connection_id,
        "review_state": proposal.review_state,
        "source_type": proposal.source_type,
        "dialect": "postgres",
        "target_schema": "sandbox",
        "proposal": proposal.proposal_json,
        "confidence_summary": proposal.confidence_summary,
        "ddl": proposal.ddl_json,
        "model": proposal.model_json,
        "created_by": users.get(proposal.created_by) if proposal.created_by else None,
        "created_at": iso(proposal.created_at),
        "updated_at": iso(proposal.updated_at),
        "decided_by": users.get(proposal.decided_by) if proposal.decided_by else None,
        "decided_at": iso(proposal.decided_at),
        "decision_reason": proposal.decision_reason,
        "execution": proposal.execution_json,
    }


def load_proposal(db: Session, user: User, proposal_id: str, minimum: str = "viewer", *,
                  for_update: bool = False) -> tuple[ImageProposal, WorkspaceMember]:
    """404 for unknown proposals and for other workspaces; 403 when the role is too low."""
    proposal = None
    if _ID_RE.match(proposal_id or ""):
        query = select(ImageProposal).where(ImageProposal.id == proposal_id)
        if for_update:
            query = query.with_for_update()
        proposal = db.execute(query).scalar_one_or_none()
    if proposal is None:
        raise NotFoundError("proposal", proposal_id)
    try:
        require_workspace_role(db, user, proposal.workspace_id, "viewer")
    except NotFoundError:
        raise NotFoundError("proposal", proposal_id) from None
    member = require_workspace_role(db, user, proposal.workspace_id, minimum)  # type: ignore[arg-type]
    return proposal, member


def require_draft(proposal: ImageProposal) -> None:
    if proposal.review_state != "draft":
        raise ConflictError(
            f"This proposal is already {proposal.review_state} and can no longer be changed.",
            code="INVALID_STATE", details={"state": proposal.review_state, "allowed": ["draft"]},
        )


def connection_of(db: Session, proposal: ImageProposal) -> DbConnection:
    connection = db.get(DbConnection, proposal.connection_id) if proposal.connection_id else None
    if connection is None or connection.workspace_id != proposal.workspace_id:
        raise ConflictError(
            "The connection this proposal was made for no longer exists.", code="INVALID_STATE",
            details={"state": "connection_deleted", "allowed": []},
        )
    return connection


def get_proposal(db: Session, user: User, proposal_id: str) -> dict:
    proposal, _ = load_proposal(db, user, proposal_id)
    return proposal_to_dict(db, proposal)


def list_proposals(db: Session, user: User, workspace_id: str, *, review_state: str | None, offset: int,
                   limit: int) -> tuple[list[dict], int]:
    require_workspace_role(db, user, workspace_id)
    conditions = [ImageProposal.workspace_id == workspace_id]
    if review_state:
        if review_state not in REVIEW_STATES:
            raise AppError("VALIDATION_ERROR", "review_state must be draft, approved or rejected.", status_code=422,
                           details={"fields": [{"loc": ["query", "review_state"],
                                                "message": "must be draft, approved or rejected"}]})
        conditions.append(ImageProposal.review_state == review_state)
    total = db.execute(select(func.count()).select_from(ImageProposal).where(*conditions)).scalar_one()
    rows = db.execute(
        select(ImageProposal, UploadedAsset.file_name)
        .join(UploadedAsset, UploadedAsset.id == ImageProposal.asset_id)
        .where(*conditions).order_by(ImageProposal.created_at.desc(), ImageProposal.id)
        .offset(offset).limit(limit)
    ).all()
    users = user_refs(db, {p.created_by for p, _ in rows})
    items = []
    for proposal, file_name in rows:
        body = proposal.proposal_json or {}
        items.append({
            "id": proposal.id, "asset_id": proposal.asset_id, "workspace_id": proposal.workspace_id,
            "connection_id": proposal.connection_id, "review_state": proposal.review_state,
            "source_type": proposal.source_type, "entity_count": len(body.get("entities") or []),
            "relationship_count": len(body.get("relationships") or []),
            "confidence_summary": proposal.confidence_summary, "file_name": file_name,
            "created_by": users.get(proposal.created_by) if proposal.created_by else None,
            "created_at": iso(proposal.created_at), "updated_at": iso(proposal.updated_at),
        })
    return items, int(total)


def update_proposal(db: Session, user: User, proposal_id: str, body: ProposalBodyIn) -> dict:
    proposal, _ = load_proposal(db, user, proposal_id, "editor", for_update=True)
    require_draft(proposal)
    normalized = normalize_body(body.model_dump(mode="json"), strict=True)
    before = proposal.proposal_json or {}
    proposal.proposal_json = normalized
    proposal.source_type = normalized["source_type"]
    proposal.confidence_summary = confidence_summary(normalized)
    proposal.ddl_json = None
    proposal.ddl_hash = None
    proposal.updated_at = utcnow()
    db.flush()
    record_event(
        db, workspace_id=proposal.workspace_id, actor_id=user.id, event_type="proposal.updated",
        target_type="proposal", target_id=proposal.id,
        summary=f"Proposal edited: {len(normalized['entities'])} entities, "
                f"{len(normalized['relationships'])} relationships",
        metadata={"entity_count": len(normalized["entities"]),
                  "relationship_count": len(normalized["relationships"]),
                  "previous_entity_count": len(before.get("entities") or []),
                  "entities": [e["name"] for e in normalized["entities"]][:30]},
        commit=False,
    )
    db.commit()
    return proposal_to_dict(db, proposal)


def preview_ddl(db: Session, user: User, proposal_id: str) -> dict:
    proposal, _ = load_proposal(db, user, proposal_id, "viewer", for_update=True)
    require_draft(proposal)
    connection = connection_of(db, proposal)
    try:
        # Re-introspect so conflict detection sees tables created since the last sync.
        snapshot, _, _ = refresh_snapshot(db, connection)
        proposal, _ = load_proposal(db, user, proposal_id, "viewer", for_update=True)
    except AppError:
        db.rollback()
        proposal, _ = load_proposal(db, user, proposal_id, "viewer", for_update=True)
        snapshot = get_snapshot(db, connection)
    preview = ddl_builder.build_preview(proposal.id, proposal.proposal_json or {}, snapshot,
                                        sandbox_names_in_use(db, connection))
    proposal.ddl_json = preview
    proposal.ddl_hash = preview["ddl_hash"]
    db.flush()
    record_event(
        db, workspace_id=proposal.workspace_id, actor_id=user.id, event_type="ddl.previewed",
        target_type="proposal", target_id=proposal.id, summary=preview["summary"],
        metadata={"tables": preview["tables"], "statement_count": len(preview["statements"]),
                  "validation_status": preview["validation"]["status"], "conflicts": len(preview["conflicts"]),
                  "executable": preview["executable"], "ddl_hash": preview["ddl_hash"], "risk": preview["risk"],
                  "schema_version": snapshot.version},
        commit=False,
    )
    db.commit()
    return preview


def reject_proposal(db: Session, user: User, proposal_id: str, reason: str) -> dict:
    proposal, _ = load_proposal(db, user, proposal_id, "editor", for_update=True)
    require_draft(proposal)
    proposal.review_state = "rejected"
    proposal.decided_by = user.id
    proposal.decided_at = utcnow()
    proposal.decision_reason = reason
    proposal.updated_at = proposal.decided_at
    db.flush()
    record_event(
        db, workspace_id=proposal.workspace_id, actor_id=user.id, event_type="proposal.rejected",
        target_type="proposal", target_id=proposal.id, summary="Schema proposal rejected; no DDL was run",
        metadata={"reason": reason[:300]}, commit=False,
    )
    db.commit()
    return proposal_to_dict(db, proposal)

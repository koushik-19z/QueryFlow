"""Schema proposal routes (docs/API.md 3.14).

``approve`` is the single place where image-derived DDL reaches the target
database (docs/ARCHITECTURE.md section 2). It runs only server-generated,
re-validated statements, only in schema ``sandbox``, only after an admin/owner
typed the confirmation phrase for the exact DDL they previewed, and always in
ONE transaction with the owner role."""

from __future__ import annotations

import time

import psycopg
from fastapi import APIRouter, Depends, Query
from psycopg import errors as pg_errors
from psycopg import sql as pgsql
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from app.api.v1.deps import PageParams, get_current_user, get_db, page_params
from app.core.config import get_settings
from app.core.errors import AppError, BadRequestError, ConflictError, ForbiddenError
from app.core.identifiers import SANDBOX_SCHEMA, split_qualified
from app.core.logging import get_logger
from app.core.time import utcnow
from app.db.session import normalize_db_url
from app.db.targets import apply_write_limits, target_connection
from app.models import User
from app.schemas.common import paginated
from app.schemas.images import ProposalApproveRequest, ProposalRejectRequest, ProposalUpdateRequest
from app.services.audit import record_event, record_run
from app.services.images import ddl as ddl_builder
from app.services.images import lifecycle as svc
from app.services.schema import refresh_snapshot, register_sandbox_tables, sandbox_names_in_use
from app.services.sql_policy import validate_ddl

router = APIRouter(prefix="/proposals", tags=["proposals"])
log = get_logger("proposals")
DDL_TIMEOUT_MS = 30_000


@router.get("")
def list_proposals(
    workspace_id: str = Query(..., min_length=1, max_length=64),
    review_state: str | None = Query(None, max_length=16),
    page: PageParams = Depends(page_params),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    items, total = svc.list_proposals(db, user, workspace_id, review_state=review_state or None,
                                      offset=page.offset, limit=page.page_size)
    return paginated(items, total, page.page, page.page_size)


@router.get("/{proposal_id}")
def get_proposal(proposal_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    return svc.get_proposal(db, user, proposal_id)


@router.put("/{proposal_id}")
def update_proposal(proposal_id: str, body: ProposalUpdateRequest, db: Session = Depends(get_db),
                    user: User = Depends(get_current_user)) -> dict:
    return svc.update_proposal(db, user, proposal_id, body.proposal)


@router.post("/{proposal_id}/ddl-preview")
def ddl_preview(proposal_id: str, body: dict | None = None, db: Session = Depends(get_db),
                user: User = Depends(get_current_user)) -> dict:
    if body:
        raise AppError("VALIDATION_ERROR", "This request takes an empty JSON object.", status_code=422,
                       details={"fields": [{"loc": ["body"], "message": "unexpected fields"}]})
    return svc.preview_ddl(db, user, proposal_id)


@router.post("/{proposal_id}/reject")
def reject(proposal_id: str, body: ProposalRejectRequest, db: Session = Depends(get_db),
           user: User = Depends(get_current_user)) -> dict:
    return svc.reject_proposal(db, user, proposal_id, body.reason)


# --------------------------------------------------------------------------- #
# Approve: the only execution path for image-derived DDL
# --------------------------------------------------------------------------- #

def _role_name(url: str, fallback: str) -> str:
    try:
        return make_url(normalize_db_url(url)).username or fallback
    except Exception:  # noqa: BLE001 - configuration problems fall back to the documented role names
        return fallback


def _grant_statements(tables: list[str]) -> list[pgsql.Composed]:
    """SELECT for the reader, DML for the writer, on every created table."""
    settings = get_settings()
    reader = _role_name(settings.target_reader_url, "queryflow_reader")
    writer = _role_name(settings.target_writer_url, "queryflow_writer")
    grants: list[pgsql.Composed] = []
    for qualified in tables:
        schema, table = split_qualified(qualified, SANDBOX_SCHEMA)
        target = pgsql.Identifier(schema, table)
        grants.append(pgsql.SQL("GRANT SELECT ON {} TO {}").format(target, pgsql.Identifier(reader)))
        grants.append(pgsql.SQL("GRANT SELECT, INSERT, UPDATE, DELETE ON {} TO {}").format(
            target, pgsql.Identifier(writer)))
    return grants


@router.post("/{proposal_id}/approve")
def approve(proposal_id: str, body: ProposalApproveRequest, db: Session = Depends(get_db),
            user: User = Depends(get_current_user)) -> dict:
    proposal, member = svc.load_proposal(db, user, proposal_id, "admin")
    svc.require_draft(proposal)
    connection = svc.connection_of(db, proposal)
    if not proposal.ddl_json or not proposal.ddl_hash:
        raise ConflictError("Preview the DDL before approving it.", code="STALE_PREVIEW", details={"expected": None})

    # Fresh introspection (commits), then lock the proposal row for the rest of the request.
    snapshot, _, _ = refresh_snapshot(db, connection)
    proposal, member = svc.load_proposal(db, user, proposal_id, "admin", for_update=True)
    svc.require_draft(proposal)

    # The DDL is regenerated from the stored proposal: what runs is never client- or model-supplied text.
    preview = ddl_builder.build_preview(proposal.id, proposal.proposal_json or {}, snapshot,
                                        sandbox_names_in_use(db, connection))
    if body.ddl_hash != preview["ddl_hash"]:
        raise ConflictError(
            "The proposal changed since this DDL was previewed. Preview it again before approving.",
            code="STALE_PREVIEW", details={"expected": preview["ddl_hash"]},
        )
    phrase = preview["confirmation_phrase"]
    if body.confirmation_text.strip().lower() != phrase.lower():
        raise BadRequestError("The confirmation text does not match.", code="CONFIRMATION_MISMATCH",
                              details={"expected": phrase})
    statements = preview["statements"]
    tables = preview["tables"]
    if not statements:
        raise BadRequestError("The proposal has no entities with columns, so there is nothing to create.")
    taken = [c["table"] for c in preview["conflicts"]]
    if taken:
        raise ConflictError(
            f"{', '.join(taken)} already exist{'s' if len(taken) == 1 else ''} in {SANDBOX_SCHEMA}. Rename the "
            "entities and preview again.", code="TABLE_ALREADY_EXISTS", details={"tables": taken},
        )
    decision = validate_ddl([s["sql"] for s in statements], snapshot, member.role)
    structural = ddl_builder.structural_violations(statements)
    if decision.status != "passed" or structural:
        policy = decision.to_dict()
        policy["violations"] = policy["violations"] + [
            {"code": v.code, "message": v.message, "detail": dict(v.detail)} for v in structural]
        policy["status"] = "failed"
        first = policy["violations"][0]["message"] if policy["violations"] else "The DDL is not allowed."
        record_event(
            db, workspace_id=proposal.workspace_id, actor_id=user.id, event_type="ddl.failed", outcome="denied",
            target_type="proposal", target_id=proposal.id, summary="Approved DDL was denied by re-validation",
            metadata={"violations": [v["code"] for v in policy["violations"]], "ddl_hash": preview["ddl_hash"]},
        )
        raise ForbiddenError(first, code="POLICY_DENIED", details={"policy": policy})

    ddl_sql = preview["ddl_sql"]
    common = {"tables": tables, "statement_count": len(statements), "ddl_hash": preview["ddl_hash"],
              "asset_id": proposal.asset_id, "schema_version_before": snapshot.version}
    record_event(
        db, workspace_id=proposal.workspace_id, actor_id=user.id, event_type="proposal.approved",
        target_type="proposal", target_id=proposal.id,
        summary=f"Schema proposal approved: {preview['summary']}",
        metadata={**common, "reason": (body.reason or "")[:300] or None,
                  "self_approved": proposal.created_by == user.id},
        commit=False,
    )
    policy_compact = {"status": "allowed", "statement_type": "create", "risk": "high", "violations": []}

    started = time.perf_counter()

    def elapsed() -> int:
        return int((time.perf_counter() - started) * 1000)

    executed = 0
    failure: tuple[BaseException, bool | None] | None = None
    with target_connection(connection, "owner") as conn:
        transaction = conn.begin()
        raw = conn.connection.driver_connection
        phase = "statements"
        try:
            apply_write_limits(conn, statement_timeout_ms=DDL_TIMEOUT_MS)
            with raw.cursor() as cursor:  # type: ignore[union-attr]
                for statement in statements:
                    cursor.execute(statement["sql"])
                    executed += 1
                for grant in _grant_statements(tables):
                    cursor.execute(grant)
            phase = "commit"
            transaction.commit()
        except Exception as exc:  # noqa: BLE001 - classified below; non-database errors are re-raised
            rolled_back: bool | None = None
            if phase != "commit":
                try:
                    transaction.rollback()
                    rolled_back = not bool(getattr(raw, "closed", False))
                except Exception:  # noqa: BLE001 - the rollback could not be confirmed
                    rolled_back = None
            original = getattr(exc, "orig", None) or exc
            if not isinstance(original, psycopg.Error):
                db.rollback()
                raise
            failure = (original, rolled_back)
    duration_ms = elapsed()

    if failure is not None:
        original, rolled_back = failure
        diag = getattr(original, "diag", None)
        db_message = (getattr(diag, "message_primary", None) or str(original).split("\n")[0]
                      or "Database error").strip()[:500]
        pg_code = getattr(original, "sqlstate", None)
        duplicate = isinstance(original, pg_errors.DuplicateTable)
        message = ("The schema change failed in the database"
                   + (" and was rolled back; no table was created." if rolled_back
                      else "; the rollback could not be confirmed. Refresh the schema to see what exists."))
        run = record_run(
            db, workspace_id=proposal.workspace_id, connection_id=connection.id, actor_id=user.id, run_type="ddl",
            source="image", status="rolled_back" if rolled_back else ("unknown" if rolled_back is None else "failed"),
            statement_type="create", sql_text=ddl_sql, tables_used=tables, duration_ms=duration_ms,
            error_code="TABLE_ALREADY_EXISTS" if duplicate else "DDL_EXECUTION_FAILED", error_message=db_message,
            policy=policy_compact, commit=False,
        )
        proposal.execution_json = {
            "status": "failed", "run_id": run.id, "created_tables": [],
            "statements_executed": 0 if rolled_back else executed, "duration_ms": duration_ms,
            "rolled_back": rolled_back, "schema_version": snapshot.version,
            "error": {"code": "TABLE_ALREADY_EXISTS" if duplicate else "DDL_EXECUTION_FAILED",
                      "message": f"{message} Database message: {db_message}"},
        }
        proposal.run_id = run.id
        proposal.updated_at = utcnow()
        record_event(
            db, workspace_id=proposal.workspace_id, actor_id=user.id, event_type="ddl.failed", outcome="error",
            target_type="proposal", target_id=proposal.id,
            summary="Approved DDL failed" + ("; everything was rolled back" if rolled_back
                                             else "; rollback could not be confirmed"),
            metadata={**common, "run_id": run.id, "rolled_back": rolled_back, "pg_code": pg_code,
                      "failed_at_statement": executed + 1, "duration_ms": duration_ms},
            commit=False,
        )
        db.commit()
        details = {"run_id": run.id, "rolled_back": rolled_back, "db_message": db_message, "pg_code": pg_code}
        if duplicate:
            raise ConflictError("A table with one of these names was created in the meantime. Nothing was changed.",
                                code="TABLE_ALREADY_EXISTS", details={**details, "tables": tables})
        raise AppError("DDL_EXECUTION_FAILED", message, status_code=400, details=details)

    run = record_run(
        db, workspace_id=proposal.workspace_id, connection_id=connection.id, actor_id=user.id, run_type="ddl",
        source="image", status="succeeded", statement_type="create", sql_text=ddl_sql, tables_used=tables,
        row_count=0, duration_ms=duration_ms, policy=policy_compact, commit=False,
    )
    now = utcnow()
    execution = {
        "status": "succeeded", "run_id": run.id, "created_tables": tables, "statements_executed": len(statements),
        "duration_ms": duration_ms, "rolled_back": False, "schema_version": snapshot.version, "error": None,
    }
    proposal.review_state = "approved"
    proposal.decided_by = user.id
    proposal.decided_at = now
    proposal.decision_reason = (body.reason or "").strip() or None
    proposal.run_id = run.id
    proposal.execution_json = execution
    proposal.updated_at = now
    record_event(
        db, workspace_id=proposal.workspace_id, actor_id=user.id, event_type="ddl.executed",
        target_type="proposal", target_id=proposal.id,
        summary=f"Created {', '.join(tables)} in one transaction",
        metadata={**common, "run_id": run.id, "duration_ms": duration_ms, "rolled_back": False},
        commit=False,
    )
    # Ownership: only this workspace's snapshot will contain the new tables.
    register_sandbox_tables(db, connection, [split_qualified(t, SANDBOX_SCHEMA)[1] for t in tables],
                            source="image", user_id=user.id)
    db.commit()

    try:
        refreshed, _, _ = refresh_snapshot(db, connection, user)
        execution = {**execution, "schema_version": refreshed.version}
        proposal, _ = svc.load_proposal(db, user, proposal_id, "admin")
        proposal.execution_json = execution
        db.commit()
    except AppError:
        db.rollback()
        log.warning("schema refresh after DDL approval failed; the tables exist and appear on the next refresh")
        proposal, _ = svc.load_proposal(db, user, proposal_id, "admin")
    return {"proposal": svc.proposal_to_dict(db, proposal), "execution": execution}

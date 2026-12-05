"""SQL studio routes: validate, execute, explain, format (docs/API.md 3.6).

The server is authoritative: the client never decides that a statement is safe.
Every execute/explain re-validates the SQL with the policy gate."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.api.v1.deps import get_connection_for_user, get_current_user, get_db
from app.models import User
from app.schemas.sql import ExecuteRequest, ExplainRequest, FormatRequest, ValidateRequest
from app.services import execution
from app.services.schema import get_snapshot
from app.services.sql_policy import format_sql, validate_sql

router = APIRouter(prefix="/sql", tags=["sql"])


@router.post("/validate")
def validate(body: ValidateRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """Policy decision for editor SQL. No side effects: no run, no audit event."""
    ctx = get_connection_for_user(db, user, body.connection_id)
    snapshot = get_snapshot(db, ctx.connection)
    return validate_sql(body.sql, snapshot, body.mode, ctx.role).to_dict()


@router.post("/execute")
def execute(body: ExecuteRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """Runs one SELECT with the reader role in a READ ONLY transaction."""
    ctx = get_connection_for_user(db, user, body.connection_id)
    result = execution.execute_select(
        db, ctx, body.sql, source=body.source, draft_id=body.draft_id, max_rows=body.max_rows,
    )
    return result.to_dict()


@router.post("/explain")
def explain(body: ExplainRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """EXPLAIN (FORMAT JSON) of a validated SELECT, with cautious hints."""
    ctx = get_connection_for_user(db, user, body.connection_id)
    return execution.explain_select(db, ctx, body.sql, analyze=body.analyze)


@router.post("/format")
def format_(body: FormatRequest, user: User = Depends(get_current_user)) -> dict:
    """Pretty print. Formatting never implies the statement is allowed."""
    return {"sql": format_sql(body.sql)}

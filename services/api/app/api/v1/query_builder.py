"""Visual query builder route (docs/API.md 3.8). Produces SQL text only; running
it goes through /sql/execute and the policy gate like any other statement."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.api.v1.deps import get_connection_for_user, get_current_user, get_db
from app.models import User
from app.schemas.query_builder import QueryBuilderRequest
from app.services.schema import get_snapshot
from app.services.tables.builder import build_query

router = APIRouter(prefix="/query-builder", tags=["query-builder"])


@router.post("/sql")
def build_sql(
    body: QueryBuilderRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)
) -> dict:
    ctx = get_connection_for_user(db, user, body.connection_id)
    snapshot = get_snapshot(db, ctx.connection)
    sql_text, decision, warnings = build_query(snapshot, body, ctx.role)
    return {
        "sql": sql_text,
        "policy": decision.to_dict(),
        "tables_used": decision.tables_used,
        "warnings": warnings,
    }

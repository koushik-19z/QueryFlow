"""AI routes (docs/API.md 3.13). Model output is a candidate only: nothing here
executes SQL. Running a draft goes through POST /sql/execute (re-validated) or,
for data changes, through the mutation preview + approval flow."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.v1.deps import PageParams, get_current_user, get_db, page_params
from app.core.ratelimit import check_rate_limit
from app.models import User
from app.schemas.ai import ExplainSqlRequest, RegenerateRequest, SqlDraftRequest
from app.schemas.common import paginated
from app.services.ai import drafts as svc

router = APIRouter(prefix="/ai", tags=["ai"])


@router.post("/sql-drafts", status_code=201)
def create_sql_draft(body: SqlDraftRequest, db: Session = Depends(get_db),
                     user: User = Depends(get_current_user)) -> dict:
    check_rate_limit(user.id, "ai")
    return svc.create_draft(db, user, body)


@router.get("/sql-drafts")
def list_sql_drafts(
    workspace_id: str = Query(..., min_length=1, max_length=64),
    conversation_id: str | None = Query(None, max_length=64),
    page: PageParams = Depends(page_params),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    items, total = svc.list_drafts(db, user, workspace_id, conversation_id=conversation_id or None,
                                   offset=page.offset, limit=page.page_size)
    return paginated(items, total, page.page, page.page_size)


@router.get("/sql-drafts/{draft_id}")
def get_sql_draft(draft_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    return svc.get_draft(db, user, draft_id)


@router.post("/sql-drafts/{draft_id}/regenerate", status_code=201)
def regenerate_sql_draft(draft_id: str, body: RegenerateRequest | None = None, db: Session = Depends(get_db),
                         user: User = Depends(get_current_user)) -> dict:
    check_rate_limit(user.id, "ai")
    return svc.regenerate_draft(db, user, draft_id, body.feedback if body else None)


@router.post("/explain")
def explain(body: ExplainSqlRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    check_rate_limit(user.id, "ai")
    return svc.explain_sql(db, user, body)

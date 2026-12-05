"""Mutation preview (docs/API.md 3.9). Executes nothing on the target database."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.api.v1.deps import get_connection_for_user, get_current_user, get_db
from app.models import User
from app.schemas.mutations import MutationRequest
from app.services import mutations as svc

router = APIRouter(prefix="/mutations", tags=["mutations"])


@router.post("/preview")
def preview(body: MutationRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    ctx = get_connection_for_user(db, user, body.connection_id, "editor")
    return svc.build_preview(db, ctx, body)

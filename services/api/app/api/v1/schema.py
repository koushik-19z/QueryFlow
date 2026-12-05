from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.api.v1.deps import get_connection_for_user, get_current_user, get_db
from app.models import User
from app.schemas.schema import SchemaRefreshResult, SchemaSnapshotOut
from app.services.schema import get_snapshot, refresh_snapshot

router = APIRouter(prefix="/connections", tags=["schema"])


@router.get("/{connection_id}/schema", response_model=SchemaSnapshotOut)
def get_schema(connection_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """Latest stored snapshot (captures version 1 if none exists)."""
    ctx = get_connection_for_user(db, user, connection_id)
    snapshot = get_snapshot(db, ctx.connection)
    return snapshot.model_dump(mode="json", by_alias=True)


@router.post("/{connection_id}/schema/refresh", response_model=SchemaRefreshResult)
def refresh_schema(connection_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """Re-introspects with the owner role; a new version is stored only when the hash changed."""
    ctx = get_connection_for_user(db, user, connection_id)
    snapshot, changed, previous_version = refresh_snapshot(db, ctx.connection, user)
    return {
        "changed": changed,
        "previous_version": previous_version,
        "snapshot": snapshot.model_dump(mode="json", by_alias=True),
    }

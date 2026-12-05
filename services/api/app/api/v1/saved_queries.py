"""Saved query library (docs/API.md 3.11). Saving stores text only; a saved
query passes the policy gate when it is run, like any other SQL."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.v1.deps import get_current_user, get_db, require_workspace_role, role_at_least
from app.core.config import get_settings
from app.core.errors import AppError, ConflictError, ForbiddenError, NotFoundError
from app.core.time import iso, utcnow
from app.models import DbConnection, SavedQuery, User
from app.schemas.saved_queries import SavedQueryCreate, SavedQueryUpdate
from app.services.audit import record_event, sql_hash, user_refs

router = APIRouter(prefix="/saved-queries", tags=["saved-queries"])


def _out(query: SavedQuery, owners: dict[str, dict]) -> dict:
    return {
        "id": query.id,
        "workspace_id": query.workspace_id,
        "connection_id": query.connection_id,
        "name": query.name,
        "description": query.description,
        "sql_text": query.sql_text,
        "tags": list(query.tags or []),
        "owner": owners.get(query.owner_id) if query.owner_id else None,
        "created_at": iso(query.created_at),
        "updated_at": iso(query.updated_at),
    }


def _one(db: Session, query: SavedQuery) -> dict:
    return _out(query, user_refs(db, {query.owner_id}))


def _check_sql_size(sql_text: str) -> None:
    limit = get_settings().sql_max_query_chars
    if len(sql_text) > limit:
        raise AppError("PAYLOAD_TOO_LARGE", f"The SQL text is longer than {limit} characters.",
                       status_code=413, details={"limit": limit})


def _check_connection(db: Session, workspace_id: str, connection_id: str | None) -> str | None:
    if not connection_id:
        return None
    connection = db.get(DbConnection, connection_id) if len(connection_id) <= 36 else None
    if connection is None or connection.workspace_id != workspace_id:
        raise NotFoundError("connection", connection_id)
    return connection.id


def _name_taken(name: str) -> ConflictError:
    return ConflictError(f'A saved query named "{name}" already exists in this workspace.',
                         details={"field": "name"})


def _exists(db: Session, workspace_id: str, name: str, exclude_id: str | None = None) -> bool:
    statement = select(SavedQuery.id).where(SavedQuery.workspace_id == workspace_id, SavedQuery.name == name)
    if exclude_id:
        statement = statement.where(SavedQuery.id != exclude_id)
    return db.execute(statement.limit(1)).first() is not None


def _load(db: Session, user: User, query_id: str) -> tuple[SavedQuery, str]:
    query = db.get(SavedQuery, query_id) if 0 < len(query_id) <= 36 else None
    if query is None:
        raise NotFoundError("saved_query", query_id)
    try:
        member = require_workspace_role(db, user, query.workspace_id)
    except NotFoundError:
        raise NotFoundError("saved_query", query_id) from None
    return query, member.role


def _require_owner_or_admin(query: SavedQuery, user: User, role: str) -> None:
    if query.owner_id != user.id and not role_at_least(role, "admin"):
        raise ForbiddenError(
            "Only the person who saved this query or a workspace admin can change it.",
            details={"required": "admin", "actual": role},
        )
    if not role_at_least(role, "editor"):
        raise ForbiddenError(
            "This action requires the editor role or higher. Your role is viewer.",
            details={"required": "editor", "actual": role},
        )


@router.get("")
def list_saved_queries(
    workspace_id: str = Query(..., min_length=1, max_length=64),
    search: str | None = Query(None, max_length=200),
    tag: str | None = Query(None, max_length=30),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    require_workspace_role(db, user, workspace_id)
    statement = select(SavedQuery).where(SavedQuery.workspace_id == workspace_id)
    if search and search.strip():
        needle = search.strip()
        statement = statement.where(or_(
            SavedQuery.name.icontains(needle, autoescape=True),
            SavedQuery.description.icontains(needle, autoescape=True),
            SavedQuery.sql_text.icontains(needle, autoescape=True),
        ))
    if tag and tag.strip():
        statement = statement.where(SavedQuery.tags.contains([tag.strip()]))
    rows = list(db.execute(statement.order_by(func.lower(SavedQuery.name), SavedQuery.id)).scalars().all())
    owners = user_refs(db, {q.owner_id for q in rows})
    return {"items": [_out(q, owners) for q in rows]}


@router.post("", status_code=201)
def create_saved_query(
    body: SavedQueryCreate, db: Session = Depends(get_db), user: User = Depends(get_current_user)
) -> dict:
    require_workspace_role(db, user, body.workspace_id, "editor")
    _check_sql_size(body.sql_text)
    connection_id = _check_connection(db, body.workspace_id, body.connection_id)
    if _exists(db, body.workspace_id, body.name):
        raise _name_taken(body.name)
    query = SavedQuery(
        workspace_id=body.workspace_id, connection_id=connection_id, owner_id=user.id, name=body.name,
        description=body.description or None, sql_text=body.sql_text, tags=body.tags or [],
    )
    db.add(query)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise _name_taken(body.name) from None
    record_event(
        db, workspace_id=body.workspace_id, actor_id=user.id, event_type="saved_query.created",
        target_type="saved_query", target_id=query.id, summary=f'Saved query "{query.name}"',
        metadata={"name": query.name, "query_hash": sql_hash(query.sql_text), "tags": query.tags},
    )
    return _one(db, query)


@router.get("/{query_id}")
def get_saved_query(query_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    query, _ = _load(db, user, query_id)
    return _one(db, query)


@router.put("/{query_id}")
def update_saved_query(
    query_id: str, body: SavedQueryUpdate, db: Session = Depends(get_db), user: User = Depends(get_current_user)
) -> dict:
    query, role = _load(db, user, query_id)
    _require_owner_or_admin(query, user, role)
    fields = body.model_fields_set
    changed: list[str] = []
    if "name" in fields and body.name != query.name:
        if _exists(db, query.workspace_id, body.name or "", exclude_id=query.id):
            raise _name_taken(body.name or "")
        query.name = body.name or query.name
        changed.append("name")
    if "description" in fields:
        query.description = body.description or None
        changed.append("description")
    if "sql_text" in fields and body.sql_text is not None:
        _check_sql_size(body.sql_text)
        query.sql_text = body.sql_text
        changed.append("sql_text")
    if "tags" in fields:
        query.tags = body.tags or []
        changed.append("tags")
    if "connection_id" in fields:
        query.connection_id = _check_connection(db, query.workspace_id, body.connection_id)
        changed.append("connection_id")
    query.updated_at = utcnow()
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise _name_taken(body.name or "") from None
    record_event(
        db, workspace_id=query.workspace_id, actor_id=user.id, event_type="saved_query.updated",
        target_type="saved_query", target_id=query.id, summary=f'Updated saved query "{query.name}"',
        metadata={"name": query.name, "changed": changed, "query_hash": sql_hash(query.sql_text)},
    )
    db.refresh(query)
    return _one(db, query)


@router.delete("/{query_id}", status_code=204)
def delete_saved_query(
    query_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)
) -> Response:
    query, role = _load(db, user, query_id)
    _require_owner_or_admin(query, user, role)
    workspace_id, name, deleted_id = query.workspace_id, query.name, query.id
    db.delete(query)
    record_event(
        db, workspace_id=workspace_id, actor_id=user.id, event_type="saved_query.deleted",
        target_type="saved_query", target_id=deleted_id, summary=f'Deleted saved query "{name}"',
        metadata={"name": name},
    )
    return Response(status_code=204)

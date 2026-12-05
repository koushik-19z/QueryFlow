from __future__ import annotations

from fastapi import APIRouter, Depends, Response
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.v1._common import member_count, member_out, workspace_out, workspaces_for_user
from app.api.v1.deps import ROLE_ORDER, get_current_user, get_db, require_workspace_role
from app.core.errors import ConflictError, NotFoundError
from app.models import User, Workspace, WorkspaceMember
from app.schemas.auth import normalize_email
from app.schemas.common import ItemList
from app.schemas.workspace import MemberAdd, MemberUpdate, WorkspaceCreate, WorkspaceMemberOut, WorkspaceOut
from app.services.audit import record_event
from app.services.connections import create_default_connection

router = APIRouter(prefix="/workspaces", tags=["workspaces"])


@router.get("", response_model=ItemList[WorkspaceOut])
def list_workspaces(db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    return {"items": workspaces_for_user(db, user)}


@router.post("", response_model=WorkspaceOut, status_code=201)
def create_workspace(
    body: WorkspaceCreate, db: Session = Depends(get_db), user: User = Depends(get_current_user)
) -> dict:
    workspace = Workspace(name=body.name, owner_user_id=user.id)
    db.add(workspace)
    db.flush()
    db.add(WorkspaceMember(workspace_id=workspace.id, user_id=user.id, role="owner"))
    connection = create_default_connection(db, workspace.id, user.id)
    record_event(
        db, workspace_id=workspace.id, actor_id=user.id, event_type="workspace.created",
        target_type="workspace", target_id=workspace.id, summary=f"Workspace \"{workspace.name}\" created",
        metadata={"name": workspace.name, "default_connection_id": connection.id}, commit=False,
    )
    db.commit()
    return workspace_out(workspace, "owner", 1)


@router.get("/{workspace_id}", response_model=WorkspaceOut)
def get_workspace(workspace_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    member = require_workspace_role(db, user, workspace_id)
    workspace = db.get(Workspace, workspace_id)
    if workspace is None:  # pragma: no cover - membership implies existence
        raise NotFoundError("workspace", workspace_id)
    return workspace_out(workspace, member.role, member_count(db, workspace_id))


@router.get("/{workspace_id}/members", response_model=ItemList[WorkspaceMemberOut])
def list_members(workspace_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    require_workspace_role(db, user, workspace_id)
    rows = db.execute(
        select(WorkspaceMember, User)
        .join(User, User.id == WorkspaceMember.user_id)
        .where(WorkspaceMember.workspace_id == workspace_id)
    ).all()
    items = [member_out(m, u) for m, u in rows]
    items.sort(key=lambda item: (-ROLE_ORDER.get(item["role"], 0), item["joined_at"], item["email"]))
    return {"items": items}


@router.post("/{workspace_id}/members", response_model=WorkspaceMemberOut, status_code=201)
def add_member(
    workspace_id: str, body: MemberAdd, db: Session = Depends(get_db), user: User = Depends(get_current_user)
) -> dict:
    require_workspace_role(db, user, workspace_id, "admin")
    try:
        email = normalize_email(body.email)
    except ValueError:
        email = body.email.strip().lower()
    target = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
    if target is None or target.status != "active":
        raise NotFoundError(
            "user", code="USER_NOT_FOUND",
            message="No account exists for this email. The person must register first.",
        ).with_details({"email": email})
    if db.get(WorkspaceMember, (workspace_id, target.id)) is not None:
        raise ConflictError("This user is already a member of the workspace.", code="ALREADY_MEMBER")
    member = WorkspaceMember(workspace_id=workspace_id, user_id=target.id, role=body.role)
    db.add(member)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise ConflictError("This user is already a member of the workspace.", code="ALREADY_MEMBER") from None
    record_event(
        db, workspace_id=workspace_id, actor_id=user.id, event_type="member.added",
        target_type="user", target_id=target.id, summary=f"{target.email} added as {body.role}",
        metadata={"email": target.email, "role": body.role},
    )
    return member_out(member, target)


def _load_modifiable_member(db: Session, user: User, workspace_id: str, user_id: str) -> tuple[WorkspaceMember, User]:
    require_workspace_role(db, user, workspace_id, "admin")
    row = db.execute(
        select(WorkspaceMember, User)
        .join(User, User.id == WorkspaceMember.user_id)
        .where(WorkspaceMember.workspace_id == workspace_id, WorkspaceMember.user_id == user_id)
    ).first()
    if row is None:
        raise NotFoundError("member", user_id)
    member, target = row
    workspace = db.get(Workspace, workspace_id)
    if member.role == "owner" or (workspace is not None and workspace.owner_user_id == target.id):
        raise ConflictError(
            "The workspace owner's membership cannot be changed.", code="INVALID_STATE",
            details={"state": "owner", "allowed": []},
        )
    if target.id == user.id:
        raise ConflictError(
            "You cannot change or remove your own membership.", code="INVALID_STATE",
            details={"state": "self", "allowed": []},
        )
    return member, target


@router.patch("/{workspace_id}/members/{user_id}", response_model=WorkspaceMemberOut)
def update_member(
    workspace_id: str, user_id: str, body: MemberUpdate,
    db: Session = Depends(get_db), user: User = Depends(get_current_user),
) -> dict:
    member, target = _load_modifiable_member(db, user, workspace_id, user_id)
    previous = member.role
    if previous != body.role:
        member.role = body.role
        db.add(member)
        record_event(
            db, workspace_id=workspace_id, actor_id=user.id, event_type="member.role_changed",
            target_type="user", target_id=target.id,
            summary=f"{target.email} role changed from {previous} to {body.role}",
            metadata={"email": target.email, "from": previous, "to": body.role},
        )
    return member_out(member, target)


@router.delete("/{workspace_id}/members/{user_id}", status_code=204)
def remove_member(
    workspace_id: str, user_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)
) -> Response:
    member, target = _load_modifiable_member(db, user, workspace_id, user_id)
    previous = member.role
    db.delete(member)
    record_event(
        db, workspace_id=workspace_id, actor_id=user.id, event_type="member.removed",
        target_type="user", target_id=target.id, summary=f"{target.email} removed from the workspace",
        metadata={"email": target.email, "role": previous},
    )
    return Response(status_code=204)

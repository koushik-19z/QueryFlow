"""Serialization helpers shared by the foundation route modules.
(Module names starting with "_" are skipped by router auto-discovery.)"""

from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.v1.deps import ROLE_ORDER
from app.core.time import iso
from app.models import User, Workspace, WorkspaceMember


def user_out(user: User) -> dict:
    return {
        "id": user.id,
        "email": user.email,
        "display_name": user.display_name,
        "status": user.status,
        "created_at": iso(user.created_at),
    }


def member_count(db: Session, workspace_id: str) -> int:
    return int(
        db.execute(
            select(func.count()).select_from(WorkspaceMember).where(WorkspaceMember.workspace_id == workspace_id)
        ).scalar_one()
    )


def workspace_out(workspace: Workspace, role: str, members: int) -> dict:
    return {
        "id": workspace.id,
        "name": workspace.name,
        "owner_user_id": workspace.owner_user_id,
        "role": role,
        "member_count": int(members),
        "created_at": iso(workspace.created_at),
    }


def workspaces_for_user(db: Session, user: User) -> list[dict]:
    """Workspaces the user belongs to, each with the caller's role and member count.
    Ordered: highest role first, then oldest."""
    counts = (
        select(WorkspaceMember.workspace_id, func.count().label("n"))
        .group_by(WorkspaceMember.workspace_id)
        .subquery()
    )
    rows = db.execute(
        select(Workspace, WorkspaceMember.role, counts.c.n)
        .join(WorkspaceMember, WorkspaceMember.workspace_id == Workspace.id)
        .join(counts, counts.c.workspace_id == Workspace.id)
        .where(WorkspaceMember.user_id == user.id)
        .order_by(Workspace.created_at, Workspace.id)
    ).all()
    items = [workspace_out(ws, role, n) for ws, role, n in rows]
    items.sort(key=lambda w: -ROLE_ORDER.get(w["role"], 0))  # stable: keeps the age order within a role
    return items


def default_workspace_id(workspaces: list[dict]) -> str | None:
    return workspaces[0]["id"] if workspaces else None


def member_out(member: WorkspaceMember, user: User) -> dict:
    return {
        "user_id": user.id,
        "email": user.email,
        "display_name": user.display_name,
        "role": member.role,
        "joined_at": iso(member.created_at),
    }

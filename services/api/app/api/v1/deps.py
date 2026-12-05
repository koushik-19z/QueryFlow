"""Shared FastAPI dependencies and authorization helpers.

Tenant isolation rule (applied on EVERY route): a resource in a workspace the
caller does not belong to answers 404 NOT_FOUND (never 403, so existence is not
confirmed); a resource the caller can see but lacks the role for answers
403 INSUFFICIENT_ROLE."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

from fastapi import Depends, Query, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ForbiddenError, NotFoundError, UnauthenticatedError
from app.core.logging import get_logger
from app.core.security import decode_access_token
from app.db.session import get_db
from app.models import DbConnection, User, Workspace, WorkspaceMember

Role = Literal["viewer", "editor", "admin", "owner"]
ROLE_ORDER: dict[str, int] = {"viewer": 0, "editor": 1, "admin": 2, "owner": 3}

log = get_logger("authz")
_bearer = HTTPBearer(auto_error=False, description="JWT access token from /api/v1/auth/login")
_UUID_RE = re.compile(r"^[0-9a-fA-F-]{1,64}$")


def get_current_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    db: Session = Depends(get_db),
) -> User:
    """401 UNAUTHENTICATED when the token is missing, invalid, expired, or the
    account no longer exists / is disabled."""
    if credentials is None or (credentials.scheme or "").lower() != "bearer" or not credentials.credentials:
        raise UnauthenticatedError()
    claims = decode_access_token(credentials.credentials)
    user = db.get(User, claims["sub"])
    if user is None or user.status != "active":
        raise UnauthenticatedError("Your session is no longer valid. Sign in again.")
    request.state.user_id = user.id
    return user


def role_at_least(role: str, minimum: Role) -> bool:
    return ROLE_ORDER.get(role, -1) >= ROLE_ORDER[minimum]


def _plausible_id(value: str) -> bool:
    return isinstance(value, str) and bool(_UUID_RE.match(value))


def _deny_role(db: Session, user: User, workspace_id: str, minimum: Role, actual: str, what: str) -> ForbiddenError:
    # Imported lazily: services.audit imports models only, but keeping deps light
    # avoids import cycles for teammates' service packages.
    from app.services.audit import record_event

    try:
        record_event(
            db,
            workspace_id=workspace_id,
            actor_id=user.id,
            event_type="access.denied",
            outcome="denied",
            target_type="workspace",
            target_id=workspace_id,
            summary=f"{what} requires the {minimum} role; caller is {actual}",
            metadata={"required": minimum, "actual": actual},
        )
    except Exception:  # noqa: BLE001 - never mask the authorization error
        db.rollback()
        log.exception("failed to record access.denied")
    return ForbiddenError(
        f"This action requires the {minimum} role or higher. Your role is {actual}.",
        details={"required": minimum, "actual": actual},
    )


def require_workspace_role(db: Session, user: User, workspace_id: str, minimum: Role = "viewer") -> WorkspaceMember:
    """404 NOT_FOUND if the workspace does not exist or the user is not a member;
    403 INSUFFICIENT_ROLE (details required/actual) if the role is too low."""
    member = None
    if _plausible_id(workspace_id):
        member = db.execute(
            select(WorkspaceMember)
            .join(Workspace, Workspace.id == WorkspaceMember.workspace_id)
            .where(WorkspaceMember.workspace_id == workspace_id, WorkspaceMember.user_id == user.id)
        ).scalar_one_or_none()
    if member is None:
        raise NotFoundError("workspace", workspace_id)
    if not role_at_least(member.role, minimum):
        raise _deny_role(db, user, workspace_id, minimum, member.role, "Workspace action")
    return member


@dataclass(frozen=True)
class ConnectionContext:
    connection: DbConnection
    workspace_id: str
    member: WorkspaceMember
    role: Role  # the caller's role in the connection's workspace
    user: User


def get_connection_for_user(db: Session, user: User, connection_id: str, minimum: Role = "viewer") -> ConnectionContext:
    """Loads the connection, checks membership of its workspace and the minimum role.
    404 NOT_FOUND for unknown connection or non-member; 403 INSUFFICIENT_ROLE otherwise."""
    row = None
    if _plausible_id(connection_id):
        row = db.execute(
            select(DbConnection, WorkspaceMember)
            .join(WorkspaceMember, WorkspaceMember.workspace_id == DbConnection.workspace_id)
            .where(DbConnection.id == connection_id, WorkspaceMember.user_id == user.id)
        ).first()
    if row is None:
        raise NotFoundError("connection", connection_id)
    connection, member = row
    if not role_at_least(member.role, minimum):
        raise _deny_role(db, user, connection.workspace_id, minimum, member.role, "Connection action")
    return ConnectionContext(
        connection=connection,
        workspace_id=connection.workspace_id,
        member=member,
        role=member.role,  # type: ignore[arg-type]
        user=user,
    )


def user_ref(user: User | None) -> dict | None:
    """``{"id", "email", "display_name"}`` for responses."""
    if user is None:
        return None
    return {"id": user.id, "email": user.email, "display_name": user.display_name}


@dataclass
class PageParams:
    page: int
    page_size: int
    offset: int


def page_params(page: int = Query(1, ge=1), page_size: int = Query(25, ge=1, le=100)) -> PageParams:
    return PageParams(page=page, page_size=page_size, offset=(page - 1) * page_size)


__all__ = [
    "Role",
    "ROLE_ORDER",
    "get_db",
    "get_current_user",
    "role_at_least",
    "require_workspace_role",
    "ConnectionContext",
    "get_connection_for_user",
    "user_ref",
    "PageParams",
    "page_params",
]

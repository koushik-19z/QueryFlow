from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.v1._common import default_workspace_id, user_out, workspaces_for_user
from app.api.v1.deps import get_current_user, get_db
from app.core.errors import AppError, ConflictError
from app.core.ratelimit import check_rate_limit
from app.core.security import create_access_token, hash_password, verify_password
from app.models import User, Workspace, WorkspaceMember
from app.schemas.auth import AuthResponse, LoginRequest, MeResponse, RegisterRequest
from app.services.audit import record_event
from app.services.connections import create_default_connection

router = APIRouter(prefix="/auth", tags=["auth"])

# A valid bcrypt hash of a random value: verifying against it keeps the timing of
# "unknown email" close to "wrong password".
_DUMMY_HASH = hash_password("queryflow-timing-equalizer")
_LOGIN_ATTEMPTS_PER_MIN = 20


def _auth_response(db: Session, user: User) -> dict:
    token, expires_in = create_access_token(user)
    workspaces = workspaces_for_user(db, user)
    return {
        "access_token": token,
        "token_type": "bearer",
        "expires_in": expires_in,
        "user": user_out(user),
        "workspaces": workspaces,
        "default_workspace_id": default_workspace_id(workspaces),
    }


@router.post("/register", response_model=AuthResponse, status_code=201)
def register(body: RegisterRequest, db: Session = Depends(get_db)) -> dict:
    email = body.email
    if db.execute(select(User.id).where(User.email == email)).first() is not None:
        raise ConflictError("An account with this email already exists.", code="EMAIL_TAKEN")

    display_name = body.display_name or email.split("@", 1)[0][:120]
    workspace_name = (body.workspace_name or f"{display_name}'s Workspace")[:80]
    try:
        user = User(email=email, display_name=display_name, password_hash=hash_password(body.password))
        db.add(user)
        db.flush()
        workspace = Workspace(name=workspace_name, owner_user_id=user.id)
        db.add(workspace)
        db.flush()
        db.add(WorkspaceMember(workspace_id=workspace.id, user_id=user.id, role="owner"))
        connection = create_default_connection(db, workspace.id, user.id)
        record_event(
            db, workspace_id=workspace.id, actor_id=user.id, event_type="auth.registered",
            target_type="user", target_id=user.id, summary="Account registered",
            metadata={"email": email}, commit=False,
        )
        record_event(
            db, workspace_id=workspace.id, actor_id=user.id, event_type="workspace.created",
            target_type="workspace", target_id=workspace.id, summary=f"Workspace \"{workspace.name}\" created",
            metadata={"name": workspace.name, "default_connection_id": connection.id}, commit=False,
        )
        db.commit()
    except IntegrityError:
        db.rollback()
        raise ConflictError("An account with this email already exists.", code="EMAIL_TAKEN") from None
    return _auth_response(db, user)


@router.post("/login", response_model=AuthResponse)
def login(body: LoginRequest, db: Session = Depends(get_db)) -> dict:
    # Throttle password guessing per email (in-process sliding window).
    check_rate_limit(f"login:{body.email}", "auth.login", limit_per_min=_LOGIN_ATTEMPTS_PER_MIN)
    user = db.execute(select(User).where(User.email == body.email)).scalar_one_or_none()
    password_ok = verify_password(body.password, user.password_hash if user else _DUMMY_HASH)
    if user is None or not password_ok or user.status != "active":
        record_event(
            db, workspace_id=None, actor_id=user.id if user else None, event_type="auth.login_failed",
            outcome="denied", target_type="user", target_id=user.id if user else None,
            summary="Sign-in failed", metadata={"email": body.email[:320], "known_account": user is not None},
        )
        raise AppError("INVALID_CREDENTIALS", "Incorrect email or password.", status_code=401)
    record_event(
        db, workspace_id=None, actor_id=user.id, event_type="auth.login",
        target_type="user", target_id=user.id, summary="Signed in",
    )
    return _auth_response(db, user)


@router.get("/me", response_model=MeResponse)
def me(db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    workspaces = workspaces_for_user(db, user)
    return {"user": user_out(user), "workspaces": workspaces, "default_workspace_id": default_workspace_id(workspaces)}

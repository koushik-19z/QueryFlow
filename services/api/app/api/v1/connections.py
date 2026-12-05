"""Connection profiles. No route here accepts or returns a host, port, username,
password or URL: a connection only names a preconfigured server-side target."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.v1.deps import get_connection_for_user, get_current_user, get_db, require_workspace_role
from app.core.errors import AppError, ConflictError
from app.core.logging import get_logger
from app.core.ratelimit import check_rate_limit
from app.models import User
from app.schemas.common import ItemList
from app.schemas.connection import (
    ConnectionCreate,
    ConnectionHealth,
    ConnectionOut,
    ConnectionTestRequest,
    ConnectionTestResult,
    ConnectionUpdate,
    TargetInfoOut,
)
from app.services import connections as svc
from app.services.audit import record_event

router = APIRouter(prefix="/connections", tags=["connections"])
log = get_logger("connections")

_TESTS_PER_MIN = 30


@router.get("/targets", response_model=ItemList[TargetInfoOut])
def list_targets(user: User = Depends(get_current_user)) -> dict:
    return {"items": [svc.target_info_dict(info) for info in svc.list_targets()]}


@router.get("", response_model=ItemList[ConnectionOut])
def list_connections(
    workspace_id: str = Query(..., min_length=1, max_length=64),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    require_workspace_role(db, user, workspace_id)
    return {"items": [svc.connection_to_dict(db, c) for c in svc.list_connections(db, workspace_id)]}


@router.post("/test", response_model=ConnectionTestResult)
def test_connection(
    body: ConnectionTestRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)
) -> dict:
    require_workspace_role(db, user, body.workspace_id)
    check_rate_limit(user.id, "connections.test", limit_per_min=_TESTS_PER_MIN)
    try:
        result = svc.run_target_test(body.target_key)
    except AppError as exc:
        record_event(
            db, workspace_id=body.workspace_id, actor_id=user.id, event_type="connection.tested",
            outcome="denied", target_type="connection", summary="Connection test refused: target is not preconfigured",
            metadata={"error_code": exc.code},
        )
        raise
    record_event(
        db, workspace_id=body.workspace_id, actor_id=user.id, event_type="connection.tested",
        outcome="success" if result["ok"] else "error", target_type="connection",
        summary=f"Connection test for target {result['target_key']}: {'healthy' if result['ok'] else 'failed'}",
        metadata={
            "target_key": result["target_key"],
            "ok": result["ok"],
            "roles": {role: check["ok"] for role, check in result["roles"].items()},
            "latency_ms": result["latency_ms"],
        },
    )
    return result


@router.post("", response_model=ConnectionOut, status_code=201)
def create_connection(
    body: ConnectionCreate, db: Session = Depends(get_db), user: User = Depends(get_current_user)
) -> dict:
    require_workspace_role(db, user, body.workspace_id, "admin")
    svc.get_target(body.target_key)  # 403 ARBITRARY_HOST_NOT_ALLOWED before anything is written
    try:
        connection = svc.create_connection(
            db, workspace_id=body.workspace_id, target_key=body.target_key,
            display_name=body.display_name, created_by=user.id,
        )
        record_event(
            db, workspace_id=body.workspace_id, actor_id=user.id, event_type="connection.created",
            target_type="connection", target_id=connection.id,
            summary=f"Connection \"{connection.display_name}\" created",
            metadata={"target_key": connection.target_key, "display_name": connection.display_name},
        )
    except IntegrityError:
        db.rollback()
        raise ConflictError(
            "A connection with this name already exists in the workspace.",
            details={"field": "display_name"},
        ) from None

    # Capture schema snapshot version 1 and the first health status. A target that
    # is down does not undo the profile; the status shows it as unreachable.
    svc.check_health(db, connection)
    try:
        from app.services.schema import get_snapshot

        get_snapshot(db, connection)
    except AppError as exc:
        db.rollback()
        log.warning("initial schema capture failed for connection %s: %s", connection.id, exc.code)
    return svc.connection_to_dict(db, connection)


@router.patch("/{connection_id}", response_model=ConnectionOut)
def update_connection(
    connection_id: str, body: ConnectionUpdate,
    db: Session = Depends(get_db), user: User = Depends(get_current_user),
) -> dict:
    ctx = get_connection_for_user(db, user, connection_id, "admin")
    connection = ctx.connection
    previous = connection.display_name
    if previous != body.display_name:
        connection.display_name = body.display_name
        db.add(connection)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            raise ConflictError(
                "A connection with this name already exists in the workspace.",
                details={"field": "display_name"},
            ) from None
        record_event(
            db, workspace_id=ctx.workspace_id, actor_id=user.id, event_type="connection.updated",
            target_type="connection", target_id=connection.id,
            summary=f"Connection renamed from \"{previous}\" to \"{body.display_name}\"",
            metadata={"from": previous, "to": body.display_name},
        )
    return svc.connection_to_dict(db, connection)


@router.delete("/{connection_id}", status_code=204)
def delete_connection(
    connection_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)
) -> Response:
    ctx = get_connection_for_user(db, user, connection_id, "admin")
    connection = ctx.connection
    name, target_key = connection.display_name, connection.target_key
    # Runs, drafts, approvals and proposals keep their rows (connection_id -> NULL);
    # schema snapshots of this connection are removed (ON DELETE CASCADE).
    db.delete(connection)
    record_event(
        db, workspace_id=ctx.workspace_id, actor_id=user.id, event_type="connection.deleted",
        target_type="connection", target_id=connection_id, summary=f"Connection \"{name}\" deleted",
        metadata={"display_name": name, "target_key": target_key},
    )
    return Response(status_code=204)


@router.get("/{connection_id}/health", response_model=ConnectionHealth)
def connection_health(
    connection_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)
) -> dict:
    ctx = get_connection_for_user(db, user, connection_id)
    return svc.check_health(db, ctx.connection)

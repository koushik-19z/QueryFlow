"""CSV / Excel import routes (docs/API.md 3.12). Tables are created only in the
``sandbox`` schema and only after an admin confirms the previewed shape."""

from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, UploadFile
from sqlalchemy.orm import Session

from app.api.v1.deps import get_connection_for_user, get_current_user, get_db, require_workspace_role
from app.core.config import get_settings
from app.core.errors import AppError, NotFoundError
from app.models import User
from app.schemas.imports import ImportCommitRequest
from app.services import imports as svc

router = APIRouter(prefix="/imports", tags=["imports"])


@router.post("/csv/preview")
def preview(
    file: UploadFile = File(...),
    workspace_id: str = Form(..., min_length=1, max_length=64),
    connection_id: str = Form(..., min_length=1, max_length=64),
    has_header: bool = Form(True),
    delimiter: str | None = Form(None, max_length=10),
    sheet: str | None = Form(None, max_length=200),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    require_workspace_role(db, user, workspace_id, "editor")
    ctx = get_connection_for_user(db, user, connection_id, "editor")
    if ctx.workspace_id != workspace_id:
        raise NotFoundError("connection", connection_id)
    limit = get_settings().import_max_mb * 1024 * 1024
    data = file.file.read(limit + 1)
    if len(data) > limit:
        raise AppError("PAYLOAD_TOO_LARGE", f"The file is larger than {get_settings().import_max_mb} MB.",
                       status_code=413, details={"limit": limit})
    return svc.preview_import(
        db, ctx, file_name=file.filename or "upload.csv", data=data, has_header=has_header,
        delimiter=delimiter or None, sheet=sheet or None,
    )


@router.post("/csv/commit", status_code=201)
def commit(body: ImportCommitRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    ctx = get_connection_for_user(db, user, body.connection_id, "admin")
    return svc.commit_import(db, ctx, body)

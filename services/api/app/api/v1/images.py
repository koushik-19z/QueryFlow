"""Image upload / analysis and private asset download (docs/API.md 3.14)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, UploadFile
from fastapi.responses import Response
from sqlalchemy.orm import Session

from app.api.v1.deps import get_connection_for_user, get_current_user, get_db, require_workspace_role
from app.core.config import get_settings
from app.core.errors import AppError, NotFoundError
from app.core.ratelimit import check_rate_limit
from app.models import User
from app.schemas.images import SOURCE_TYPE_HINTS
from app.services import images as svc

router = APIRouter(tags=["images"])


@router.post("/images/analyze", status_code=201)
def analyze(
    file: UploadFile = File(...),
    workspace_id: str = Form(..., min_length=1, max_length=64),
    connection_id: str = Form(..., min_length=1, max_length=64),
    source_type_hint: str = Form("auto", max_length=32),
    notes: str | None = Form(None, max_length=500),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    require_workspace_role(db, user, workspace_id, "editor")
    ctx = get_connection_for_user(db, user, connection_id, "editor")
    if ctx.workspace_id != workspace_id:
        raise NotFoundError("connection", connection_id)
    hint = (source_type_hint or "auto").strip().lower()
    if hint not in SOURCE_TYPE_HINTS:
        raise AppError(
            "VALIDATION_ERROR", "source_type_hint must be one of: " + ", ".join(SOURCE_TYPE_HINTS) + ".",
            status_code=422,
            details={"fields": [{"loc": ["body", "source_type_hint"], "message": "unknown source type hint"}]},
        )
    check_rate_limit(user.id, "ai")
    limit = get_settings().upload_max_mb * 1024 * 1024
    data = file.file.read(limit + 1)      # never buffers more than the limit + 1 byte
    return svc.analyze_image(db, ctx, file_name=file.filename, data=data, source_type_hint=hint,
                             notes=(notes or "").strip() or None)


@router.get("/assets/{asset_id}/content")
def asset_content(asset_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> Response:
    asset = svc.read_asset_content(db, asset_id)
    try:
        require_workspace_role(db, user, asset.workspace_id, "viewer")
    except NotFoundError:
        raise NotFoundError("asset", asset_id) from None
    path = svc.path_for(asset.object_key)
    if not path.is_file():
        raise NotFoundError("asset", asset_id)
    return Response(
        content=path.read_bytes(), media_type="image/png",
        headers={"Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff",
                 "Content-Disposition": "inline", "Content-Security-Policy": "default-src 'none'; sandbox"},
    )

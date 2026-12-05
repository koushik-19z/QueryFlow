"""Image upload validation, private storage and vision extraction
(plan 5.3 / 5.4 / 7.4, docs/API.md 3.14).

Upload checks, in order: size -> magic bytes (never the client's Content-Type or
file extension) -> header dimensions (rejects decompression bombs before any
pixel is decoded) -> Pillow ``verify()`` -> full decode -> re-encode to a clean
PNG (drops EXIF, ICC, text chunks, trailing data, animation frames).

Only the re-encoded bytes are stored, under ``UPLOAD_DIR/images/<workspace>/``
with a random object key. They are never served from a public path: the
authenticated ``GET /assets/{id}/content`` route streams them to workspace
members only. This package never opens a target database connection."""

from __future__ import annotations

import hashlib
import io
import re
import secrets
import warnings as py_warnings
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path

from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.v1.deps import ConnectionContext
from app.core.config import UPLOAD_ALLOWED_TYPES, get_settings
from app.core.errors import AppError, NotFoundError
from app.core.logging import get_logger
from app.core.time import iso, utcnow
from app.models import ImageProposal, UploadedAsset
from app.services.ai import get_provider, log_model_call, model_info, prompts, vision_model_id
from app.services.ai.base import friendly_failure
from app.services.audit import record_event
from app.services.images.proposal import confidence_summary, contains_instruction_text, normalize_body

log = get_logger("images")

# sniffed MIME -> Pillow format name. Exactly the types listed in /settings
# (limits.upload_allowed_types) and docs/API.md 3.14. Only the first frame of a GIF is kept.
ALLOWED_FORMATS: dict[str, str] = {"image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WEBP", "image/gif": "GIF"}
assert tuple(ALLOWED_FORMATS) == UPLOAD_ALLOWED_TYPES
MIN_SIDE = 32
MAX_SIDE = 8000
MODEL_MAX_SIDE = 2048           # the copy sent to the vision model is downscaled to this
_NAME_RE = re.compile(r"[^A-Za-z0-9._ -]+")
_ID_RE = re.compile(r"^[0-9a-fA-F-]{1,64}$")
_KEY_RE = re.compile(r"^images/[0-9a-fA-F-]{1,64}/[0-9a-f]{32}\.png$")


@dataclass(frozen=True)
class ValidatedImage:
    data: bytes                 # clean PNG bytes (what is stored)
    width: int
    height: int
    sniffed_type: str           # MIME type of the ORIGINAL upload, from its magic bytes
    checksum: str               # sha256 of ``data``


def invalid_file(message: str, reason: str) -> AppError:
    settings = get_settings()
    return AppError("INVALID_FILE", message, status_code=400, details={
        "reason": reason, "max_mb": settings.upload_max_mb, "allowed_types": list(ALLOWED_FORMATS),
    })


def sniff_image_type(data: bytes) -> str | None:
    """MIME type from magic bytes only."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def validate_image(data: bytes) -> ValidatedImage:
    """Raises AppError INVALID_FILE (400) or PAYLOAD_TOO_LARGE (413)."""
    settings = get_settings()
    limit = settings.upload_max_mb * 1024 * 1024
    if not data:
        raise invalid_file("The uploaded file is empty.", "empty")
    if len(data) > limit:
        raise AppError("PAYLOAD_TOO_LARGE", f"The image is larger than {settings.upload_max_mb} MB.",
                       status_code=413, details={"limit": limit})
    sniffed = sniff_image_type(data)
    if sniffed is None:
        raise invalid_file("This file is not a PNG, JPEG, WebP or GIF image (its content does not match a "
                           "supported image format).", "unsupported_type")
    pil_format = ALLOWED_FORMATS[sniffed]
    max_pixels = int(settings.upload_max_pixels)

    def check_size(width: int, height: int) -> None:
        if width < MIN_SIDE or height < MIN_SIDE:
            raise invalid_file(f"The image is too small ({width} x {height}); each side must be at least "
                               f"{MIN_SIDE} pixels.", "too_small")
        if width > MAX_SIDE or height > MAX_SIDE or width * height > max_pixels:
            raise invalid_file(
                f"The image is too large ({width} x {height} pixels). The limit is {MAX_SIDE} pixels per side and "
                f"{max_pixels:,} pixels in total.", "too_many_pixels")

    try:
        with py_warnings.catch_warnings():
            # Pillow's own bomb guard becomes an error instead of a warning.
            py_warnings.simplefilter("error", Image.DecompressionBombWarning)
            # 1. header only: dimensions are checked before any pixel data is decoded
            with Image.open(io.BytesIO(data), formats=[pil_format]) as probe:
                check_size(*probe.size)
                probe.verify()                      # structural integrity (CRC, truncated streams)
            # 2. verify() invalidates the object; reopen and decode fully
            with Image.open(io.BytesIO(data), formats=[pil_format]) as image:
                check_size(*image.size)
                if getattr(image, "is_animated", False):
                    image.seek(0)
                image.load()
                image = ImageOps.exif_transpose(image) or image
                has_alpha = image.mode in ("RGBA", "LA", "PA") or (image.mode == "P" and "transparency" in image.info)
                converted = image.convert("RGBA" if has_alpha else "RGB")
                check_size(*converted.size)
                # 3. rebuild from raw pixels: no metadata, profiles or ancillary chunks survive
                clean = Image.frombytes(converted.mode, converted.size, converted.tobytes())
    except AppError:
        raise
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise invalid_file("The image has too many pixels to be processed safely.", "too_many_pixels") from None
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError, EOFError, MemoryError, OverflowError,
            IndexError, KeyError, TypeError, AttributeError, ZeroDivisionError):
        raise invalid_file("The image could not be decoded. It may be corrupted or not really an image.",
                           "undecodable") from None

    buffer = io.BytesIO()
    clean.save(buffer, format="PNG", optimize=False)
    png = buffer.getvalue()
    return ValidatedImage(data=png, width=clean.width, height=clean.height, sniffed_type=sniffed,
                          checksum="sha256:" + hashlib.sha256(png).hexdigest())


def model_copy(png: bytes) -> tuple[str, bytes]:
    """(mime, bytes) of the copy sent to the vision model: downscaled when large."""
    with Image.open(io.BytesIO(png), formats=["PNG"]) as image:
        image.load()
        if max(image.size) <= MODEL_MAX_SIDE:
            return "image/png", png
        image.thumbnail((MODEL_MAX_SIDE, MODEL_MAX_SIDE), Image.Resampling.LANCZOS)
        buffer = io.BytesIO()
        image.save(buffer, format="PNG", optimize=False)
        return "image/png", buffer.getvalue()


# --------------------------------------------------------------------------- #
# Private storage
# --------------------------------------------------------------------------- #

def safe_file_name(name: str | None) -> str:
    base = (name or "").replace("\\", "/").rsplit("/", 1)[-1]
    base = _NAME_RE.sub("_", base).strip(" .")[:200]
    return base or "upload"


def _root() -> Path:
    return get_settings().upload_dir_path.resolve()


def path_for(object_key: str) -> Path:
    """Absolute path for a stored object; refuses anything outside the upload root."""
    if not _KEY_RE.match(object_key or ""):
        raise NotFoundError("asset")
    root = _root()
    path = (root / object_key).resolve()
    if not path.is_relative_to(root):
        raise NotFoundError("asset")
    return path


def store_image(workspace_id: str, png: bytes) -> str:
    if not _ID_RE.match(workspace_id or ""):
        raise NotFoundError("workspace", workspace_id)
    object_key = f"images/{workspace_id}/{secrets.token_hex(16)}.png"
    path = path_for(object_key)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png)
    return object_key


def delete_object(object_key: str) -> None:
    try:
        path_for(object_key).unlink(missing_ok=True)
    except (AppError, OSError):
        log.warning("could not delete a stored upload")


def purge_expired(db: Session, workspace_id: str) -> int:
    """Deletes the stored bytes of image assets past ``retention_until``. The rows
    stay (proposals keep their history); their content then answers 404."""
    rows = db.execute(
        select(UploadedAsset).where(UploadedAsset.workspace_id == workspace_id, UploadedAsset.kind == "image",
                                    UploadedAsset.retention_until < utcnow())
    ).scalars().all()
    removed = 0
    for asset in rows:
        if asset.content is not None:
            asset.content = None
        try:
            path = path_for(asset.object_key)
        except AppError:
            continue
        if path.exists():
            delete_object(asset.object_key)
            removed += 1
    return removed


def read_stored_image(asset: UploadedAsset) -> bytes | None:
    """The stored PNG: from disk, else from the database copy (another server instance
    may have handled the upload). None when neither exists."""
    try:
        path = path_for(asset.object_key)
        if path.is_file():
            return path.read_bytes()
    except (AppError, OSError):
        pass
    return asset.content


def asset_to_dict(asset: UploadedAsset) -> dict:
    return {
        "id": asset.id, "workspace_id": asset.workspace_id, "kind": asset.kind, "file_name": asset.file_name,
        "file_type": asset.file_type, "size_bytes": int(asset.size_bytes), "width": asset.width,
        "height": asset.height, "checksum": asset.checksum, "scan_status": "not_scanned",
        "retention_until": iso(asset.retention_until), "created_by": asset.uploaded_by,
        "created_at": iso(asset.created_at), "content_url": f"/api/v1/assets/{asset.id}/content",
    }


def read_asset_content(db: Session, asset_id: str) -> UploadedAsset:
    """Loads an image asset row that is still within retention (404 otherwise)."""
    asset = db.get(UploadedAsset, asset_id) if _ID_RE.match(asset_id or "") else None
    if asset is None or asset.kind != "image" or asset.retention_until < utcnow():
        raise NotFoundError("asset", asset_id)
    return asset


# --------------------------------------------------------------------------- #
# Analysis
# --------------------------------------------------------------------------- #

def _reject(db: Session, ctx: ConnectionContext, file_name: str, size: int, error: AppError) -> None:
    try:
        record_event(
            db, workspace_id=ctx.workspace_id, actor_id=ctx.user.id, event_type="image.rejected", outcome="denied",
            target_type="asset", summary=f"Upload rejected: {error.details.get('reason') or error.code}",
            metadata={"file_name": file_name, "size_bytes": size, "error_code": error.code,
                      "reason": error.details.get("reason")},
        )
    except Exception:  # noqa: BLE001 - never mask the validation error
        db.rollback()


def analyze_image(db: Session, ctx: ConnectionContext, *, file_name: str | None, data: bytes,
                  source_type_hint: str = "auto", notes: str | None = None) -> dict:
    """Validate -> store privately -> vision extraction -> normalised proposal (review_state ``draft``)."""
    from app.services.images.lifecycle import proposal_to_dict

    settings = get_settings()
    name = safe_file_name(file_name)
    try:
        image = validate_image(data)
    except AppError as exc:
        _reject(db, ctx, name, len(data), exc)
        raise

    purge_expired(db, ctx.workspace_id)
    object_key = store_image(ctx.workspace_id, image.data)
    now = utcnow()
    asset = UploadedAsset(
        workspace_id=ctx.workspace_id, uploaded_by=ctx.user.id, kind="image", object_key=object_key, file_name=name,
        file_type="image/png", size_bytes=len(image.data), width=image.width, height=image.height,
        checksum=image.checksum, retention_until=now + timedelta(days=max(1, settings.retain_uploads_days)),
        created_at=now, content=image.data if settings.store_uploads_in_db else None,
    )
    db.add(asset)
    db.flush()

    provider = get_provider()
    try:
        result = provider.generate_json(
            system=prompts.IMAGE_SCHEMA_SYSTEM,
            user=prompts.build_image_schema_user(source_type_hint=source_type_hint, notes=notes),
            response_schema=prompts.IMAGE_SCHEMA_SCHEMA, model=vision_model_id(provider),
            images=[model_copy(image.data)], temperature=0.1,
        )
    except AppError as exc:
        db.rollback()
        delete_object(object_key)
        try:
            record_event(
                db, workspace_id=ctx.workspace_id, actor_id=ctx.user.id, event_type="image.analysis_failed",
                outcome="error", target_type="asset", summary=f"Image analysis failed: {friendly_failure(exc.code)}",
                metadata={"file_name": name, "error_code": exc.code, "provider": exc.details.get("provider"),
                          "attempts": exc.details.get("attempts"), "reason": exc.details.get("reason"),
                          "checksum": image.checksum},
            )
        except Exception:  # noqa: BLE001 - never mask the model error
            db.rollback()
        raise

    raw = result.data if isinstance(result.data, dict) else {}
    if notes and contains_instruction_text(notes):
        raw = {**raw, "instruction_text_detected": True}
    body = normalize_body(raw, strict=False, hint=source_type_hint)
    summary = confidence_summary(body)
    info = model_info([result], "image_schema")
    proposal = ImageProposal(
        asset_id=asset.id, workspace_id=ctx.workspace_id, connection_id=ctx.connection.id, created_by=ctx.user.id,
        source_type=body["source_type"], proposal_json=body, original_proposal_json=body,
        confidence_summary=summary, review_state="draft", model_json=info, created_at=now, updated_at=now,
    )
    db.add(proposal)
    db.flush()
    record_event(
        db, workspace_id=ctx.workspace_id, actor_id=ctx.user.id, event_type="image.analyzed", target_type="proposal",
        target_id=proposal.id,
        summary=f"Image analysed as {body['source_type']}: {len(body['entities'])} entities, "
                f"{len(body['relationships'])} relationships",
        metadata={
            "asset_id": asset.id, "file_name": name, "original_type": image.sniffed_type, "width": image.width,
            "height": image.height, "size_bytes": len(image.data), "checksum": image.checksum,
            "source_type": body["source_type"], "source_type_hint": source_type_hint,
            "entity_count": len(body["entities"]), "relationship_count": len(body["relationships"]),
            "confidence_overall": summary["overall"], "low_confidence_count": summary["low_confidence_count"],
            "warning_count": len(body["warnings"]),
            "provider": info["provider"], "model": info["model"], "prompt_version": info["prompt_version"],
            "latency_ms": info["latency_ms"], "input_tokens": info["input_tokens"],
            "output_tokens": info["output_tokens"], "attempts": info["attempts"],
        },
        commit=False,
    )
    db.commit()
    log_model_call("image_schema", info, f"{body['source_type']}/{len(body['entities'])} entities")
    return {"asset": asset_to_dict(asset), "proposal": proposal_to_dict(db, proposal, asset=asset)}


__all__ = [
    "ValidatedImage", "validate_image", "sniff_image_type", "analyze_image", "asset_to_dict", "read_asset_content",
    "path_for", "store_image", "read_stored_image", "delete_object", "purge_expired", "safe_file_name",
    "ALLOWED_FORMATS",
]

from __future__ import annotations

import importlib

from fastapi import APIRouter, Depends

from app.api.v1.deps import get_current_user
from app.core.config import APP_VERSION, UPLOAD_ALLOWED_TYPES, get_settings
from app.core.identifiers import ALLOWED_SCHEMAS, SANDBOX_SCHEMA
from app.models import User

router = APIRouter(prefix="/settings", tags=["settings"])

_DEFAULT_PROMPT_VERSION = "sql-draft/v1"


def _prompt_version() -> str:
    # The AI package is owned by another team; read it lazily and fall back.
    try:
        module = importlib.import_module("app.services.ai")
        return str(getattr(module, "PROMPT_VERSIONS", {}).get("sql_draft", _DEFAULT_PROMPT_VERSION))
    except Exception:  # noqa: BLE001 - settings must work without the AI package
        return _DEFAULT_PROMPT_VERSION


@router.get("", summary="Non-secret runtime settings (never returns secrets, URLs or key fragments)")
def get_app_settings(user: User = Depends(get_current_user)) -> dict:
    s = get_settings()
    return {
        "app_env": s.app_env,
        "version": APP_VERSION,
        "limits": {
            "sql_statement_timeout_ms": s.sql_statement_timeout_ms,
            "sql_lock_timeout_ms": s.sql_lock_timeout_ms,
            "sql_max_rows": s.sql_max_rows,
            "sql_max_result_bytes": s.sql_max_result_bytes,
            "sql_max_query_chars": s.sql_max_query_chars,
            "upload_max_mb": s.upload_max_mb,
            "upload_max_pixels": s.upload_max_pixels,
            "upload_allowed_types": list(UPLOAD_ALLOWED_TYPES),
            "table_page_size_max": s.table_page_size_max,
            "export_max_rows": s.export_max_rows,
            "import_max_rows": s.import_max_rows,
            "import_max_mb": s.import_max_mb,
            "ai_rate_limit_per_min": s.ai_rate_limit_per_min,
        },
        "model": {
            "provider": s.model_provider,
            "text_model": s.gemini_model,
            "vision_model": s.gemini_vision_model,
            # Answers when the configured model's daily quota is exhausted; each draft reports the
            # model that actually produced it.
            "fallback_model": (s.gemini_fallback_model or None) if s.model_provider == "gemini" else None,
            "configured": bool(s.model_api_key),
            "prompt_version": _prompt_version(),
        },
        "retention": {
            "store_sql_text": bool(s.retain_sql_text),
            "store_prompts": bool(s.retain_prompts),
            "store_result_rows": False,
            "upload_retention_days": s.retain_uploads_days,
        },
        "security": {
            "read_only_default": True,
            "mutation_approval_required": True,
            "ddl_target_schema": SANDBOX_SCHEMA,
            "allowed_schemas": list(ALLOWED_SCHEMAS),
            "arbitrary_hosts_allowed": False,
            "supported_dialects": ["postgres"],
        },
    }

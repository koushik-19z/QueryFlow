from __future__ import annotations

import time

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app.core.config import APP_VERSION, SERVICE_NAME, get_settings
from app.core.logging import get_logger
from app.core.time import iso, utcnow

router = APIRouter(prefix="/health", tags=["health"])
log = get_logger("health")

_DEFAULT_TARGET = "university"


@router.get("", summary="Liveness (never touches a database)")
def health() -> dict:
    settings = get_settings()
    return {
        "status": "ok",
        "service": SERVICE_NAME,
        "version": APP_VERSION,
        "env": settings.app_env,
        "time": iso(utcnow()),
    }


def _check_platform() -> dict:
    from app.db.session import get_engine

    started = time.perf_counter()
    try:
        with get_engine().connect() as conn:
            conn.execute(text("SELECT 1")).scalar_one()
        return {"ok": True, "latency_ms": int((time.perf_counter() - started) * 1000)}
    except Exception as exc:  # noqa: BLE001 - readiness reports, never raises
        log.warning("platform readiness check failed: %s", type(exc).__name__)
        return {"ok": False, "latency_ms": None}


def _check_target() -> dict:
    from app.services.connections import probe_role

    try:
        probe = probe_role(_DEFAULT_TARGET, "reader")
    except Exception as exc:  # noqa: BLE001
        log.warning("target readiness check failed: %s", type(exc).__name__)
        probe = {"ok": False, "latency_ms": None, "read_only": False}
    return {
        "ok": bool(probe["ok"] and probe.get("read_only")),
        "latency_ms": probe["latency_ms"],
        "target_key": _DEFAULT_TARGET,
    }


def _check_migrations() -> dict:
    from app.db.bootstrap import current_revision, head_revision

    try:
        revision = current_revision()
        return {"ok": revision is not None and revision == head_revision(), "revision": revision}
    except Exception as exc:  # noqa: BLE001
        log.warning("migration readiness check failed: %s", type(exc).__name__)
        return {"ok": False, "revision": None}


@router.get("/ready", summary="Readiness: platform DB, target reader, migrations, model configuration")
def ready() -> JSONResponse:
    settings = get_settings()
    checks = {
        "platform_db": _check_platform(),
        "target_db": _check_target(),
        "migrations": _check_migrations(),
        "model": {"configured": bool(settings.model_api_key), "provider": settings.model_provider},
    }
    is_ready = checks["platform_db"]["ok"] and checks["target_db"]["ok"] and checks["migrations"]["ok"]
    return JSONResponse(
        status_code=200 if is_ready else 503,
        content={"status": "ready" if is_ready else "degraded", "checks": checks},
    )

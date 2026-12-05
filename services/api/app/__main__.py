"""Cross-platform entry point.  Run from services/api:

    python -m app [--host 127.0.0.1] [--port 8000] [--reload]

Equivalent to `uvicorn app.main:app --host ... --port ...` with the app's own
JSON logging. Host/port default to APP_HOST / APP_PORT. When neither
PLATFORM_DATABASE_URL nor QF_EMBEDDED_PG is configured, the embedded local
PostgreSQL is used (QF_EMBEDDED_PG=1). The API serves the built web app
(apps/web/dist) at / when it exists."""

from __future__ import annotations

import argparse
import os
from pathlib import Path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app", description="Run the QueryFlow API")
    parser.add_argument("--host", default=None)
    parser.add_argument("--port", type=int, default=None)
    parser.add_argument("--reload", action="store_true", help="auto-reload on code changes (development)")
    args = parser.parse_args(argv)

    from app.core.config import get_settings

    settings = get_settings()
    if not settings.platform_database_url and not settings.qf_embedded_pg:
        os.environ["QF_EMBEDDED_PG"] = "1"
        get_settings.cache_clear()
        settings = get_settings()

    host = args.host or settings.app_host
    port = args.port or settings.app_port
    mode = "embedded PostgreSQL" if settings.qf_embedded_pg else "configured database URLs"
    print(f"QueryFlow API -> http://{host}:{port}  ({mode})", flush=True)

    import uvicorn

    app_dir = Path(__file__).resolve().parent
    uvicorn.run(
        "app.main:app",
        host=host,
        port=port,
        reload=args.reload,
        reload_dirs=[str(app_dir)] if args.reload else None,
        log_config=None,  # logging is configured by the app (JSON lines with redaction)
        access_log=False,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

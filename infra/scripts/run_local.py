"""Start the QueryFlow API locally.

    python infra/scripts/run_local.py [--host 127.0.0.1] [--port 8000] [--reload]

Defaults to embedded PostgreSQL (QF_EMBEDDED_PG=1) unless PLATFORM_DATABASE_URL is
already set in the environment or the repo-root .env. Host/port default to
APP_HOST / APP_PORT. The API serves the built web app (apps/web/dist) at / when
it exists; otherwise run the Vite dev server (port 5173), which proxies /api."""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
API_ROOT = REPO_ROOT / "services" / "api"


SMART_APP_CONTROL_HELP = """\
QueryFlow could not start: Windows blocked a compiled Python extension.

  {error}

This happens on Windows machines with Smart App Control / WDAC, which blocks the
unsigned compiled SQLAlchemy wheel. Install SQLAlchemy's pure-Python wheel instead
(same version, no behaviour change), then start again. From the repository root
(the first command is one line):

  python -m pip download sqlalchemy==2.1.9 --no-deps --only-binary=:all: --platform any \
      --implementation py --abi none --python-version 3.11 -d wheels
  python -m pip install --force-reinstall --no-deps wheels/sqlalchemy-2.1.9-py3-none-any.whl

Use the same python (your virtual environment) that you start QueryFlow with."""


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--host", default=None)
    parser.add_argument("--port", type=int, default=None)
    parser.add_argument("--reload", action="store_true", help="auto-reload on code changes (development)")
    args = parser.parse_args()

    os.chdir(API_ROOT)
    sys.path.insert(0, str(API_ROOT))

    try:
        import sqlalchemy  # noqa: F401 - imported early to turn a blocked native wheel into a clear message
    except ImportError as exc:
        if "Application Control" not in str(exc) and "DLL load failed" not in str(exc):
            raise
        print(SMART_APP_CONTROL_HELP.format(error=exc), file=sys.stderr)
        return 1

    from app.core.config import get_settings

    settings = get_settings()
    if not settings.platform_database_url and not settings.qf_embedded_pg:
        # Nothing configured: use the embedded local database.
        os.environ["QF_EMBEDDED_PG"] = "1"
        get_settings.cache_clear()
        settings = get_settings()

    host = args.host or settings.app_host
    port = args.port or settings.app_port
    mode = "embedded PostgreSQL" if settings.qf_embedded_pg else "configured database URLs"
    print(f"QueryFlow API -> http://{host}:{port}  ({mode}; data dir: {settings.qf_data_dir})", flush=True)

    import uvicorn

    uvicorn.run(
        "app.main:app",
        host=host,
        port=port,
        reload=args.reload,
        reload_dirs=[str(API_ROOT / "app")] if args.reload else None,
        log_config=None,  # logging is configured by the app (JSON lines with redaction)
        access_log=False,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

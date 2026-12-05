"""Operational helper.  Run from services/api:

    python -m app.cli bootstrap        # start embedded PG (if enabled), migrate, seed demo accounts
    python -m app.cli migrate          # alembic upgrade head only
    python -m app.cli seed             # demo/viewer users + "Demo Workspace" (idempotent)
    python -m app.cli info             # non-secret runtime summary
    python -m app.cli reset-university --yes
                                       # drop + re-create the demo target data (public tables and
                                       # everything in "sandbox"), then re-apply infra/sql/*.sql
    python -m app.cli stop-db          # stop the embedded PostgreSQL of QF_DATA_DIR (after a hard kill)

No command prints credentials or connection strings."""

from __future__ import annotations

import argparse
import json
import sys

from sqlalchemy import text

from app.core.config import get_settings
from app.core.identifiers import qualified
from app.core.logging import configure_logging


def _prepare(*, seed: bool) -> None:
    from app.db import bootstrap

    settings = get_settings()
    previous = settings.qf_seed_demo
    settings.qf_seed_demo = seed
    try:
        bootstrap.bootstrap(force=True)
    finally:
        settings.qf_seed_demo = previous


def cmd_bootstrap(_: argparse.Namespace) -> int:
    _prepare(seed=get_settings().qf_seed_demo)
    print("Bootstrap complete: databases ready, migrations at head, demo data seeded.")
    return 0


def cmd_migrate(_: argparse.Namespace) -> int:
    from app.db import bootstrap

    _prepare(seed=False)
    print(f"Platform database revision: {bootstrap.current_revision()}")
    return 0


def cmd_seed(_: argparse.Namespace) -> int:
    from app.db import bootstrap
    from app.db.session import session_scope

    _prepare(seed=False)
    with session_scope() as db:
        ids = bootstrap.seed_demo(db)
    print(json.dumps({"seeded": True, **ids}, indent=2))
    return 0


def cmd_info(_: argparse.Namespace) -> int:
    from app.db import bootstrap

    _prepare(seed=False)
    s = get_settings()
    print(json.dumps({
        "app_env": s.app_env,
        "embedded_pg": s.qf_embedded_pg,
        "data_dir": s.qf_data_dir,
        "platform_revision": bootstrap.current_revision(),
        "head_revision": bootstrap.head_revision(),
        "model_provider": s.model_provider,
        "model_configured": bool(s.model_api_key),
        "text_model": s.gemini_model,
        "web_dist_present": (s.web_dist_path / "index.html").is_file(),
    }, indent=2))
    return 0


def cmd_reset_university(args: argparse.Namespace) -> int:
    """Destructive for the DEMO target only: restores the seeded University data."""
    if not args.yes:
        print("Refusing to reset without --yes (this drops the demo target tables).", file=sys.stderr)
        return 2
    from app.db import bootstrap
    from app.db.targets import get_target_engine

    _prepare(seed=False)
    settings = get_settings()
    engine = get_target_engine("university", "owner")
    with engine.begin() as conn:
        sandbox_tables = conn.execute(
            text("SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'sandbox'")
        ).scalars().all()
        for name in sandbox_tables:
            conn.exec_driver_sql(f"DROP TABLE IF EXISTS {qualified('sandbox', name)} CASCADE")
        for name in ("enrollments", "courses", "students", "departments"):
            conn.exec_driver_sql(f"DROP TABLE IF EXISTS {qualified('public', name)} CASCADE")
        raw = conn.connection.driver_connection
        raw.execute((settings.infra_sql_dir / bootstrap.SQL_FILES[0]).read_text(encoding="utf-8"))
        # Re-issue grants for the re-created tables (default privileges cover them too).
        conn.exec_driver_sql(
            "GRANT SELECT ON ALL TABLES IN SCHEMA public, sandbox TO queryflow_reader"
        )
        conn.exec_driver_sql(
            "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public, sandbox TO queryflow_writer"
        )
        conn.exec_driver_sql("GRANT USAGE ON ALL SEQUENCES IN SCHEMA public, sandbox TO queryflow_writer")
    # The dropped sandbox tables no longer belong to any workspace.
    from sqlalchemy import delete

    from app.db.session import session_scope
    from app.models import SandboxTable

    with session_scope() as db:
        db.execute(delete(SandboxTable).where(SandboxTable.target_key == "university"))
    print(f"University demo data restored ({len(sandbox_tables)} sandbox table(s) dropped). "
          "Refresh the schema in the app to capture a new snapshot.")
    return 0


def cmd_stop_db(_: argparse.Namespace) -> int:
    """Stops the embedded PostgreSQL of QF_DATA_DIR if no other live process uses it.
    Useful after the API process was killed (a hard kill skips the clean shutdown)."""
    settings = get_settings()
    pg_dir = settings.data_dir_path / "pg"
    if not (pg_dir / "PG_VERSION").exists():
        print(f"No embedded PostgreSQL data directory under {settings.qf_data_dir}.")
        return 0
    import pgserver

    from app.db.bootstrap import prune_stale_pg_users

    server = pgserver.get_server(pg_dir)
    prune_stale_pg_users(server)
    server.cleanup()
    print(f"Embedded PostgreSQL under {pg_dir} released (it stops once no other process is using it).")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli", description="QueryFlow operational helper")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("bootstrap", help="start embedded PG if enabled, migrate, seed").set_defaults(func=cmd_bootstrap)
    sub.add_parser("migrate", help="alembic upgrade head").set_defaults(func=cmd_migrate)
    sub.add_parser("seed", help="seed demo accounts and workspace").set_defaults(func=cmd_seed)
    sub.add_parser("info", help="non-secret runtime summary").set_defaults(func=cmd_info)
    reset = sub.add_parser("reset-university", help="restore the seeded demo target data")
    reset.add_argument("--yes", action="store_true", help="confirm the destructive reset")
    reset.set_defaults(func=cmd_reset_university)
    sub.add_parser("stop-db", help="stop the embedded PostgreSQL of QF_DATA_DIR").set_defaults(func=cmd_stop_db)
    args = parser.parse_args(argv)

    configure_logging(get_settings().log_level)
    from app.db import bootstrap

    try:
        return int(args.func(args))
    finally:
        bootstrap.shutdown()


if __name__ == "__main__":
    raise SystemExit(main())

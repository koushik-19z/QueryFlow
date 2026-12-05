"""Alembic environment for the platform database.

Two ways in:
- the application passes an open connection in ``config.attributes["connection"]``
  (startup migration, see app.db.bootstrap.run_migrations);
- the CLI (``python -m alembic ...``) builds an engine from PLATFORM_DATABASE_URL."""

from __future__ import annotations

from alembic import context
from sqlalchemy import create_engine, pool

from app.core.config import get_settings
from app.db.session import normalize_db_url
from app.models import Base

config = context.config
target_metadata = Base.metadata


def _configure(connection) -> None:
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        compare_type=True,
        compare_server_default=False,
        transaction_per_migration=False,
    )


def run_migrations_online() -> None:
    connection = config.attributes.get("connection")
    if connection is not None:
        _configure(connection)
        with context.begin_transaction():
            context.run_migrations()
        return

    url = normalize_db_url(get_settings().platform_database_url)
    if not url:
        raise RuntimeError(
            "PLATFORM_DATABASE_URL is not set. In embedded mode migrations run automatically at "
            "application start (or via `python -m app.cli migrate`)."
        )
    engine = create_engine(url, poolclass=pool.NullPool)
    with engine.connect() as conn:
        _configure(conn)
        with context.begin_transaction():
            context.run_migrations()
    engine.dispose()


def run_migrations_offline() -> None:
    url = normalize_db_url(get_settings().platform_database_url)
    context.configure(url=url, target_metadata=target_metadata, literal_binds=True, compare_type=True)
    with context.begin_transaction():
        context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()

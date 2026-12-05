"""Schema introspection and versioned snapshots.

Introspection uses the owner role and reads pg_catalog for the two visible
schemas only (``public`` and ``sandbox``). Snapshots are stored per connection
with a version, a hash and ``captured_at``. The hash ignores row estimates so
row churn does not create new versions.

Workspace isolation: the target database is shared by every workspace that
uses the same preconfigured target. A snapshot therefore contains ``public``
plus only those ``sandbox`` tables its own workspace created (``sandbox_tables``
in the platform database). Everything downstream - the policy gate, the data
browser, the ERD and the AI context - works from the snapshot, so another
workspace's imported or image-derived tables cannot be named, read or changed."""

from __future__ import annotations

import hashlib
import json
import threading
from collections import OrderedDict

from sqlalchemy import select, text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import DBAPIError, IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app.core.errors import ServiceUnavailableError
from app.core.identifiers import ALLOWED_SCHEMAS, SANDBOX_SCHEMA, qualified
from app.core.logging import get_logger
from app.core.time import utcnow
from app.db.targets import target_connection
from app.models import DbConnection, SandboxTable, SchemaSnapshot, User
from app.schemas.schema import (
    CheckConstraintInfo,
    ColumnInfo,
    ForeignKeyInfo,
    IndexInfo,
    SchemaInfo,
    SchemaSnapshotOut,
    TableInfo,
    UniqueConstraintInfo,
)

log = get_logger("schema")

EXACT_COUNT_BELOW = 10_000
INTROSPECTION_TIMEOUT_MS = 15_000
_FK_ACTIONS = {"a": "NO ACTION", "r": "RESTRICT", "c": "CASCADE", "n": "SET NULL", "d": "SET DEFAULT"}

_cache: OrderedDict[tuple[str, str], SchemaSnapshotOut] = OrderedDict()
_cache_lock = threading.Lock()
_CACHE_MAX = 64

_TABLES_SQL = text(
    """
    SELECT c.oid AS oid, n.nspname AS schema_name, c.relname AS table_name, c.relkind AS relkind,
           c.reltuples::bigint AS reltuples, obj_description(c.oid, 'pg_class') AS comment
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = ANY(CAST(:schemas AS text[])) AND c.relkind IN ('r', 'p', 'v', 'm')
     ORDER BY n.nspname, c.relname
    """
)

_COLUMNS_SQL = text(
    """
    SELECT a.attrelid AS oid, a.attname AS name, a.attnum AS attnum,
           pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
           a.attnotnull AS not_null, a.attidentity <> '' AS is_identity,
           CASE WHEN a.attgenerated = '' THEN pg_catalog.pg_get_expr(d.adbin, d.adrelid) END AS default_expr,
           pg_catalog.col_description(a.attrelid, a.attnum) AS comment
      FROM pg_catalog.pg_attribute a
      LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE a.attrelid = ANY(CAST(:oids AS oid[])) AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY a.attrelid, a.attnum
    """
)

_CONSTRAINTS_SQL = text(
    """
    SELECT con.conrelid AS oid, con.conname AS name, con.contype AS contype,
           ARRAY(SELECT att.attname::text
                   FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
                   JOIN pg_catalog.pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.attnum
                  ORDER BY k.ord) AS columns,
           fn.nspname AS ref_schema, fc.relname AS ref_table,
           ARRAY(SELECT att.attname::text
                   FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
                   JOIN pg_catalog.pg_attribute att ON att.attrelid = con.confrelid AND att.attnum = k.attnum
                  ORDER BY k.ord) AS ref_columns,
           con.confupdtype AS on_update, con.confdeltype AS on_delete,
           pg_catalog.pg_get_constraintdef(con.oid, true) AS definition
      FROM pg_catalog.pg_constraint con
      LEFT JOIN pg_catalog.pg_class fc ON fc.oid = con.confrelid
      LEFT JOIN pg_catalog.pg_namespace fn ON fn.oid = fc.relnamespace
     WHERE con.conrelid = ANY(CAST(:oids AS oid[])) AND con.contype IN ('p', 'u', 'f', 'c')
     ORDER BY con.conrelid, con.conname
    """
)

_INDEXES_SQL = text(
    """
    SELECT i.indrelid AS oid, ic.relname AS name, i.indisunique AS is_unique, i.indisprimary AS is_primary,
           pg_catalog.pg_get_indexdef(i.indexrelid) AS definition,
           ARRAY(SELECT pg_catalog.pg_get_indexdef(i.indexrelid, k, true)
                   FROM generate_series(1, i.indnkeyatts) AS k ORDER BY k) AS columns
      FROM pg_catalog.pg_index i
      JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
     WHERE i.indrelid = ANY(CAST(:oids AS oid[]))
     ORDER BY i.indrelid, i.indisprimary DESC, ic.relname
    """
)


def _row_estimate(conn: Connection, schema: str, table: str, reltuples: int | None, relkind: str) -> int | None:
    if relkind in ("v", "m"):
        return None
    if reltuples is not None and reltuples >= EXACT_COUNT_BELOW:
        return int(reltuples)
    try:
        with conn.begin_nested():
            return int(conn.execute(text(f"SELECT count(*) FROM {qualified(schema, table)}")).scalar_one())
    except DBAPIError:
        return int(reltuples) if reltuples is not None and reltuples >= 0 else None


def _introspect(conn: Connection) -> list[SchemaInfo]:
    tables = conn.execute(_TABLES_SQL, {"schemas": list(ALLOWED_SCHEMAS)}).all()
    oids = [row.oid for row in tables]
    columns_by: dict[int, list] = {}
    constraints_by: dict[int, list] = {}
    indexes_by: dict[int, list] = {}
    if oids:
        for row in conn.execute(_COLUMNS_SQL, {"oids": oids}):
            columns_by.setdefault(row.oid, []).append(row)
        for row in conn.execute(_CONSTRAINTS_SQL, {"oids": oids}):
            constraints_by.setdefault(row.oid, []).append(row)
        for row in conn.execute(_INDEXES_SQL, {"oids": oids}):
            indexes_by.setdefault(row.oid, []).append(row)

    by_schema: dict[str, list[TableInfo]] = {name: [] for name in ALLOWED_SCHEMAS}
    for trow in tables:
        constraints = constraints_by.get(trow.oid, [])
        primary_key: list[str] = []
        foreign_keys: list[ForeignKeyInfo] = []
        uniques: list[UniqueConstraintInfo] = []
        checks: list[CheckConstraintInfo] = []
        fk_columns: set[str] = set()
        single_unique: set[str] = set()
        for con in constraints:
            cols = list(con.columns or [])
            if con.contype == "p":
                primary_key = cols
                if len(cols) == 1:
                    single_unique.add(cols[0])
            elif con.contype == "u":
                uniques.append(UniqueConstraintInfo(name=con.name, columns=cols))
                if len(cols) == 1:
                    single_unique.add(cols[0])
            elif con.contype == "f":
                # A foreign key that points outside the visible schemas is still
                # reported (it constrains writes), with its real target names.
                foreign_keys.append(
                    ForeignKeyInfo(
                        name=con.name,
                        columns=cols,
                        ref_schema=con.ref_schema or "",
                        ref_table=con.ref_table or "",
                        ref_columns=list(con.ref_columns or []),
                        on_update=_FK_ACTIONS.get(con.on_update, "NO ACTION"),
                        on_delete=_FK_ACTIONS.get(con.on_delete, "NO ACTION"),
                    )
                )
                fk_columns.update(cols)
            elif con.contype == "c":
                checks.append(CheckConstraintInfo(name=con.name, definition=con.definition or ""))

        indexes = [
            IndexInfo(
                name=irow.name,
                columns=[str(c).strip('"') for c in (irow.columns or [])],
                unique=bool(irow.is_unique),
                primary=bool(irow.is_primary),
                definition=irow.definition or "",
            )
            for irow in indexes_by.get(trow.oid, [])
        ]
        for index in indexes:
            if index.unique and len(index.columns) == 1:
                single_unique.add(index.columns[0])

        columns = [
            ColumnInfo(
                name=crow.name,
                type=crow.type,
                nullable=not crow.not_null,
                default=crow.default_expr,
                is_primary_key=crow.name in primary_key,
                is_foreign_key=crow.name in fk_columns,
                is_unique=crow.name in single_unique,
                is_identity=bool(crow.is_identity),
                ordinal=ordinal,
                comment=crow.comment,
            )
            for ordinal, crow in enumerate(columns_by.get(trow.oid, []), start=1)
        ]
        by_schema[trow.schema_name].append(
            TableInfo(
                schema=trow.schema_name,
                name=trow.table_name,
                qualified_name=f"{trow.schema_name}.{trow.table_name}",
                kind="view" if trow.relkind in ("v", "m") else "table",
                comment=trow.comment,
                row_estimate=_row_estimate(conn, trow.schema_name, trow.table_name, trow.reltuples, trow.relkind),
                columns=columns,
                primary_key=primary_key,
                foreign_keys=foreign_keys,
                unique_constraints=uniques,
                check_constraints=checks,
                indexes=indexes,
            )
        )
    # Both schemas always appear, in the fixed order public, sandbox.
    return [SchemaInfo(name=name, tables=by_schema[name]) for name in ALLOWED_SCHEMAS]


def introspect(connection: DbConnection) -> list[SchemaInfo]:
    """Owner role; schemas ``public`` + ``sandbox`` only. Read-only transaction."""
    try:
        with target_connection(connection, "owner") as conn:
            with conn.begin():
                conn.exec_driver_sql("SET TRANSACTION READ ONLY")
                conn.exec_driver_sql(f"SET LOCAL statement_timeout = {INTROSPECTION_TIMEOUT_MS}")
                conn.exec_driver_sql("SET LOCAL lock_timeout = 3000")
                return _introspect(conn)
    except OperationalError:
        log.warning("introspection failed for connection %s: target unreachable", connection.id)
        raise ServiceUnavailableError(
            "The target database is currently unreachable. Try again shortly.",
            details={"target_key": connection.target_key},
        ) from None


def _schemas_json(schemas: list[SchemaInfo]) -> list[dict]:
    return [schema.model_dump(mode="json", by_alias=True) for schema in schemas]


def schema_hash(schemas_json: list[dict]) -> str:
    """SHA-256 over the canonical JSON of ``schemas`` with ``row_estimate`` excluded."""
    stripped = [
        {**schema, "tables": [{k: v for k, v in table.items() if k != "row_estimate"} for table in schema["tables"]]}
        for schema in schemas_json
    ]
    canonical = json.dumps(stripped, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return "sha256:" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _counts(schemas_json: list[dict]) -> tuple[int, int]:
    tables = [table for schema in schemas_json for table in schema["tables"]]
    return len(tables), sum(len(table["columns"]) for table in tables)


def _to_out(row: SchemaSnapshot) -> SchemaSnapshotOut:
    key = (row.id, row.captured_at.isoformat())
    with _cache_lock:
        cached = _cache.get(key)
        if cached is not None:
            _cache.move_to_end(key)
            return cached
    out = SchemaSnapshotOut(
        id=row.id,
        connection_id=row.connection_id,
        version=row.version,
        hash=row.schema_json_hash,
        captured_at=row.captured_at,
        dialect="postgres",
        table_count=row.table_count,
        column_count=row.column_count,
        schemas=row.schema_json,
    )
    with _cache_lock:
        _cache[key] = out
        while len(_cache) > _CACHE_MAX:
            _cache.popitem(last=False)
    return out


def latest_snapshot_row(db: Session, connection_id: str) -> SchemaSnapshot | None:
    return db.execute(
        select(SchemaSnapshot)
        .where(SchemaSnapshot.connection_id == connection_id)
        .order_by(SchemaSnapshot.version.desc())
        .limit(1)
    ).scalar_one_or_none()


def _store(
    db: Session, connection: DbConnection, schemas_json: list[dict], digest: str, version: int
) -> SchemaSnapshot:
    table_count, column_count = _counts(schemas_json)
    row = SchemaSnapshot(
        connection_id=connection.id,
        version=version,
        captured_at=utcnow(),
        schema_json_hash=digest,
        schema_json=schemas_json,
        table_count=table_count,
        column_count=column_count,
    )
    db.add(row)
    db.flush()
    return row


def owned_sandbox_tables(db: Session, connection: DbConnection) -> set[str]:
    """Names of the sandbox tables that belong to the connection's workspace."""
    rows = db.execute(
        select(SandboxTable.table_name).where(
            SandboxTable.workspace_id == connection.workspace_id, SandboxTable.target_key == connection.target_key)
    ).scalars().all()
    return set(rows)


def sandbox_names_taken(db: Session, connection: DbConnection, names: list[str]) -> list[str]:
    """Which of ``names`` are already used in the shared sandbox schema of this
    target by ANY workspace (table names are unique per target)."""
    if not names:
        return []
    rows = db.execute(
        select(SandboxTable.table_name).where(
            SandboxTable.target_key == connection.target_key, SandboxTable.table_name.in_(list(names)))
    ).scalars().all()
    found = set(rows)
    return [name for name in names if name in found]


def sandbox_names_in_use(db: Session, connection: DbConnection) -> set[str]:
    """Every registered sandbox table name of this target, across all workspaces."""
    return set(db.execute(
        select(SandboxTable.table_name).where(SandboxTable.target_key == connection.target_key)
    ).scalars().all())


def register_sandbox_tables(db: Session, connection: DbConnection, names: list[str], *, source: str,
                            user_id: str | None) -> None:
    """Records the workspace as owner of freshly created sandbox tables. Does not commit."""
    for name in names:
        db.add(SandboxTable(
            workspace_id=connection.workspace_id, target_key=connection.target_key, table_name=name,
            source=source, created_by=user_id,
        ))
    db.flush()


def _own_tables_only(db: Session, connection: DbConnection, schemas: list[SchemaInfo]) -> list[SchemaInfo]:
    """Workspace isolation on a shared target: keep ``public`` as is, and from
    ``sandbox`` only the tables this connection's workspace created."""
    owned = owned_sandbox_tables(db, connection)
    return [
        SchemaInfo(name=schema.name, tables=[t for t in schema.tables if t.name in owned])
        if schema.name == SANDBOX_SCHEMA else schema
        for schema in schemas
    ]


def _capture(db: Session, connection: DbConnection) -> tuple[SchemaSnapshot, bool, int | None]:
    """Introspects and stores. -> (row, changed, previous_version). Commits."""
    schemas_json = _schemas_json(_own_tables_only(db, connection, introspect(connection)))
    digest = schema_hash(schemas_json)
    if connection.status != "healthy":
        # A successful introspection proves the target is reachable.
        connection.status = "healthy"
        connection.last_checked_at = utcnow()
        db.add(connection)
    for attempt in range(3):
        latest = latest_snapshot_row(db, connection.id)
        previous_version = latest.version if latest else None
        try:
            if latest is not None and latest.schema_json_hash == digest:
                # Same structure: keep the version, refresh row estimates and the sync time.
                table_count, column_count = _counts(schemas_json)
                latest.schema_json = schemas_json
                latest.table_count = table_count
                latest.column_count = column_count
                latest.captured_at = utcnow()
                db.add(latest)
                db.commit()
                return latest, False, previous_version
            row = _store(db, connection, schemas_json, digest, (previous_version or 0) + 1)
            db.commit()
            return row, True, previous_version
        except IntegrityError:
            # A concurrent request stored the same version first; re-read and retry.
            db.rollback()
            if attempt == 2:
                raise
    raise RuntimeError("unreachable")  # pragma: no cover


def refresh_snapshot(
    db: Session, connection: DbConnection, user: User | None = None
) -> tuple[SchemaSnapshotOut, bool, int | None]:
    """-> (snapshot, changed, previous_version). Writes audit ``schema.refreshed``
    when ``user`` is given. Commits."""
    row, changed, previous_version = _capture(db, connection)
    if user is not None:
        from app.services.audit import record_event

        record_event(
            db,
            workspace_id=connection.workspace_id,
            actor_id=user.id,
            event_type="schema.refreshed",
            target_type="connection",
            target_id=connection.id,
            summary=(
                f"Schema refreshed: new version {row.version}" if changed
                else f"Schema refreshed: no structural change (version {row.version})"
            ),
            metadata={
                "changed": changed,
                "version": row.version,
                "previous_version": previous_version,
                "hash": row.schema_json_hash,
                "table_count": row.table_count,
                "column_count": row.column_count,
            },
        )
    return _to_out(row), changed, previous_version


def get_snapshot(
    db: Session, connection: DbConnection, user: User | None = None, *, refresh: bool = False
) -> SchemaSnapshotOut:
    """Latest stored snapshot for the connection; introspects and stores version 1
    if none exists. ``refresh=True`` re-introspects and stores a new version when
    the hash changed."""
    if refresh:
        return refresh_snapshot(db, connection, user)[0]
    row = latest_snapshot_row(db, connection.id)
    if row is None:
        row, _, _ = _capture(db, connection)
    return _to_out(row)


__all__ = [
    "get_snapshot", "refresh_snapshot", "introspect", "schema_hash", "latest_snapshot_row",
    "owned_sandbox_tables", "sandbox_names_taken", "sandbox_names_in_use", "register_sandbox_tables",
]

"""Reviewed data changes (plan F-017 / F-024, docs/API.md 3.9).

Nothing in this module writes to a target database except ``execute_approval``,
which runs ONE statement with the writer role inside a transaction after an
admin approved it. Previews and affected-row estimates are computed with the
reader role. Guided row changes use allow-listed identifiers and bound
parameters; free-form DML must pass the policy gate (``requires_approval``)."""

from __future__ import annotations

import hashlib
import json
import re
import time
from dataclasses import dataclass, field
from typing import Any

from psycopg import sql
from sqlalchemy.orm import Session
from sqlglot import exp

from app.api.v1.deps import ConnectionContext
from app.core.errors import AppError, BadRequestError, ForbiddenError, ServiceUnavailableError
from app.core.identifiers import IDENTIFIER_RE
from app.core.logging import get_logger
from app.core.time import utcnow
from app.db.targets import apply_write_limits, target_connection
from app.models import Approval, User
from app.schemas.mutations import MutationSpec
from app.schemas.schema import SchemaSnapshotOut, TableInfo
from app.services.audit import record_event, record_run, sql_hash
from app.services.execution import map_db_error, run_reader_query
from app.services.schema import get_snapshot
from app.services.sql_policy import (
    DIALECT,
    PolicyDecision,
    parse_one,
    resolve_table,
    validate_sql,
    volatile_constructs,
)
from app.services.tables import (
    cast_value,
    display_ident,
    display_table,
    get_column,
    get_table,
    json_param,
    literal_sql,
    table_identifier,
)

log = get_logger("mutations")

BEFORE_ROWS_LIMIT = 20
MEDIUM_ROWS_MAX = 25
NO_ROWS_WARNING = "No rows currently match."


@dataclass
class Built:
    """A validated mutation, ready to preview or execute."""
    kind: str
    statement_type: str
    table: TableInfo
    display_sql: str
    parameterized_sql: str
    parameters: list[dict]                      # JSON-safe: {"name", "value", "type"}
    statement: Any                              # psycopg Composed (guided) or validated SQL text
    exec_params: dict | None
    policy: PolicyDecision
    schema_version: int
    count_query: tuple[Any, Any] | None = None  # reader query that counts target rows
    values_count: int | None = None
    before_query: tuple[Any, Any] | None = None
    changes: dict[str, Any] = field(default_factory=dict)
    by_primary_key: bool = False
    warnings: list[str] = field(default_factory=list)
    volatile: list[str] = field(default_factory=list)  # non-deterministic constructs (random(), ...)
    new_values: dict[str, Any] = field(default_factory=dict)  # guided insert/update: column -> bound value
    key_filter: tuple[Any, dict] | None = None  # guided update: (WHERE composable, params)

    @property
    def mutation_hash(self) -> str:
        canonical = json.dumps(
            {"sql": self.parameterized_sql, "parameters": self.parameters, "schema_version": self.schema_version},
            sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str,
        )
        return "sha256:" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()


# --------------------------------------------------------------------------- #
# Building
# --------------------------------------------------------------------------- #

def _param_name(prefix: str, column: str, index: int) -> str:
    return f"{prefix}_{column}" if IDENTIFIER_RE.match(column) else f"{prefix}_{index}"


def _policy_denied(decision: PolicyDecision) -> ForbiddenError:
    return ForbiddenError(decision.first_message(), code="POLICY_DENIED", details={"policy": decision.to_dict()})


def _gate(display_sql: str, snapshot: SchemaSnapshotOut, role: str) -> PolicyDecision:
    decision = validate_sql(display_sql, snapshot, "read_write", role)
    if not decision.requires_approval:
        if decision.allowed:
            raise ForbiddenError(
                "Only INSERT, UPDATE or DELETE can be requested as a data change. Run SELECT queries directly.",
                code="POLICY_DENIED", details={"policy": decision.to_dict()},
            )
        raise _policy_denied(decision)
    return decision


def _guided_table(snapshot: SchemaSnapshotOut, name: str) -> TableInfo:
    table = get_table(snapshot, name)
    if table.kind != "table":
        raise BadRequestError(f"{table.qualified_name} is a view; rows of a view cannot be changed here.",
                              details={"table": table.qualified_name})
    return table


def _key_clause(table: TableInfo, primary_key: dict[str, Any]) -> tuple[list, list[str], dict, list[dict], list[str]]:
    """-> (psycopg parts, :named parts, exec params, parameters JSON, display parts)."""
    if not table.primary_key:
        raise BadRequestError(
            f"{table.qualified_name} has no primary key, so a single row cannot be identified safely.",
            details={"table": table.qualified_name},
        )
    if set(primary_key) != set(table.primary_key):
        raise BadRequestError(
            "primary_key must contain exactly the primary key column(s): " + ", ".join(table.primary_key) + ".",
            details={"table": table.qualified_name, "primary_key": list(table.primary_key)},
        )
    parts, named, params, listed, shown = [], [], {}, [], []
    for index, key in enumerate(table.primary_key, start=1):
        column = get_column(table, key)
        if primary_key[key] is None:
            raise BadRequestError(f"Primary key column {key} cannot be null.", details={"column": key})
        value = cast_value(column, primary_key[key], op="eq")
        name = _param_name("pk", key, index)
        parts.append(sql.SQL("{} = {}").format(sql.Identifier(key), sql.Placeholder(name)))
        named.append(f"{display_ident(key)} = :{name}")
        shown.append(f"{display_ident(key)} = {literal_sql(value)}")
        params[name] = value
        listed.append({"name": name, "value": json_param(value), "type": column.type})
    return parts, named, params, listed, shown


def _assignments(table: TableInfo, values: dict[str, Any], *, for_update: bool) -> list[tuple[str, Any, Any, str]]:
    """Validated (column name, bound value, ColumnInfo, param name) in ordinal order."""
    label = "changes" if for_update else "values"
    if not values:
        raise BadRequestError(f"{label} must contain at least one column.")
    checked = []
    for name in values:
        column = get_column(table, name)
        if for_update and column.is_primary_key:
            raise BadRequestError(f"Primary key column {name} cannot be edited.", details={"column": name})
        if column.is_identity:
            raise BadRequestError(
                f"Identity column {name} is generated by the database and cannot be set.", details={"column": name})
        value = cast_value(column, values[name])
        if value is None and not column.nullable:
            raise AppError("INVALID_FILTER", f"Column {name} does not accept NULL.", status_code=400,
                           details={"column": name, "op": None, "reason": "not nullable"})
        checked.append((column, value))
    checked.sort(key=lambda pair: pair[0].ordinal)
    return [(c.name, v, c, _param_name("v", c.name, i)) for i, (c, v) in enumerate(checked, start=1)]


def _all_columns(table: TableInfo) -> sql.Composable:
    return sql.SQL(", ").join(sql.Identifier(c.name) for c in sorted(table.columns, key=lambda c: c.ordinal))


def _build_guided(spec: MutationSpec, snapshot: SchemaSnapshotOut, role: str) -> Built:
    table = _guided_table(snapshot, spec.table or "")
    target, shown_table = table_identifier(table), display_table(table)
    params: dict[str, Any] = {}
    listed: list[dict] = []

    if spec.kind == "row_insert":
        items = _assignments(table, spec.values or {}, for_update=False)
        missing = [
            c.name for c in table.columns
            if not c.nullable and c.default is None and not c.is_identity and c.name not in (spec.values or {})
        ]
        if missing:
            raise BadRequestError("Required column(s) missing: " + ", ".join(missing) + ".",
                                  details={"columns": missing})
        for _, value, column, param in items:
            params[param] = value
            listed.append({"name": param, "value": json_param(value), "type": column.type})
        statement = sql.SQL("INSERT INTO {} ({}) VALUES ({})").format(
            target, sql.SQL(", ").join(sql.Identifier(n) for n, *_ in items),
            sql.SQL(", ").join(sql.Placeholder(p) for *_, p in items),
        )
        names = ", ".join(display_ident(n) for n, *_ in items)
        display = f"INSERT INTO {shown_table} ({names}) VALUES ({', '.join(literal_sql(v) for _, v, *_ in items)})"
        named = f"INSERT INTO {shown_table} ({names}) VALUES ({', '.join(':' + p for *_, p in items)})"
        return Built(
            kind=spec.kind, statement_type="insert", table=table, display_sql=display, parameterized_sql=named,
            parameters=listed, statement=statement, exec_params=params, policy=_gate(display, snapshot, role),
            schema_version=snapshot.version, values_count=1, new_values={n: v for n, v, *_ in items},
        )

    key_parts, key_named, key_params, key_listed, key_shown = _key_clause(table, spec.primary_key or {})
    where = sql.SQL(" AND ").join(key_parts)
    count_query = (sql.SQL("SELECT count(*) FROM {} WHERE ").format(target) + where, key_params)
    before_query = (sql.SQL("SELECT ") + _all_columns(table) + sql.SQL(" FROM {} WHERE ").format(target) + where,
                    key_params)

    if spec.kind == "row_update":
        items = _assignments(table, spec.changes or {}, for_update=True)
        for _, value, column, param in items:
            params[param] = value
            listed.append({"name": param, "value": json_param(value), "type": column.type})
        statement = sql.SQL("UPDATE {} SET {} WHERE ").format(
            target,
            sql.SQL(", ").join(
                sql.SQL("{} = {}").format(sql.Identifier(n), sql.Placeholder(p)) for n, _, _, p in items),
        ) + where
        display = (f"UPDATE {shown_table} SET "
                   + ", ".join(f"{display_ident(n)} = {literal_sql(v)}" for n, v, *_ in items)
                   + " WHERE " + " AND ".join(key_shown))
        named = (f"UPDATE {shown_table} SET " + ", ".join(f"{display_ident(n)} = :{p}" for n, _, _, p in items)
                 + " WHERE " + " AND ".join(key_named))
        return Built(
            kind=spec.kind, statement_type="update", table=table, display_sql=display, parameterized_sql=named,
            parameters=listed + key_listed, statement=statement, exec_params={**params, **key_params},
            policy=_gate(display, snapshot, role), schema_version=snapshot.version, count_query=count_query,
            before_query=before_query, changes={n: v for n, v, *_ in items}, by_primary_key=True,
            new_values={n: v for n, v, *_ in items}, key_filter=(where, key_params),
        )

    statement = sql.SQL("DELETE FROM {} WHERE ").format(target) + where
    display = f"DELETE FROM {shown_table} WHERE " + " AND ".join(key_shown)
    named = f"DELETE FROM {shown_table} WHERE " + " AND ".join(key_named)
    return Built(
        kind=spec.kind, statement_type="delete", table=table, display_sql=display, parameterized_sql=named,
        parameters=key_listed, statement=statement, exec_params=key_params, policy=_gate(display, snapshot, role),
        schema_version=snapshot.version, count_query=count_query, before_query=before_query, by_primary_key=True,
    )


def _node_sql(node: exp.Expression) -> str:
    return node.sql(dialect=DIALECT)


def _target_table(node: exp.Expression | None, snapshot: SchemaSnapshotOut) -> TableInfo | None:
    if isinstance(node, exp.Schema):
        node = node.this
    if not isinstance(node, exp.Table) or not isinstance(node.this, exp.Identifier):
        return None

    def text(identifier: exp.Expression | None) -> str | None:
        if not isinstance(identifier, exp.Identifier):
            return None
        return identifier.this if identifier.args.get("quoted") else str(identifier.this).lower()

    name, schema = text(node.this), text(node.args.get("db"))
    return resolve_table(snapshot, f"{schema}.{name}" if schema else (name or ""))


def _volatile_selection(root: exp.Expression) -> list[str]:
    """Non-deterministic constructs in the parts of a statement that decide WHICH
    rows are affected (WHERE / FROM / USING / CTEs / the SELECT feeding an INSERT).
    A volatile value that is only stored (``SET token = gen_random_uuid()``,
    ``VALUES (random())``) does not change the affected rows and is not flagged."""
    parts: list[exp.Expression | None] = [root.args.get("with_"), root.args.get("where")]
    if isinstance(root, exp.Insert):
        source = root.args.get("expression")
        parts.append(None if isinstance(source, exp.Values) else source)
    elif isinstance(root, exp.Update):
        parts.append(root.args.get("from_"))
    else:
        parts.extend(root.args.get("using") or [])
    found: dict[str, None] = {}
    for part in parts:
        if part is not None:
            for name in volatile_constructs(part):
                found.setdefault(name, None)
    return list(found)


def _build_sql(spec: MutationSpec, snapshot: SchemaSnapshotOut, role: str) -> Built:
    text = (spec.sql or "").strip().rstrip(";").strip()
    decision = _gate(text, snapshot, role)
    root = parse_one(text)
    table = _target_table(root.this, snapshot)
    if table is None:
        raise BadRequestError("The target table of the statement could not be determined.")
    with_node = root.args.get("with_")
    prefix = (_node_sql(with_node) + " ") if with_node is not None else ""
    built = Built(
        kind="sql", statement_type=decision.statement_type, table=table, display_sql=text, parameterized_sql=text,
        parameters=[], statement=text, exec_params=None, policy=decision, schema_version=snapshot.version,
        volatile=_volatile_selection(root),
    )
    if built.volatile:
        built.warnings.append(
            f"The statement uses {', '.join(built.volatile)}, which is evaluated again when the change runs: "
            "the rows shown in this preview may not be the rows that are changed. If the number of affected "
            "rows differs from the previewed number, the change is rolled back."
        )
    try:
        if isinstance(root, exp.Insert):
            source = root.args.get("expression")
            if isinstance(source, exp.Values):
                built.values_count = len(source.expressions)
            elif source is None:
                built.values_count = 1
            else:
                built.count_query = (f"{prefix}SELECT COUNT(*) FROM ({_node_sql(source)}) AS qf_source", None)
        else:
            target = root.this
            alias = target.args.get("alias")
            reference = _node_sql(alias.this) if alias is not None and alias.this is not None else _node_sql(target)
            sources = _node_sql(target)
            if isinstance(root, exp.Update):
                from_node = root.args.get("from_")
                if from_node is not None:
                    sources += " CROSS JOIN " + _node_sql(from_node)[len("FROM "):]
            else:
                for item in root.args.get("using") or []:
                    sources += " CROSS JOIN " + _node_sql(item)
            where_node = root.args.get("where")
            where = (" " + _node_sql(where_node)) if where_node is not None else ""
            built.count_query = (
                f"{prefix}SELECT COUNT(*) FROM (SELECT DISTINCT {reference}.ctid FROM {sources}{where}) AS qf_target",
                None,
            )
            built.before_query = (
                f"{prefix}SELECT {reference}.* FROM {sources}{where} LIMIT {BEFORE_ROWS_LIMIT}", None)
    except Exception:  # noqa: BLE001 - an estimate is optional; without it the change is treated as high risk
        log.info("could not derive an affected-row estimate query")
        built.count_query = built.before_query = None
    return built


def build(db: Session, ctx: ConnectionContext, spec: MutationSpec, *, role: str | None = None) -> Built:
    """Validates the request against the CURRENT schema snapshot and the policy gate.
    Raises TABLE_NOT_FOUND / UNKNOWN_COLUMN / INVALID_FILTER / BAD_REQUEST / POLICY_DENIED."""
    snapshot = get_snapshot(db, ctx.connection)
    effective_role = role or ctx.role
    if spec.kind == "sql":
        return _build_sql(spec, snapshot, effective_role)
    return _build_guided(spec, snapshot, effective_role)


# --------------------------------------------------------------------------- #
# Preview
# --------------------------------------------------------------------------- #

def _read(connection: Any, query: tuple[Any, Any], max_rows: int) -> tuple[list[dict], list[list], bool]:
    columns, rows, truncated, _ = run_reader_query(connection, query[0], query[1], max_rows=max_rows)
    return columns, rows, truncated


_CHECK_DEFINITION_RE = re.compile(
    r"^\s*CHECK\s*\((.*)\)\s*((NO\s+INHERIT|NOT\s+VALID)\s*)*$", re.IGNORECASE | re.DOTALL)


def _check_constraint_failures(ctx: ConnectionContext, built: Built) -> list[str]:
    """Guided inserts and updates: evaluates the table's CHECK constraints against
    the row as it WOULD be, with the reader role (nothing is written). Returns one
    message per constraint the new values violate. A constraint that cannot be
    evaluated here is skipped; the database stays the authority when the change runs."""
    if built.kind not in ("row_insert", "row_update") or not built.new_values:
        return []
    columns = {c.name: c for c in built.table.columns}
    candidates: list[tuple[str, str, str]] = []
    for constraint in built.table.check_constraints:
        match = _CHECK_DEFINITION_RE.match(constraint.definition or "")
        if not match:
            continue
        expression = match.group(1)
        try:
            referenced = {c.name for c in parse_one(expression).find_all(exp.Column)}
        except Exception:  # noqa: BLE001 - an expression SQLGlot cannot read is left to the database
            continue
        if not referenced or not referenced <= set(columns) or not referenced & set(built.new_values):
            continue
        if built.kind == "row_insert" and any(
                name not in built.new_values and (columns[name].default is not None or columns[name].is_identity)
                for name in referenced):
            continue  # depends on a database default that is not known here
        candidates.append((constraint.name, constraint.definition, expression))
    if not candidates:
        return []
    params: dict[str, Any] = {}
    select_list: list[sql.Composable] = []
    for column in sorted(columns.values(), key=lambda c: c.ordinal):
        if column.name in built.new_values:
            name = f"qf_new_{column.ordinal}"
            params[name] = built.new_values[column.name]
            select_list.append(sql.SQL("CAST({} AS {}) AS {}").format(
                sql.Placeholder(name), sql.SQL(column.type), sql.Identifier(column.name)))
        elif built.kind == "row_insert":
            select_list.append(sql.SQL("CAST(NULL AS {}) AS {}").format(
                sql.SQL(column.type), sql.Identifier(column.name)))
        else:
            select_list.append(sql.Identifier(column.name))
    row = sql.SQL("SELECT ") + sql.SQL(", ").join(select_list)
    if built.kind == "row_update":
        if built.key_filter is None:
            return []
        row += sql.SQL(" FROM {} WHERE ").format(table_identifier(built.table)) + built.key_filter[0]
        params.update(built.key_filter[1])
    checks = sql.SQL(", ").join(sql.SQL("(" + e.replace("%", "%%") + ")") for _, _, e in candidates)
    query = sql.SQL("SELECT ") + checks + sql.SQL(" FROM (") + row + sql.SQL(") AS qf_row")
    try:
        _, rows, _ = _read(ctx.connection, (query, params), 1)
    except ServiceUnavailableError:
        raise
    except Exception:  # noqa: BLE001 - the pre-check is advisory
        log.info("check constraints could not be pre-evaluated for %s", built.table.qualified_name)
        return []
    if not rows:
        return []
    return [
        f"The new values violate check constraint {name} ({definition}); the database will reject this change."
        for (name, definition, _), passed in zip(candidates, rows[0], strict=False) if passed is False
    ]


def _risk(built: Built, estimate: int | None, method: str) -> tuple[str, list[str]]:
    table = built.table.qualified_name
    if method == "unavailable" or estimate is None:
        return "high", ["The number of affected rows could not be determined in advance."]
    rows = f"{estimate} row{'s' if estimate != 1 else ''}"
    if built.volatile:
        return "high", [
            f"Uses {', '.join(built.volatile)}: the rows it selects can differ between this preview and the run. "
            f"It is held to exactly {rows}; any other number is rolled back."
        ]
    if estimate > MEDIUM_ROWS_MAX:
        return "high", [f"Affects {rows} in {table} (more than {MEDIUM_ROWS_MAX})."]
    if built.statement_type == "insert":
        return "low", [f"Adds {rows} to {table}; existing rows are not changed."]
    if built.statement_type == "update":
        if built.by_primary_key:
            if estimate == 0:
                return "low", ["No row currently has that primary key; nothing would change."]
            return "low", ["Updates exactly one row identified by its primary key."]
        return "medium", [f"Updates {rows} in {table} selected by a WHERE condition."]
    if estimate > 1:
        return "high", [f"Deletes {rows} from {table}. Deleted rows cannot be restored by QueryFlow."]
    if estimate == 0:
        return "medium", ["No row currently matches; nothing would be deleted."]
    return "medium", [f"Deletes one row from {table}. Deleted rows cannot be restored by QueryFlow."]


def confirmation_phrase(statement_type: str, estimate: int | None, table: str) -> str:
    return f"{statement_type} {'?' if estimate is None else estimate} rows in {table}"


def preview_dict(ctx: ConnectionContext, built: Built) -> dict:
    """Computes the affected-row estimate and current rows with the reader role."""
    warnings = list(built.warnings)
    estimate: int | None = None
    method = "unavailable"
    before = {"columns": [], "rows": [], "truncated": False}
    if built.values_count is not None:
        estimate, method = built.values_count, "values_count"
    elif built.count_query is not None:
        try:
            _, rows, _ = _read(ctx.connection, built.count_query, 1)
            estimate, method = int(rows[0][0]), "exact_count"
        except ServiceUnavailableError:
            raise
        except Exception as exc:  # noqa: BLE001
            error = map_db_error(exc)
            if isinstance(error, ServiceUnavailableError):
                raise error from None
            if error is None and not isinstance(exc, (ValueError, IndexError, TypeError)):
                raise
            warnings.append("The number of affected rows could not be determined in advance"
                            + (f": {error.message}" if error is not None else "."))
    if built.before_query is not None and method != "unavailable":
        try:
            columns, rows, truncated = _read(ctx.connection, built.before_query, BEFORE_ROWS_LIMIT)
            before = {"columns": columns, "rows": rows,
                      "truncated": truncated or (estimate is not None and estimate > len(rows))}
        except ServiceUnavailableError:
            raise
        except Exception as exc:  # noqa: BLE001
            error = map_db_error(exc)
            if isinstance(error, ServiceUnavailableError):
                raise error from None
            if error is None:
                raise
            warnings.append("The current rows could not be shown: " + error.message)
    if built.statement_type in ("update", "delete") and estimate == 0:
        warnings.append(NO_ROWS_WARNING)
    risk, reasons = _risk(built, estimate, method)
    check_failures = _check_constraint_failures(ctx, built)
    if check_failures:
        warnings = [*check_failures, *warnings]
        if risk == "low":
            risk = "medium"
        reasons = ["The database will reject this change: a check constraint is violated.", *reasons]
    typed = risk == "high"
    preview = {
        "kind": built.kind,
        "statement_type": built.statement_type,
        "target_table": built.table.qualified_name,
        "sql": built.display_sql,
        "parameterized_sql": built.parameterized_sql,
        "parameters": built.parameters,
        "affected_rows_estimate": estimate,
        "estimate_method": method,
        "risk": risk,
        "risk_reasons": reasons,
        "requires_typed_confirmation": typed,
        "confirmation_phrase": confirmation_phrase(built.statement_type, estimate, built.table.qualified_name)
        if typed else None,
        "before_rows": before,
        "policy": built.policy.to_dict(),
        "warnings": [*warnings, *built.policy.warnings],
        "mutation_hash": built.mutation_hash,
        "schema_version": built.schema_version,
    }
    if built.kind == "row_update":
        names = [c["name"] for c in before["columns"]]
        current = before["rows"][0] if before["rows"] else None
        preview["changes"] = [
            {
                "column": name,
                "before": current[names.index(name)] if current is not None and name in names else None,
                "after": json_param(value),
            }
            for name, value in built.changes.items()
        ]
    return preview


def build_preview(db: Session, ctx: ConnectionContext, request: MutationSpec) -> dict:
    """POST /mutations/preview: validate, estimate, audit. Executes nothing on the target."""
    try:
        built = build(db, ctx, request)
        preview = preview_dict(ctx, built)
    except AppError as exc:
        if exc.code in ("POLICY_DENIED", "TABLE_NOT_FOUND", "UNKNOWN_COLUMN", "INVALID_FILTER", "BAD_REQUEST"):
            policy = exc.details.get("policy") if isinstance(exc.details.get("policy"), dict) else {}
            record_event(
                db, workspace_id=ctx.workspace_id, actor_id=ctx.user.id, event_type="mutation.previewed",
                outcome="denied", target_type="table", target_id=(request.table or "")[:200] or None,
                summary=f"Data change preview refused: {exc.code}",
                metadata={"kind": request.kind, "error_code": exc.code, "statement_type": policy.get("statement_type"),
                          "violations": [v.get("code") for v in policy.get("violations", [])]},
            )
        raise
    record_event(
        db, workspace_id=ctx.workspace_id, actor_id=ctx.user.id, event_type="mutation.previewed",
        target_type="table", target_id=preview["target_table"],
        summary=f"Previewed {preview['statement_type'].upper()} on {preview['target_table']} "
                f"(risk {preview['risk']})",
        metadata={"kind": built.kind, "statement_type": built.statement_type, "table": preview["target_table"],
                  "affected_rows_estimate": preview["affected_rows_estimate"], "risk": preview["risk"],
                  "mutation_hash": preview["mutation_hash"], "query_hash": sql_hash(built.parameterized_sql)},
    )
    return preview


def spec_from_approval(approval: Approval) -> MutationSpec:
    payload = approval.payload_json or {}
    return MutationSpec.model_validate(payload.get("mutation") or {})


# --------------------------------------------------------------------------- #
# Execution of an approved mutation
# --------------------------------------------------------------------------- #

def _run_write(connection: Any, built: Built, expected: int | None) -> dict:
    """Runs the statement with the writer role in one transaction.

    ``expected`` is the reviewed number of affected rows. The comparison uses the
    row count the statement reports INSIDE this transaction, before the commit, so
    the guard is bound to the very evaluation that would be committed (a separate
    count query can disagree with it, for example for a volatile predicate).

    ``rolled_back`` is True only when the driver confirmed the ROLLBACK. When the
    connection is lost after the statement was sent, the outcome is reported as
    unknown and nothing is retried."""
    started = time.perf_counter()

    def done(**values: Any) -> dict:
        return {"duration_ms": int((time.perf_counter() - started) * 1000), "mismatch": None, "error": None,
                "pg_code": None, **values}

    with target_connection(connection, "writer") as conn:  # raises 503 before anything was sent
        transaction = conn.begin()
        raw = conn.connection.driver_connection
        phase = "statement"
        try:
            apply_write_limits(conn)
            with raw.cursor() as cursor:  # type: ignore[union-attr]
                cursor.execute(built.statement, built.exec_params)
                affected = max(0, int(cursor.rowcount if cursor.rowcount is not None else 0))
            if expected is not None and affected != expected:
                phase = "rollback"
                transaction.rollback()
                return done(status="rolled_back", affected_rows=0, rolled_back=True, outcome_known=True,
                            mismatch={"expected": expected, "actual": affected})
            phase = "commit"
            transaction.commit()
            return done(status="succeeded", affected_rows=affected, rolled_back=False, outcome_known=True)
        except Exception as exc:  # noqa: BLE001 - classified below; non-database errors are re-raised
            error = map_db_error(exc)
            connection_lost = isinstance(error, ServiceUnavailableError) or bool(getattr(raw, "closed", False))
            confirmed = False
            if phase != "commit":
                try:
                    transaction.rollback()
                    confirmed = not connection_lost and not bool(getattr(raw, "closed", False))
                except Exception:  # noqa: BLE001 - the rollback could not be confirmed
                    confirmed = False
            if error is None and confirmed:
                raise  # a programming error; the transaction was rolled back
            message = error.message if error is not None else "The statement failed unexpectedly."
            pg_code = error.details.get("pg_code") if error is not None else None
            if confirmed:
                code = error.code if error is not None and error.code != "CONNECTION_UNAVAILABLE" \
                    else "SQL_EXECUTION_ERROR"
                return done(status="failed", affected_rows=0, rolled_back=True, outcome_known=True,
                            error={"code": code, "message": message, "pg_code": pg_code}, pg_code=pg_code)
            return done(
                status="unknown", affected_rows=None, rolled_back=None, outcome_known=False,
                error={"code": "CONNECTION_UNAVAILABLE",
                       "message": "The database connection was lost before the outcome could be confirmed. "
                                  "Check the data before trying again; QueryFlow did not retry. (" + message + ")",
                       "pg_code": pg_code},
                pg_code=pg_code,
            )


def guarded_row_count(built: Built, preview: dict, requested: int | None) -> int | None:
    """The affected-row count an approved statement is held to.

    Every UPDATE and DELETE is held to the number the reviewer saw (the live
    preview computed for this approve call), not only high-risk ones: a statement
    that would touch a different number of rows is rolled back. INSERTs are held
    to it when the reviewer typed the count. A client-supplied number can only
    make the guard stricter, never replace the previewed one with nothing."""
    if requested is not None:
        return requested
    if built.statement_type in ("update", "delete") or preview["requires_typed_confirmation"]:
        return preview["affected_rows_estimate"]
    return None


def execute_approval(db: Session, ctx: ConnectionContext, approval: Approval, *, reviewer: User,
                     expected_affected_rows: int | None = None, built: Built | None = None,
                     reason: str | None = None) -> dict:
    """Runs an approved mutation and records the outcome (approval row, query run,
    audit events). -> ApprovalExecution dict. Raises 409 AFFECTED_ROWS_CHANGED when
    the row-count guard rolled the statement back (the approval stays pending)."""
    if built is None:
        built = build(db, ctx, spec_from_approval(approval))
    source = "data_browser" if built.kind != "sql" else ("ask" if approval.draft_id else "studio")
    outcome = _run_write(ctx.connection, built, expected_affected_rows)
    self_approved = approval.requested_by == reviewer.id
    common = {
        "approval_id": approval.id, "statement_type": built.statement_type, "table": built.table.qualified_name,
        "query_hash": sql_hash(built.parameterized_sql), "duration_ms": outcome["duration_ms"],
        "kind": built.kind, "self_approved": self_approved,
    }

    def run(status: str, error_code: str | None = None, error_message: str | None = None) -> Any:
        return record_run(
            db, workspace_id=approval.workspace_id, connection_id=ctx.connection.id, actor_id=reviewer.id,
            run_type="mutation", source=source, status=status, statement_type=built.statement_type,  # type: ignore[arg-type]
            sql_text=built.parameterized_sql, query_hash=sql_hash(built.parameterized_sql),
            draft_id=approval.draft_id, approval_id=approval.id, tables_used=built.policy.tables_used,
            row_count=outcome["affected_rows"], duration_ms=outcome["duration_ms"], error_code=error_code,
            error_message=error_message, policy=built.policy.compact(), commit=False,
        )

    if outcome["mismatch"] is not None:
        mismatch = outcome["mismatch"]
        message = (f"The statement would have affected {mismatch['actual']} row(s) but {mismatch['expected']} "
                   "were reviewed. It was rolled back; review the request again.")
        record = run("rolled_back", "AFFECTED_ROWS_CHANGED", message)
        record_event(
            db, workspace_id=approval.workspace_id, actor_id=reviewer.id, event_type="mutation.failed",
            outcome="error", target_type="approval", target_id=approval.id,
            summary="Approved change rolled back: affected rows differed from the reviewed number",
            metadata={**common, **mismatch, "rolled_back": True, "run_id": record.id},
        )
        raise AppError("AFFECTED_ROWS_CHANGED", message, status_code=409,
                       details={**mismatch, "rolled_back": True, "run_id": record.id})

    now = utcnow()
    approval.reviewer_id = reviewer.id
    approval.decision = "approved"
    approval.decision_reason = (reason or "").strip() or None
    approval.decided_at = now
    approval.executed_at = now
    approval.rolled_back = outcome["rolled_back"]
    approval.schema_version = built.schema_version
    record_event(
        db, workspace_id=approval.workspace_id, actor_id=reviewer.id, event_type="approval.approved",
        target_type="approval", target_id=approval.id,
        summary=f"Approved {built.statement_type.upper()} on {built.table.qualified_name}"
                + (" (self-approved)" if self_approved else ""),
        metadata={**common, "risk": approval.risk, "requested_by": approval.requested_by}, commit=False,
    )
    error = outcome["error"]
    if outcome["status"] == "succeeded":
        approval.status = "executed"
        approval.affected_rows = outcome["affected_rows"]
        approval.error_message = None
        record = run("succeeded")
        rows = outcome["affected_rows"]
        record_event(
            db, workspace_id=approval.workspace_id, actor_id=reviewer.id, event_type="mutation.executed",
            target_type="approval", target_id=approval.id,
            summary=f"{built.statement_type.upper()} on {built.table.qualified_name} affected {rows} "
                    f"row{'s' if rows != 1 else ''}",
            metadata={**common, "affected_rows": rows, "rolled_back": False, "run_id": record.id}, commit=False,
        )
    elif outcome["status"] == "failed":
        approval.status = "failed"
        approval.affected_rows = 0
        approval.error_message = error["message"]
        record = run("failed", error["code"], error["message"])
        record_event(
            db, workspace_id=approval.workspace_id, actor_id=reviewer.id, event_type="mutation.failed",
            outcome="error", target_type="approval", target_id=approval.id,
            summary=f"{built.statement_type.upper()} on {built.table.qualified_name} failed; "
                    "the transaction was rolled back",
            metadata={**common, "error_code": error["code"], "pg_code": error.get("pg_code"), "rolled_back": True,
                      "run_id": record.id}, commit=False,
        )
    else:
        approval.status = "unknown"
        approval.affected_rows = None
        approval.error_message = error["message"]
        record = run("unknown", error["code"], error["message"])
        record_event(
            db, workspace_id=approval.workspace_id, actor_id=reviewer.id, event_type="mutation.unknown",
            outcome="error", target_type="approval", target_id=approval.id,
            summary=f"Outcome of {built.statement_type.upper()} on {built.table.qualified_name} is unknown: "
                    "the connection was lost. Not retried.",
            metadata={**common, "error_code": error["code"], "rolled_back": None, "run_id": record.id},
            commit=False,
        )
    approval.query_run_id = record.id
    db.commit()
    return {
        "status": outcome["status"],
        "run_id": record.id,
        "affected_rows": outcome["affected_rows"],
        "duration_ms": outcome["duration_ms"],
        "rolled_back": outcome["rolled_back"],
        "outcome_known": outcome["outcome_known"],
        "error": error,
    }


__all__ = [
    "Built", "build", "preview_dict", "build_preview", "execute_approval", "spec_from_approval",
    "confirmation_phrase", "guarded_row_count", "NO_ROWS_WARNING",
]

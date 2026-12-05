"""Visual query builder (plan F-018, docs/API.md 3.8).

Builds one SELECT as a SQLGlot expression tree from allow-listed identifiers.
The output is ordinary, editable SQL text: it is validated by the policy gate
here and validated again when it is executed."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from datetime import time as dt_time
from decimal import Decimal
from typing import Any

from psycopg.types.json import Jsonb
from sqlglot import exp
from sqlglot.dialects.postgres import Postgres

from app.core.config import get_settings
from app.core.errors import AppError, BadRequestError
from app.core.identifiers import IDENTIFIER_RE, RESERVED_WORDS
from app.schemas.schema import ColumnInfo, SchemaSnapshotOut, TableInfo
from app.services.sql_policy import DIALECT, PolicyDecision, validate_sql
from app.services.tables import (
    base_type,
    check_filter,
    get_column,
    get_table,
    is_text_type,
    like_pattern,
)

AGGREGATES = ("count", "count_distinct", "sum", "avg", "min", "max")
MAX_COLUMNS = 60
MAX_JOINS = 8
_NUMERIC_TYPES = ("smallint", "integer", "bigint", "numeric", "decimal", "real", "double precision", "money",
                  "interval")
_KEYWORDS = {str(k).upper() for k in Postgres.Tokenizer.KEYWORDS}
_COMPARE = {"eq": exp.EQ, "neq": exp.NEQ, "gt": exp.GT, "gte": exp.GTE, "lt": exp.LT, "lte": exp.LTE}


def _needs_quote(name: str) -> bool:
    return not IDENTIFIER_RE.match(name) or name in RESERVED_WORDS or name.upper() in _KEYWORDS


def _ident(name: str) -> exp.Identifier:
    return exp.Identifier(this=name, quoted=_needs_quote(name))


def _literal(value: Any) -> exp.Expression:
    if isinstance(value, bool):
        return exp.Boolean(this=value)
    if isinstance(value, (int, Decimal, float)):
        number = exp.Literal.number(str(abs(value)))
        return exp.Neg(this=number) if value < 0 else number
    if isinstance(value, (datetime, date, dt_time)):
        return exp.Literal.string(value.isoformat())
    if isinstance(value, uuid.UUID):
        return exp.Literal.string(str(value))
    if isinstance(value, Jsonb):
        raise BadRequestError("JSON values cannot be used in a visual filter.")
    return exp.Literal.string(str(value))


class _Builder:
    def __init__(self, snapshot: SchemaSnapshotOut):
        self.snapshot = snapshot
        self.tables: dict[str, TableInfo] = {}   # qualified name -> table
        self.aliases: dict[str, str] = {}        # qualified name -> alias
        self.warnings: list[str] = []

    def add_table(self, name: str) -> TableInfo:
        table = get_table(self.snapshot, name)
        if table.qualified_name in self.tables:
            raise BadRequestError(f"Table {table.qualified_name} is used more than once; each table may appear once.",
                                  details={"table": table.qualified_name})
        self.tables[table.qualified_name] = table
        taken = set(self.aliases.values())
        letters = "".join(ch for ch in table.name.lower() if ch.isalpha()) or "t"
        candidates = [letters[:1], letters[:2], letters[:3]] + [f"t{i}" for i in range(1, 50)]
        alias = next(c for c in candidates if c and c not in taken and not _needs_quote(c))
        self.aliases[table.qualified_name] = alias
        return table

    def table(self, name: str) -> TableInfo:
        table = get_table(self.snapshot, name)
        if table.qualified_name not in self.tables:
            raise BadRequestError(
                f"Table {table.qualified_name} is not part of this query; add it as the base table or a join.",
                details={"table": table.qualified_name},
            )
        return table

    def table_expr(self, table: TableInfo) -> exp.Table:
        return exp.Table(
            this=_ident(table.name), db=_ident(table.schema_name),
            alias=exp.TableAlias(this=exp.to_identifier(self.aliases[table.qualified_name])),
        )

    def column(self, ref: Any) -> tuple[TableInfo, ColumnInfo, exp.Column]:
        table = self.table(ref.table)
        column = get_column(table, ref.column)
        node = exp.Column(this=_ident(column.name), table=exp.to_identifier(self.aliases[table.qualified_name]))
        return table, column, node


def _aggregate(kind: str, column: ColumnInfo, node: exp.Column) -> exp.Expression:
    if kind in ("sum", "avg") and base_type(column.type) not in _NUMERIC_TYPES:
        raise BadRequestError(
            f"{kind.upper()} needs a numeric column; {column.name} is {column.type}.",
            details={"column": column.name, "aggregate": kind},
        )
    if kind == "count":
        return exp.Count(this=node)
    if kind == "count_distinct":
        return exp.Count(this=exp.Distinct(expressions=[node]))
    return {"sum": exp.Sum, "avg": exp.Avg, "min": exp.Min, "max": exp.Max}[kind](this=node)


def _filter(builder: _Builder, item: Any) -> exp.Expression:
    table = builder.table(item.table)
    payload = {"column": item.column, "op": item.op}
    if item.op not in ("is_null", "is_not_null"):
        if item.value is None:
            raise AppError("INVALID_FILTER", f"Operator {item.op} needs a value.", status_code=400,
                           details={"column": item.column, "op": item.op, "reason": "missing value"})
        payload["value"] = item.value
    column, op, value = check_filter(table, payload)
    node = exp.Column(this=_ident(column.name), table=exp.to_identifier(builder.aliases[table.qualified_name]))
    if op == "is_null":
        return exp.Is(this=node, expression=exp.Null())
    if op == "is_not_null":
        return exp.Is(this=node, expression=exp.Not(this=exp.Null()))
    if op in ("contains", "starts_with", "ends_with"):
        subject: exp.Expression = node if is_text_type(column.type) else exp.Cast(
            this=node, to=exp.DataType.build("text"))
        return exp.ILike(this=subject, expression=exp.Literal.string(like_pattern(op, value)))
    if op == "in":
        return exp.In(this=node, expressions=[_literal(v) for v in value])
    return _COMPARE[op](this=node, expression=_literal(value))


def build_query(snapshot: SchemaSnapshotOut, request: Any, role: str) -> tuple[str, PolicyDecision, list[str]]:
    """-> (pretty SQL, policy decision, warnings). Raises TABLE_NOT_FOUND /
    UNKNOWN_COLUMN / INVALID_FILTER / BAD_REQUEST."""
    settings = get_settings()
    builder = _Builder(snapshot)
    base = builder.add_table(request.base_table)
    joins = list(request.joins or [])
    if len(joins) > MAX_JOINS:
        raise BadRequestError(f"At most {MAX_JOINS} joins are supported.")
    if len(request.columns) > MAX_COLUMNS:
        raise BadRequestError(f"At most {MAX_COLUMNS} output columns are supported.")

    query = exp.Select().from_(builder.table_expr(base))
    for join in joins:
        joined = builder.add_table(join.table)
        if not join.on:
            raise BadRequestError(f"The join to {joined.qualified_name} needs at least one column pair.",
                                  details={"table": joined.qualified_name})
        conditions = []
        for pair in join.on:
            left_table, _, left = builder.column(pair.left)
            right_table, _, right = builder.column(pair.right)
            if joined.qualified_name not in (left_table.qualified_name, right_table.qualified_name):
                raise BadRequestError(
                    f"Each join condition for {joined.qualified_name} must use one of its columns.",
                    details={"table": joined.qualified_name},
                )
            if left_table.qualified_name == right_table.qualified_name:
                raise BadRequestError("A join condition must compare columns of two different tables.",
                                      details={"table": joined.qualified_name})
            conditions.append(exp.EQ(this=left, expression=right))
        condition = conditions[0]
        for extra in conditions[1:]:
            condition = exp.And(this=condition, expression=extra)
        query = query.join(builder.table_expr(joined), on=condition,
                           join_type="LEFT" if join.type == "left" else None)

    # SELECT list
    selected: list[exp.Expression] = []
    plain: list[exp.Column] = []
    aliases: set[str] = set()
    has_aggregate = False
    for item in request.columns:
        _, column, node = builder.column(item)
        expression: exp.Expression = node
        if item.aggregate:
            has_aggregate = True
            expression = _aggregate(item.aggregate, column, node)
        else:
            plain.append(node)
        if item.alias:
            alias = item.alias
            if not IDENTIFIER_RE.match(alias) or _needs_quote(alias) or alias.startswith("pg_"):
                raise BadRequestError(
                    f"Alias {alias[:40]} is not valid. Use lower-case letters, digits and underscores, "
                    "and avoid SQL keywords.", details={"alias": alias[:63]},
                )
            if alias in aliases:
                raise BadRequestError(f"Alias {alias} is used more than once.", details={"alias": alias})
            aliases.add(alias)
            expression = exp.Alias(this=expression, alias=exp.to_identifier(alias))
        selected.append(expression)
    if not selected:
        if joins:
            raise BadRequestError("Choose at least one output column when the query joins tables.")
        selected = [exp.Star()]
    query = query.select(*selected)
    if request.distinct:
        query = query.distinct()

    # WHERE
    filters = list(request.filters or [])
    if len(filters) > 20:
        raise AppError("INVALID_FILTER", "At most 20 filters are allowed.", status_code=400,
                       details={"column": None, "op": None, "reason": "too many filters"})
    for item in filters:
        query = query.where(_filter(builder, item))

    # GROUP BY
    group_nodes: list[exp.Column] = []
    for ref in request.group_by or []:
        _, _, node = builder.column(ref)
        if node.sql(dialect=DIALECT) not in [g.sql(dialect=DIALECT) for g in group_nodes]:
            group_nodes.append(node)
    if has_aggregate or group_nodes:
        added = []
        for node in plain:
            if node.sql(dialect=DIALECT) not in [g.sql(dialect=DIALECT) for g in group_nodes]:
                group_nodes.append(node)
                added.append(node.sql(dialect=DIALECT))
        if added:
            builder.warnings.append(
                "Added to GROUP BY because the query aggregates: " + ", ".join(added) + ".")
        if not selected or isinstance(selected[0], exp.Star):
            raise BadRequestError("Choose output columns when grouping.")
    if group_nodes:
        query = query.group_by(*group_nodes)

    # ORDER BY
    for item in request.order_by or []:
        desc = item.dir == "desc"
        if item.alias:
            if item.alias not in aliases:
                raise BadRequestError(f"ORDER BY alias {item.alias[:40]} is not an output column alias.",
                                      details={"alias": item.alias[:63]})
            target: exp.Expression = exp.Column(this=exp.to_identifier(item.alias))
        else:
            if not item.table or not item.column:
                raise BadRequestError("Each ORDER BY entry needs either an alias or a table and column.")
            _, _, target = builder.column(item)
            if (has_aggregate or group_nodes) and target.sql(dialect=DIALECT) not in [
                    g.sql(dialect=DIALECT) for g in group_nodes]:
                raise BadRequestError(
                    f"ORDER BY {target.sql(dialect=DIALECT)} must be a grouped column or an output alias "
                    "when the query aggregates.")
        # nulls_first mirrors PostgreSQL's default (NULLs sort as largest), so no NULLS clause is emitted.
        query = query.order_by(exp.Ordered(this=target, desc=desc, nulls_first=desc))

    limit = request.limit if request.limit is not None else min(100, settings.sql_max_rows)
    if limit < 1 or limit > settings.sql_max_rows:
        raise BadRequestError(f"The limit must be between 1 and {settings.sql_max_rows}.",
                              details={"limit": limit, "max": settings.sql_max_rows})
    query = query.limit(limit)

    sql_text = query.sql(dialect=DIALECT, pretty=True)
    decision = validate_sql(sql_text, snapshot, "read_only", role)
    if not decision.allowed:
        # The builder only emits allow-listed identifiers, so this means the request
        # asked for something the gate refuses; never hand back unvalidated SQL.
        raise BadRequestError(
            "The query could not be built within policy: " + decision.first_message(),
            details={"policy": decision.to_dict()},
        )
    return sql_text, decision, [*builder.warnings, *decision.warnings]

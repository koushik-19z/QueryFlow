"""Visual data browser (plan F-012 / F-017, docs/API.md 3.7).

SQL here is built by the server only. Identifiers come from the schema snapshot
allow-list and are quoted with ``psycopg.sql.Identifier``; every value is a bound
parameter; operators and sort directions come from fixed allow-lists. All reads
use the reader role inside a READ ONLY transaction with timeouts."""

from __future__ import annotations

import csv
import io
import json
import re
import time
import uuid
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from datetime import time as dt_time
from decimal import Decimal, InvalidOperation
from typing import Any

from psycopg import sql
from psycopg.types.json import Jsonb

from app.core.config import get_settings
from app.core.errors import AppError, BadRequestError, NotFoundError
from app.core.identifiers import IDENTIFIER_RE, RESERVED_WORDS
from app.schemas.schema import ColumnInfo, SchemaSnapshotOut, TableInfo
from app.services.execution import fetch_bounded, map_db_error, reader_transaction, to_json_value
from app.services.sql_policy import resolve_table

FILTER_OPS = (
    "eq", "neq", "gt", "gte", "lt", "lte", "contains", "starts_with", "ends_with", "in", "is_null", "is_not_null",
)
_COMPARE = {"eq": "=", "neq": "<>", "gt": ">", "gte": ">=", "lt": "<", "lte": "<="}
_TEXT_OPS = ("contains", "starts_with", "ends_with")
MAX_FILTERS = 20
MAX_IN_VALUES = 100
MAX_SEARCH_CHARS = 200
_INT_RANGES = {
    "smallint": (-(2 ** 15), 2 ** 15 - 1),
    "integer": (-(2 ** 31), 2 ** 31 - 1),
    "bigint": (-(2 ** 63), 2 ** 63 - 1),
}
_TEXT_TYPES = ("character varying", "character", "text", "citext", "name", '"char"', "bpchar", "varchar")
_FLOAT_TYPES = ("real", "double precision")
_JSON_TYPES = ("json", "jsonb")
_INT_RE = re.compile(r"^[+-]?\d{1,30}$")
_LENGTH_RE = re.compile(r"^(?:character varying|character|varchar|bpchar)\((\d+)\)$")


# --------------------------------------------------------------------------- #
# Lookup against the snapshot allow-list
# --------------------------------------------------------------------------- #

def get_table(snapshot: SchemaSnapshotOut, name: str) -> TableInfo:
    """``public.students`` or ``students`` -> TableInfo; 404 TABLE_NOT_FOUND otherwise."""
    table = resolve_table(snapshot, name) if isinstance(name, str) and len(name) <= 200 else None
    if table is None:
        raise NotFoundError("table", None, code="TABLE_NOT_FOUND",
                            message="That table does not exist in the current schema.").with_details(
            {"table": str(name)[:200]})
    return table


def get_column(table: TableInfo, name: str, *, op: str | None = None) -> ColumnInfo:
    for column in table.columns:
        if column.name == name:
            return column
    raise AppError(
        "UNKNOWN_COLUMN", f"Column {str(name)[:80]} does not exist in {table.qualified_name}.", status_code=400,
        details={"table": table.qualified_name, "column": str(name)[:200]},
    )


def base_type(type_text: str) -> str:
    """``numeric(3,2)`` -> ``numeric``; ``character varying(120)`` -> ``character varying``;
    ``integer[]`` -> ``integer[]`` (arrays keep the suffix)."""
    text = (type_text or "").strip().lower()
    is_array = text.endswith("[]")
    text = re.sub(r"\(.*?\)", "", text.removesuffix("[]")).strip()
    text = re.sub(r"\s+", " ", text)
    return text + ("[]" if is_array else "")


def is_text_type(type_text: str) -> bool:
    return base_type(type_text) in _TEXT_TYPES


def needs_quoting(name: str) -> bool:
    return not IDENTIFIER_RE.match(name or "") or name in RESERVED_WORDS


def display_ident(name: str) -> str:
    """Identifier for human-readable SQL: quoted only when PostgreSQL requires it."""
    return '"' + name.replace('"', '""') + '"' if needs_quoting(name) else name


def display_table(table: TableInfo) -> str:
    return f"{display_ident(table.schema_name)}.{display_ident(table.name)}"


def table_identifier(table: TableInfo) -> sql.Identifier:
    return sql.Identifier(table.schema_name, table.name)


# --------------------------------------------------------------------------- #
# Values
# --------------------------------------------------------------------------- #

def _invalid(column: ColumnInfo, op: str | None, reason: str) -> AppError:
    return AppError(
        "INVALID_FILTER", f"The value for {column.name} is not valid: {reason}", status_code=400,
        details={"column": column.name, "op": op, "reason": reason},
    )


def cast_value(column: ColumnInfo, value: Any, *, op: str | None = None) -> Any:
    """JSON value -> Python value of the column's type (bound as a parameter).
    Raises 400 INVALID_FILTER when the value cannot be that type."""
    if value is None:
        return None
    kind = base_type(column.type)
    if isinstance(value, (dict, list)) and kind not in _JSON_TYPES and not kind.endswith("[]"):
        raise _invalid(column, op, "a single value is expected.")
    try:
        if kind in _INT_RANGES:
            if isinstance(value, bool):
                raise ValueError
            if isinstance(value, int):
                number = value
            elif isinstance(value, float) and value.is_integer():
                number = int(value)
            elif isinstance(value, str) and _INT_RE.match(value.strip()):
                number = int(value.strip())
            else:
                raise ValueError
            low, high = _INT_RANGES[kind]
            if not low <= number <= high:
                raise _invalid(column, op, f"it is outside the range of {kind}.")
            return number
        if kind in ("numeric", "decimal"):
            if isinstance(value, bool):
                raise ValueError
            number = Decimal(str(value).strip())
            if not number.is_finite():
                raise ValueError
            return number
        if kind in _FLOAT_TYPES:
            if isinstance(value, bool):
                raise ValueError
            return float(str(value).strip())
        if kind == "boolean":
            if isinstance(value, bool):
                return value
            text = str(value).strip().lower()
            if text in ("true", "t", "yes", "y", "1"):
                return True
            if text in ("false", "f", "no", "n", "0"):
                return False
            raise ValueError
        if kind == "date":
            return date.fromisoformat(str(value).strip())
        if kind in ("timestamp without time zone", "timestamp with time zone", "timestamp", "timestamptz"):
            parsed = datetime.fromisoformat(str(value).strip().replace("Z", "+00:00"))
            if "with time zone" in kind or kind == "timestamptz":
                return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
            return parsed.replace(tzinfo=None) if parsed.tzinfo else parsed
        if kind.startswith("time"):
            return dt_time.fromisoformat(str(value).strip())
        if kind == "uuid":
            return uuid.UUID(str(value).strip())
        if kind in _JSON_TYPES:
            if isinstance(value, str):
                return Jsonb(json.loads(value))
            return Jsonb(value)
        if kind.endswith("[]"):
            if not isinstance(value, list):
                raise _invalid(column, op, "a list is expected for an array column.")
            return value
    except AppError:
        raise
    except (ValueError, TypeError, InvalidOperation, ArithmeticError):
        raise _invalid(column, op, f"{_show(value)} is not a valid {column.type} value.") from None
    if kind in _TEXT_TYPES:
        if isinstance(value, bool):
            text = "true" if value else "false"
        else:
            text = str(value)
        if "\x00" in text:
            raise _invalid(column, op, "it contains a NUL character.")
        match = _LENGTH_RE.match((column.type or "").strip().lower())
        if match and op is None and len(text) > int(match.group(1)):  # values to store, not filters
            raise _invalid(column, op, f"it is longer than {match.group(1)} characters.")
        return text
    # Any other type (interval, inet, enum, ...): bound as text; PostgreSQL infers the type.
    text = value if isinstance(value, str) else json.dumps(value) if isinstance(value, (dict, list)) else str(value)
    if "\x00" in text:
        raise _invalid(column, op, "it contains a NUL character.")
    return text


def _show(value: Any) -> str:
    text = json.dumps(value, ensure_ascii=False, default=str) if not isinstance(value, str) else f'"{value}"'
    return text if len(text) <= 60 else text[:57] + "…"


def json_param(value: Any) -> Any:
    """Bound Python value -> JSON-safe value for responses."""
    if isinstance(value, Jsonb):
        return to_json_value(value.obj)
    return to_json_value(value)


def literal_sql(value: Any) -> str:
    """SQL literal for human-readable previews and for statements that are sent
    through the policy gate again. Strings are single-quoted with quotes doubled
    (standard_conforming_strings is on in every supported PostgreSQL)."""
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, (int, Decimal)):
        return str(value)
    if isinstance(value, float):
        return repr(value) if value == value and value not in (float("inf"), float("-inf")) else f"'{value}'"
    if isinstance(value, Jsonb):
        return _quote(json.dumps(value.obj, ensure_ascii=False)) + "::jsonb"
    if isinstance(value, (datetime, date, dt_time)):
        return _quote(value.isoformat())
    if isinstance(value, uuid.UUID):
        return _quote(str(value))
    if isinstance(value, (list, tuple)):
        return "ARRAY[" + ", ".join(literal_sql(v) for v in value) + "]"
    return _quote(str(value))


def _quote(text: str) -> str:
    return "'" + text.replace("\x00", "").replace("'", "''") + "'"


def like_pattern(op: str, value: str) -> str:
    escaped = value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    if op == "contains":
        return f"%{escaped}%"
    if op == "starts_with":
        return f"{escaped}%"
    return f"%{escaped}"


# --------------------------------------------------------------------------- #
# Filters
# --------------------------------------------------------------------------- #

@dataclass
class Where:
    """A WHERE clause as bound SQL plus a readable rendering."""
    parts: list[sql.Composable] = field(default_factory=list)
    params: list[Any] = field(default_factory=list)
    preview: list[str] = field(default_factory=list)

    def add(self, part: sql.Composable, params: list[Any], preview: str) -> None:
        self.parts.append(part)
        self.params.extend(params)
        self.preview.append(preview)

    def composed(self) -> sql.Composable:
        if not self.parts:
            return sql.SQL("")
        return sql.SQL(" WHERE ") + sql.SQL(" AND ").join(self.parts)

    def preview_sql(self) -> str:
        return (" WHERE " + " AND ".join(self.preview)) if self.preview else ""


def parse_filters(raw: str | None) -> list[dict]:
    """The ``filters`` query parameter: a JSON array of {column, op, value}."""
    if raw is None or not raw.strip():
        return []

    def bad(reason: str, column: Any = None, op: Any = None) -> AppError:
        return AppError("INVALID_FILTER", f"The filters are not valid: {reason}", status_code=400,
                        details={"column": column, "op": op, "reason": reason})

    if len(raw) > 50_000:
        raise bad("the filter list is too long.")
    try:
        data = json.loads(raw)
    except (ValueError, RecursionError):
        raise bad("it must be a JSON array.") from None
    if not isinstance(data, list):
        raise bad("it must be a JSON array.")
    if len(data) > MAX_FILTERS:
        raise bad(f"at most {MAX_FILTERS} filters are allowed.")
    filters: list[dict] = []
    for item in data:
        if not isinstance(item, dict) or set(item) - {"column", "op", "value"}:
            raise bad("each filter is an object with column, op and an optional value.")
        column, op = item.get("column"), item.get("op")
        if not isinstance(column, str) or not column:
            raise bad("a filter needs a column name.")
        if op not in FILTER_OPS:
            raise bad(f"operator {str(op)[:30]} is not supported.", column[:200], str(op)[:30])
        entry: dict = {"column": column, "op": op}
        if op not in ("is_null", "is_not_null"):
            if "value" not in item or item["value"] is None:
                raise bad(f"operator {op} needs a value.", column[:200], op)
            entry["value"] = item["value"]
        filters.append(entry)
    return filters


def check_filter(table: TableInfo, item: dict) -> tuple[ColumnInfo, str, Any]:
    """Validates one filter against the table. -> (column, op, bound value)."""
    op = item["op"]
    column = get_column(table, item["column"], op=op)
    kind = base_type(column.type)
    value = item.get("value")
    if op in ("is_null", "is_not_null"):
        return column, op, None
    if op in _TEXT_OPS:
        if isinstance(value, (dict, list, bool)) or value is None:
            raise _invalid(column, op, "text matching needs a text value.")
        text = str(value)
        if not text or len(text) > 500 or "\x00" in text:
            raise _invalid(column, op, "the text must be 1 to 500 characters.")
        return column, op, text
    if kind in _JSON_TYPES or kind.endswith("[]"):
        raise _invalid(column, op, f"operator {op} is not supported for {column.type} columns.")
    if op == "in":
        if not isinstance(value, list) or not value:
            raise _invalid(column, op, "a non-empty list of values is expected.")
        if len(value) > MAX_IN_VALUES:
            raise _invalid(column, op, f"at most {MAX_IN_VALUES} values are allowed.")
        if any(v is None for v in value):
            raise _invalid(column, op, "the list cannot contain null; use the is_null operator.")
        return column, op, [cast_value(column, v, op=op) for v in value]
    if kind == "boolean" and op not in ("eq", "neq"):
        raise _invalid(column, op, "boolean columns support only equals / not equals.")
    return column, op, cast_value(column, value, op=op)


def build_where(table: TableInfo, filters: list[dict], search: str | None = None) -> Where:
    where = Where()
    for item in filters:
        column, op, value = check_filter(table, item)
        ident = sql.Identifier(column.name)
        shown = display_ident(column.name)
        if op == "is_null":
            where.add(sql.SQL("{} IS NULL").format(ident), [], f"{shown} IS NULL")
        elif op == "is_not_null":
            where.add(sql.SQL("{} IS NOT NULL").format(ident), [], f"{shown} IS NOT NULL")
        elif op in _TEXT_OPS:
            pattern = like_pattern(op, value)
            if is_text_type(column.type):
                where.add(sql.SQL("{} ILIKE %s").format(ident), [pattern], f"{shown} ILIKE {literal_sql(pattern)}")
            else:
                where.add(sql.SQL("CAST({} AS text) ILIKE %s").format(ident), [pattern],
                          f"CAST({shown} AS text) ILIKE {literal_sql(pattern)}")
        elif op == "in":
            where.add(sql.SQL("{} = ANY(%s)").format(ident), [value],
                      f"{shown} IN ({', '.join(literal_sql(v) for v in value)})")
        else:
            where.add(sql.SQL("{} " + _COMPARE[op] + " %s").format(ident), [value],
                      f"{shown} {_COMPARE[op]} {literal_sql(value)}")
    text = (search or "").strip()
    if text:
        if len(text) > MAX_SEARCH_CHARS or "\x00" in text:
            raise AppError("INVALID_FILTER", f"The search text must be at most {MAX_SEARCH_CHARS} characters.",
                           status_code=400, details={"column": None, "op": "search", "reason": "too long"})
        pattern = like_pattern("contains", text)
        text_columns = [c for c in table.columns if is_text_type(c.type)]
        targets = text_columns or [c for c in table.columns if base_type(c.type) not in _JSON_TYPES]
        if targets:
            parts, shown_parts = [], []
            for column in targets:
                if is_text_type(column.type):
                    parts.append(sql.SQL("{} ILIKE %s").format(sql.Identifier(column.name)))
                    shown_parts.append(f"{display_ident(column.name)} ILIKE {literal_sql(pattern)}")
                else:
                    parts.append(sql.SQL("CAST({} AS text) ILIKE %s").format(sql.Identifier(column.name)))
                    shown_parts.append(f"CAST({display_ident(column.name)} AS text) ILIKE {literal_sql(pattern)}")
            where.add(sql.SQL("(") + sql.SQL(" OR ").join(parts) + sql.SQL(")"), [pattern] * len(parts),
                      "(" + " OR ".join(shown_parts) + ")")
    return where


def public_filters(filters: list[dict]) -> list[dict]:
    return [{k: v for k, v in item.items() if k in ("column", "op", "value")} for item in filters]


# --------------------------------------------------------------------------- #
# Browse / export / meta
# --------------------------------------------------------------------------- #

def _order(table: TableInfo, sort: str | None, direction: str) -> tuple[sql.Composable, str, str | None]:
    """-> (ORDER BY clause, readable ORDER BY, effective sort column)."""
    if direction not in ("asc", "desc"):
        raise AppError("INVALID_FILTER", "The sort direction must be asc or desc.", status_code=400,
                       details={"column": sort, "op": "sort", "reason": "direction"})
    keyword = "DESC" if direction == "desc" else "ASC"
    columns: list[tuple[str, str]] = []
    effective: str | None = None
    if sort:
        column = get_column(table, sort)
        if base_type(column.type) in _JSON_TYPES:
            raise AppError("INVALID_FILTER", f"Column {column.name} ({column.type}) cannot be sorted.",
                           status_code=400, details={"column": column.name, "op": "sort", "reason": "type"})
        columns.append((column.name, keyword))
        effective = column.name
    for key in table.primary_key:  # stable paging: the primary key breaks ties
        if key not in [name for name, _ in columns]:
            columns.append((key, keyword if not sort else "ASC"))
    if not columns:
        fallback = next((c for c in table.columns if base_type(c.type) not in _JSON_TYPES), None)
        if fallback is None:
            return sql.SQL(""), "", None
        columns.append((fallback.name, keyword))
    if effective is None:
        effective = columns[0][0]
    clause = sql.SQL(" ORDER BY ") + sql.SQL(", ").join(
        sql.SQL("{} " + word).format(sql.Identifier(name)) for name, word in columns)
    shown = " ORDER BY " + ", ".join(f"{display_ident(name)} {word}" for name, word in columns)
    return clause, shown, effective


def _columns_out(table: TableInfo) -> list[dict]:
    return [
        {"name": c.name, "type": c.type, "nullable": c.nullable, "is_primary_key": c.is_primary_key}
        for c in sorted(table.columns, key=lambda c: c.ordinal)
    ]


def _select_list(table: TableInfo) -> tuple[sql.Composable, str]:
    ordered = sorted(table.columns, key=lambda c: c.ordinal)
    return (
        sql.SQL(", ").join(sql.Identifier(c.name) for c in ordered),
        ", ".join(display_ident(c.name) for c in ordered),
    )


def _run(connection: Any, work: Any) -> Any:
    try:
        with reader_transaction(connection) as raw:
            return work(raw)
    except AppError:
        raise
    except Exception as exc:  # noqa: BLE001 - database errors are mapped, anything else propagates
        error = map_db_error(exc)
        if error is None:
            raise
        raise error from None


def browse_rows(connection: Any, table: TableInfo, *, page: int, page_size: int, sort: str | None,
                direction: str, filters: list[dict], search: str | None) -> dict:
    settings = get_settings()
    if page_size < 1 or page_size > settings.table_page_size_max:
        raise AppError(
            "VALIDATION_ERROR", f"page_size must be between 1 and {settings.table_page_size_max}.", status_code=422,
            details={"fields": [{"loc": ["query", "page_size"],
                                 "message": f"Must be between 1 and {settings.table_page_size_max}."}]},
        )
    offset = (page - 1) * page_size
    if offset > 10_000_000:
        raise BadRequestError("That page is too far into the table; narrow the filter instead.")
    where = build_where(table, filters, search)
    order, order_shown, effective_sort = _order(table, sort, direction)
    select_list, select_shown = _select_list(table)
    target = table_identifier(table)
    rows_query = (sql.SQL("SELECT ") + select_list + sql.SQL(" FROM {}").format(target) + where.composed()
                  + order + sql.SQL(" LIMIT %s OFFSET %s"))
    count_query = sql.SQL("SELECT count(*) FROM {}").format(target) + where.composed()
    started = time.perf_counter()

    def work(raw: Any) -> tuple:
        with raw.cursor() as cursor:
            cursor.execute(count_query, where.params)
            total = int(cursor.fetchone()[0])
        _, rows, truncated, _ = fetch_bounded(
            raw, rows_query, [*where.params, page_size, offset], max_rows=page_size,
            max_bytes=settings.sql_max_result_bytes,
        )
        return total, rows, truncated

    total, rows, truncated = _run(connection, work)
    preview = (f"SELECT {select_shown} FROM {display_table(table)}{where.preview_sql()}{order_shown} "
               f"LIMIT {page_size} OFFSET {offset}")
    return {
        "table": table.qualified_name,
        "columns": _columns_out(table),
        "primary_key": list(table.primary_key),
        "rows": rows,
        "page": page,
        "page_size": page_size,
        "total_rows": total,
        "has_more": truncated or offset + len(rows) < total,
        "sort": effective_sort,
        "dir": direction,
        "filters": public_filters(filters),
        "sql_preview": preview,
        "duration_ms": int((time.perf_counter() - started) * 1000),
    }


def _csv_cell(value: Any) -> Any:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, str) and value[:1] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + value  # neutralise spreadsheet formula injection
    return value


def export_csv(connection: Any, table: TableInfo, *, sort: str | None, direction: str, filters: list[dict],
               search: str | None) -> tuple[bytes, bool, int]:
    """-> (UTF-8 CSV bytes with BOM-less header row, truncated, row count)."""
    settings = get_settings()
    where = build_where(table, filters, search)
    order, _, _ = _order(table, sort, direction)
    select_list, _ = _select_list(table)
    query = (sql.SQL("SELECT ") + select_list + sql.SQL(" FROM {}").format(table_identifier(table))
             + where.composed() + order)

    def work(raw: Any) -> tuple:
        # Exports get a larger byte budget than interactive results; the row cap is EXPORT_MAX_ROWS.
        _, rows, truncated, _ = fetch_bounded(
            raw, query, where.params, max_rows=settings.export_max_rows,
            max_bytes=max(settings.sql_max_result_bytes * 10, 20_000_000),
        )
        return rows, truncated

    rows, truncated = _run(connection, work)
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\r\n")
    writer.writerow([c.name for c in sorted(table.columns, key=lambda c: c.ordinal)])
    for row in rows:
        writer.writerow([_csv_cell(v) for v in row])
    return buffer.getvalue().encode("utf-8"), truncated, len(rows)


def exact_count(connection: Any, table: TableInfo) -> int | None:
    """Exact row count with the reader role; None when it cannot be computed in time."""
    query = sql.SQL("SELECT count(*) FROM {}").format(table_identifier(table))

    def work(raw: Any) -> int:
        with raw.cursor() as cursor:
            cursor.execute(query)
            return int(cursor.fetchone()[0])

    try:
        return _run(connection, work)
    except AppError as exc:
        if exc.code in ("QUERY_TIMEOUT", "SQL_EXECUTION_ERROR", "DB_PERMISSION_DENIED"):
            return None
        raise


def referenced_by(snapshot: SchemaSnapshotOut, table: TableInfo) -> list[dict]:
    result = []
    for other in snapshot.tables():
        for fk in other.foreign_keys:
            if fk.ref_schema == table.schema_name and fk.ref_table == table.name:
                result.append({
                    "schema": other.schema_name, "table": other.name, "columns": list(fk.columns),
                    "ref_columns": list(fk.ref_columns), "constraint": fk.name,
                })
    return result


def editability(table: TableInfo) -> tuple[bool, str | None, list[dict]]:
    """-> (editable, reason, column_rules) for guided record updates."""
    reason: str | None = None
    if table.kind != "table":
        reason = "Views cannot be edited from the data browser."
    elif not table.primary_key:
        reason = "This table has no primary key, so a single row cannot be identified safely."
    rules = []
    for column in sorted(table.columns, key=lambda c: c.ordinal):
        column_reason: str | None = None
        if reason is not None:
            column_reason = reason
        elif column.is_primary_key:
            column_reason = "Primary key columns cannot be edited."
        elif column.is_identity:
            column_reason = "Identity columns are generated by the database."
        rules.append({"column": column.name, "editable": column_reason is None, "reason": column_reason})
    return reason is None, reason, rules


__all__ = [
    "FILTER_OPS", "get_table", "get_column", "base_type", "is_text_type", "needs_quoting", "display_ident",
    "display_table", "table_identifier", "cast_value", "json_param", "literal_sql", "like_pattern", "Where",
    "parse_filters", "check_filter", "build_where", "public_filters", "browse_rows", "export_csv", "exact_count",
    "referenced_by", "editability",
]

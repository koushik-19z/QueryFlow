"""SQL identifier and column-type helpers. Identifiers that reach SQL text must
come from an allow-list (schema snapshot) and be quoted with quote_ident."""

from __future__ import annotations

import re
import unicodedata

IDENTIFIER_RE: re.Pattern = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")
ALLOWED_SCHEMAS: tuple[str, ...] = ("public", "sandbox")
SANDBOX_SCHEMA: str = "sandbox"

ALLOWED_COLUMN_TYPES: tuple[str, ...] = (
    "integer", "bigint", "smallint", "numeric", "varchar", "text", "boolean",
    "date", "timestamp", "timestamptz", "real", "double precision", "uuid",
)

RESERVED_WORDS: frozenset[str] = frozenset(
    """all analyse analyze and any array as asc asymmetric authorization between binary both case cast
    check collate collation column concurrently constraint create cross current_catalog current_date
    current_role current_schema current_time current_timestamp current_user default deferrable desc
    distinct do else end except false fetch for foreign freeze from full grant group having ilike in
    initially inner intersect into is isnull join lateral leading left like limit localtime
    localtimestamp natural not notnull null offset on only or order outer overlaps placing primary
    references returning right select session_user similar some symmetric system_user table
    tablesample then to trailing true union unique user using variadic verbose when where window
    with""".split()
)


def is_safe_identifier(name: str) -> bool:
    return isinstance(name, str) and bool(IDENTIFIER_RE.match(name)) and name not in RESERVED_WORDS


def sanitize_identifier(raw: str, *, fallback: str = "col") -> str:
    """Lower snake case, invalid characters stripped, reserved words avoided, max 63 chars."""
    fallback = re.sub(r"[^a-z0-9_]", "", (fallback or "col").lower()) or "col"
    if fallback[0].isdigit():
        fallback = "c_" + fallback
    text = unicodedata.normalize("NFKD", str(raw or ""))
    text = text.encode("ascii", "ignore").decode("ascii")
    # split camelCase / PascalCase before lower-casing
    text = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", text)
    text = re.sub(r"[^A-Za-z0-9]+", "_", text).strip("_").lower()
    text = re.sub(r"_+", "_", text)
    if not text:
        text = fallback
    if text[0].isdigit():
        text = f"{fallback}_{text}"
    text = text[:63].rstrip("_") or fallback
    if text in RESERVED_WORDS or text.startswith("pg_"):
        text = f"{text[: 62 - len(fallback)]}_{fallback}"
    return text


def quote_ident(name: str) -> str:
    """Always double-quotes; embedded quotes are doubled."""
    if not isinstance(name, str) or not name or "\x00" in name:
        raise ValueError("Invalid SQL identifier.")
    return '"' + name.replace('"', '""') + '"'


def qualified(schema: str, table: str) -> str:
    return f"{quote_ident(schema)}.{quote_ident(table)}"


def split_qualified(name: str, default_schema: str = "public") -> tuple[str, str]:
    """``"public.students"`` -> ``("public", "students")``; a bare name gets the default schema.
    Double quotes around either part are removed."""
    text = (name or "").strip()
    parts = [p.strip() for p in re.findall(r'"(?:[^"]|"")*"|[^.]+', text)]
    parts = [p[1:-1].replace('""', '"') if len(p) >= 2 and p[0] == '"' and p[-1] == '"' else p for p in parts]
    if len(parts) >= 2:
        return parts[-2], parts[-1]
    return default_schema, parts[0] if parts else ""


_TYPE_ALIASES: dict[str, str] = {
    "int": "integer", "int4": "integer", "integer": "integer", "serial": "integer", "number": "integer",
    "mediumint": "integer", "tinyint": "smallint",
    "bigint": "bigint", "int8": "bigint", "bigserial": "bigint", "long": "bigint",
    "smallint": "smallint", "int2": "smallint", "smallserial": "smallint",
    "numeric": "numeric", "decimal": "numeric", "dec": "numeric", "money": "numeric",
    "varchar": "varchar", "character varying": "varchar", "char": "varchar", "character": "varchar",
    "nvarchar": "varchar", "varchar2": "varchar", "nchar": "varchar", "bpchar": "varchar",
    "text": "text", "string": "text", "str": "text", "clob": "text", "longtext": "text", "mediumtext": "text",
    "boolean": "boolean", "bool": "boolean", "bit": "boolean",
    "date": "date",
    "timestamp": "timestamp", "datetime": "timestamp", "timestamp without time zone": "timestamp",
    "timestamptz": "timestamptz", "timestamp with time zone": "timestamptz",
    "real": "real", "float4": "real",
    "double precision": "double precision", "double": "double precision", "float": "double precision",
    "float8": "double precision",
    "uuid": "uuid", "guid": "uuid",
}

_TYPE_RE = re.compile(r"^\s*([a-z][a-z0-9 _]*?)\s*(?:\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\))?\s*$")


def normalize_column_type(type_hint: str | None) -> tuple[str, bool]:
    """-> (canonical SQL type from the allowed set, was_recognized).

    Length / precision arguments are kept for ``varchar(n)`` and ``numeric(p,s)``
    when they are within PostgreSQL limits. Unknown hints fall back to ``text``."""
    if not type_hint or not isinstance(type_hint, str):
        return "text", False
    match = _TYPE_RE.match(type_hint.lower().replace("_", " "))
    if not match:
        return "text", False
    base = re.sub(r"\s+", " ", match.group(1)).strip()
    canonical = _TYPE_ALIASES.get(base) or _TYPE_ALIASES.get(base.replace(" ", ""))
    if canonical is None:
        return "text", False
    arg1 = int(match.group(2)) if match.group(2) else None
    arg2 = int(match.group(3)) if match.group(3) else None
    if canonical == "varchar":
        if arg1 is not None and 1 <= arg1 <= 10_485_760:
            return f"varchar({arg1})", True
        return ("varchar(255)", True) if arg1 is None else ("text", True)
    if canonical == "numeric":
        if arg1 is not None and 1 <= arg1 <= 1000:
            if arg2 is not None and 0 <= arg2 <= arg1:
                return f"numeric({arg1},{arg2})", True
            return f"numeric({arg1})", True
        return "numeric", True
    return canonical, True

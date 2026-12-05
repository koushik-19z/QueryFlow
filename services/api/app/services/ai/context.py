"""Schema retrieval for model context (plan 5.1 step 2, 5.5).

Only metadata from the caller's authorized snapshot (schemas ``public`` and
``sandbox``) is rendered: table and column names, types, keys, foreign keys and
comments. Never row values, row samples, credentials or connection details.

Small schemas are sent whole. For larger ones the tables are ranked by lexical
overlap with the request and the best matches are kept together with their
foreign-key neighbours, so a join path is never cut in half."""

from __future__ import annotations

import re

from app.schemas.schema import SchemaSnapshotOut, TableInfo
from app.services.ai.prompts import untrusted

MAX_TABLES_FULL = 14          # at or below this, every table is included
MAX_TABLES_RANKED = 10
MAX_COLUMNS_PER_TABLE = 60
_WORD_RE = re.compile(r"[a-z0-9]+")
_STOP = {"the", "a", "an", "of", "in", "on", "for", "to", "and", "or", "by", "with", "show", "list", "find", "get",
         "all", "me", "give", "what", "which", "who", "how", "many", "from", "that", "have", "has", "is", "are",
         "not", "any", "each", "per", "their", "top", "id"}


def _stem(word: str) -> str:
    for suffix in ("ies", "es", "s"):
        if len(word) > len(suffix) + 2 and word.endswith(suffix):
            return word[: -len(suffix)] + ("y" if suffix == "ies" else "")
    return word


def _tokens(text: str) -> set[str]:
    words = _WORD_RE.findall(text.lower().replace("_", " "))
    return {_stem(w) for w in words if w not in _STOP and len(w) > 1}


def _score(table: TableInfo, wanted: set[str]) -> float:
    if not wanted:
        return 0.0
    score = 3.0 * len(_tokens(table.name) & wanted)
    for column in table.columns:
        score += 1.0 * len(_tokens(column.name) & wanted)
    if table.comment:
        score += 0.5 * len(_tokens(table.comment) & wanted)
    return score


def select_tables(snapshot: SchemaSnapshotOut, text: str, *, must_include: list[str] | None = None) -> list[TableInfo]:
    """Relevant tables for ``text`` in a stable order (schema, then name)."""
    tables = snapshot.tables()
    if len(tables) <= MAX_TABLES_FULL:
        return tables
    wanted = _tokens(text)
    by_name = {t.qualified_name: t for t in tables}
    ranked = sorted(tables, key=lambda t: (-_score(t, wanted), t.qualified_name))
    chosen: dict[str, TableInfo] = {}
    for name in must_include or []:
        if name in by_name:
            chosen[name] = by_name[name]
    for table in ranked:
        if len(chosen) >= MAX_TABLES_RANKED:
            break
        if _score(table, wanted) <= 0 and len(chosen) >= 4:
            break
        chosen[table.qualified_name] = table
    # one hop of foreign-key neighbours, both directions
    for table in list(chosen.values()):
        for fk in table.foreign_keys:
            ref = f"{fk.ref_schema}.{fk.ref_table}"
            if ref in by_name:
                chosen.setdefault(ref, by_name[ref])
    for table in tables:
        if table.qualified_name in chosen:
            continue
        if any(f"{fk.ref_schema}.{fk.ref_table}" in chosen for fk in table.foreign_keys) \
                and _score(table, wanted) > 0:
            chosen[table.qualified_name] = table
    return sorted(chosen.values(), key=lambda t: (t.schema_name != "public", t.schema_name, t.name))


def render_table(table: TableInfo) -> str:
    lines = [f"table {table.qualified_name}" + (" (view)" if table.kind == "view" else "")]
    if table.comment:
        lines.append(f"  comment (untrusted text): {untrusted(table.comment, 200)}")
    unique_single = {c.columns[0] for c in table.unique_constraints if len(c.columns) == 1}
    for column in table.columns[:MAX_COLUMNS_PER_TABLE]:
        flags = []
        if column.is_primary_key:
            flags.append("PK")
        elif column.name in unique_single or column.is_unique:
            flags.append("UNIQUE")
        flags.append("NULL" if column.nullable else "NOT NULL")
        line = f"  - {column.name} {column.type} {' '.join(flags)}"
        if column.comment:
            line += f"  -- comment (untrusted text): {untrusted(column.comment, 120)}"
        lines.append(line)
    if len(table.columns) > MAX_COLUMNS_PER_TABLE:
        lines.append(f"  ... {len(table.columns) - MAX_COLUMNS_PER_TABLE} more columns not shown")
    for fk in table.foreign_keys:
        lines.append(
            f"  FK ({', '.join(fk.columns)}) -> {fk.ref_schema}.{fk.ref_table} ({', '.join(fk.ref_columns)})"
        )
    for constraint in table.unique_constraints:
        if len(constraint.columns) > 1:
            lines.append(f"  UNIQUE ({', '.join(constraint.columns)})")
    return "\n".join(lines)


def build_schema_context(snapshot: SchemaSnapshotOut, text: str = "", *,
                         must_include: list[str] | None = None) -> tuple[str, list[str]]:
    """-> (schema text for the prompt, qualified names of the tables included)."""
    tables = select_tables(snapshot, text, must_include=must_include)
    if not tables:
        return "(the database has no tables the user may query)", []
    total = len(snapshot.tables())
    parts = [render_table(t) for t in tables]
    header = "Unqualified table names resolve to schema public first, then sandbox."
    if len(tables) < total:
        header += f" Showing the {len(tables)} most relevant of {total} tables."
    return header + "\n\n" + "\n\n".join(parts), [t.qualified_name for t in tables]

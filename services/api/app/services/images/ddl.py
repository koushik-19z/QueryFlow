"""Deterministic DDL generation from a reviewed proposal (docs/API.md 3.14).

The model never writes this SQL. The server builds it from the normalised
proposal: sanitised identifiers, an allow-list of column types, primary keys,
unique constraints and foreign keys, always inside schema ``sandbox``. The text
is then parsed back with SQLGlot and checked by ``sql_policy.validate_ddl``
before it is shown, and again before an approved run."""

from __future__ import annotations

import hashlib

from sqlglot import exp, parse
from sqlglot.dialects.postgres import Postgres
from sqlglot.errors import SqlglotError

from app.core.identifiers import (
    IDENTIFIER_RE,
    RESERVED_WORDS,
    SANDBOX_SCHEMA,
    is_safe_identifier,
    normalize_column_type,
    quote_ident,
    sanitize_identifier,
)
from app.core.time import iso, utcnow
from app.schemas.schema import SchemaSnapshotOut
from app.services.sql_policy import PolicyCheck, PolicyViolation, validate_ddl

_KEYWORDS: frozenset[str] = frozenset(
    {str(k).lower() for k in Postgres.Tokenizer.KEYWORDS if isinstance(k, str) and " " not in k} | set(RESERVED_WORDS)
)
_INTEGER_FAMILY = {"integer", "bigint", "smallint"}
_TEXT_FAMILY = {"varchar", "text"}


def ident(name: str) -> str:
    """Identifier as written in generated DDL. Names are already sanitised to
    ``^[a-z_][a-z0-9_]{0,62}$``; anything that is also an SQL keyword is quoted."""
    if not isinstance(name, str) or not IDENTIFIER_RE.match(name):
        raise ValueError(f"Unsafe identifier in proposal: {name!r}")
    return quote_ident(name) if (name in _KEYWORDS or not is_safe_identifier(name)) else name


def table_ref(name: str) -> str:
    return f"{SANDBOX_SCHEMA}.{ident(name)}"


def sql_type(type_hint: str) -> str:
    canonical, _ = normalize_column_type(type_hint)     # allow-list; unknown -> text
    return canonical.upper()


def _family(type_hint: str) -> str:
    base = normalize_column_type(type_hint)[0].split("(", 1)[0]
    if base in _INTEGER_FAMILY:
        return "integer"
    if base in _TEXT_FAMILY:
        return "text"
    return base


def _plural(count: int, noun: str) -> str:
    if count == 1:
        return f"1 {noun}"
    return f"{count} {noun}s"


def confirmation_phrase(table_count: int) -> str:
    return f"create {table_count} table{'' if table_count == 1 else 's'} in {SANDBOX_SCHEMA}"


def ddl_hash(ddl_sql: str) -> str:
    return "sha256:" + hashlib.sha256(ddl_sql.encode("utf-8")).hexdigest()


def generate(body: dict) -> dict:
    """ProposalBody -> {"statements", "tables", "warnings", "foreign_keys", "ddl_sql"}. Pure and deterministic."""
    warnings: list[str] = []
    entities: dict[str, dict] = {}
    for entity in body.get("entities", []):
        name = entity["name"]
        attributes = entity.get("attributes") or []
        if not attributes:
            warnings.append(f"{name} has no attributes and was left out; add at least one column.")
            continue
        entities[name] = entity

    def attribute_of(entity_name: str, attribute_name: str | None) -> dict | None:
        entity = entities.get(entity_name)
        if entity is None or not attribute_name:
            return None
        return next((a for a in entity["attributes"] if a["name"] == attribute_name), None)

    def primary_key(entity_name: str) -> list[str]:
        entity = entities.get(entity_name)
        return [a["name"] for a in entity["attributes"] if a.get("key") == "primary"] if entity else []

    def referencable(entity_name: str, attribute_name: str) -> bool:
        attribute = attribute_of(entity_name, attribute_name)
        if attribute is None:
            return False
        return primary_key(entity_name) == [attribute_name] or attribute.get("key") == "unique"

    # ---- collect foreign keys: explicit attribute references first, then relationships
    wanted: list[tuple[str, str, str, str, str]] = []     # child, child column, parent, parent column, origin
    for name, entity in entities.items():
        for attribute in entity["attributes"]:
            reference = attribute.get("references")
            if reference:
                wanted.append((name, attribute["name"], reference["entity"], reference["attribute"],
                               f"{name}.{attribute['name']}"))
            elif attribute.get("key") == "foreign":
                # Recovered below if a relationship names this column; otherwise reported.
                pass
    for relationship in body.get("relationships", []):
        cardinality = relationship.get("cardinality")
        source, target = relationship["from_entity"], relationship["to_entity"]
        label = f"{source} -> {target}"
        if cardinality == "many_to_many":
            warnings.append(f"Relationship {label} is many-to-many; no junction table is invented. Add a linking "
                            "entity with two foreign keys if you need one.")
            continue
        if cardinality == "many_to_one":      # from = many (child), to = one (parent)
            child, parent = source, target
            child_column, parent_column = relationship.get("from_attribute"), relationship.get("to_attribute")
        else:                                  # one_to_many / one_to_one: from = parent, to = child
            child, parent = target, source
            child_column, parent_column = relationship.get("to_attribute"), relationship.get("from_attribute")
        if child not in entities or parent not in entities:
            warnings.append(f"Relationship {label} was skipped because one of its entities has no columns.")
            continue
        if not parent_column:
            key = primary_key(parent)
            parent_column = key[0] if len(key) == 1 else None
        if not child_column and parent_column:
            same = attribute_of(child, parent_column)
            if same is not None and child != parent:
                child_column = parent_column
            else:
                marked = [a["name"] for a in entities[child]["attributes"]
                          if a.get("key") == "foreign" and not a.get("references")]
                child_column = marked[0] if len(marked) == 1 else None
        if not child_column or not parent_column:
            warnings.append(f"Relationship {label} was skipped: the linking columns could not be determined. "
                            "Set the foreign key column and the column it references.")
            continue
        wanted.append((child, child_column, parent, parent_column, f"relationship {label}"))

    foreign_keys: list[dict] = []
    seen: set[tuple[str, str]] = set()
    constraint_names: set[str] = set()
    for child, child_column, parent, parent_column, origin in wanted:
        if (child, child_column) in seen:
            continue
        child_attribute = attribute_of(child, child_column)
        parent_attribute = attribute_of(parent, parent_column)
        if child_attribute is None:
            warnings.append(f"Foreign key from {origin} was skipped: {child} has no column {child_column}.")
            continue
        if parent not in entities:
            warnings.append(f"Foreign key {child}.{child_column} was skipped: entity {parent} is not in the proposal.")
            continue
        if parent_attribute is None:
            warnings.append(f"Foreign key {child}.{child_column} was skipped: {parent} has no column {parent_column}.")
            continue
        if not referencable(parent, parent_column):
            warnings.append(f"Foreign key {child}.{child_column} was skipped: {parent}.{parent_column} is not a "
                            "single-column primary key or unique column.")
            continue
        if _family(child_attribute["type_hint"]) != _family(parent_attribute["type_hint"]):
            warnings.append(
                f"Foreign key {child}.{child_column} was skipped: its type {child_attribute['type_hint']} does not "
                f"match {parent}.{parent_column} ({parent_attribute['type_hint']}).")
            continue
        seen.add((child, child_column))
        base = sanitize_identifier(f"fk_{child}_{child_column}", fallback="fk")[:63]
        constraint, counter = base, 2
        while constraint in constraint_names:
            suffix = f"_{counter}"
            constraint = base[: 63 - len(suffix)] + suffix
            counter += 1
        constraint_names.add(constraint)
        foreign_keys.append({"child": child, "column": child_column, "parent": parent,
                             "parent_column": parent_column, "name": constraint})
    for name, entity in entities.items():
        for attribute in entity["attributes"]:
            if attribute.get("key") == "foreign" and (name, attribute["name"]) not in seen \
                    and not attribute.get("references"):
                warnings.append(f"{name}.{attribute['name']} is marked as a foreign key but does not say which "
                                "column it references; it is created as a plain column.")

    # ---- order tables so referenced tables come first (cycles keep the proposal order)
    order: list[str] = []
    remaining = list(entities)
    parents = {name: {fk["parent"] for fk in foreign_keys if fk["child"] == name and fk["parent"] != name}
               for name in entities}
    while remaining:
        ready = [n for n in remaining if not (parents[n] - set(order))]
        chosen = ready[0] if ready else remaining[0]
        order.append(chosen)
        remaining.remove(chosen)

    statements: list[dict] = []
    for name in order:
        entity = entities[name]
        lines = []
        for attribute in entity["attributes"]:
            _, recognized = normalize_column_type(attribute["type_hint"])
            if not recognized:
                warnings.append(f"{name}.{attribute['name']}: unsupported type; created as TEXT.")
            not_null = "" if attribute.get("nullable", True) and attribute.get("key") != "primary" else " NOT NULL"
            lines.append(f"  {ident(attribute['name'])} {sql_type(attribute['type_hint'])}{not_null}")
        key = primary_key(name)
        if key:
            lines.append(f"  PRIMARY KEY ({', '.join(ident(c) for c in key)})")
        else:
            warnings.append(f"{name} has no primary key. Rows cannot be edited or deleted individually in the data "
                            "browser without one.")
        for attribute in entity["attributes"]:
            if attribute.get("key") == "unique":
                lines.append(f"  UNIQUE ({ident(attribute['name'])})")
        statements.append({
            "kind": "create_table", "target": f"{SANDBOX_SCHEMA}.{name}",
            "sql": f"CREATE TABLE {table_ref(name)} (\n" + ",\n".join(lines) + "\n)",
        })
    by_order = {name: index for index, name in enumerate(order)}
    for fk in sorted(foreign_keys, key=lambda f: (by_order[f["child"]], f["name"])):
        statements.append({
            "kind": "add_foreign_key", "target": f"{SANDBOX_SCHEMA}.{fk['child']}",
            "sql": (f"ALTER TABLE {table_ref(fk['child'])}\n  ADD CONSTRAINT {ident(fk['name'])} FOREIGN KEY "
                    f"({ident(fk['column'])}) REFERENCES {table_ref(fk['parent'])} ({ident(fk['parent_column'])})"),
        })

    deduped: list[str] = []
    for warning in warnings:
        if warning not in deduped:
            deduped.append(warning)
    return {
        "statements": statements,
        "tables": [f"{SANDBOX_SCHEMA}.{name}" for name in order],
        "foreign_keys": foreign_keys,
        "warnings": deduped,
        "ddl_sql": ";\n\n".join(s["sql"] for s in statements) + (";" if statements else ""),
    }


def structural_violations(statements: list[dict]) -> list[PolicyViolation]:
    """Independent parse-back check of the generated text: every statement must be
    exactly one CREATE TABLE or ALTER TABLE ... ADD CONSTRAINT targeting ``sandbox``."""
    violations: list[PolicyViolation] = []
    for index, statement in enumerate(statements, start=1):
        try:
            parsed = [p for p in parse(statement["sql"], read="postgres") if p is not None]
        except SqlglotError:
            violations.append(PolicyViolation("PARSE_ERROR", f"Statement {index}: generated DDL could not be parsed.",
                                              {"statement": index}))
            continue
        if len(parsed) != 1:
            violations.append(PolicyViolation("MULTIPLE_STATEMENTS",
                                              f"Statement {index}: expected exactly one statement.",
                                              {"statement": index}))
            continue
        root = parsed[0]
        table: exp.Expression | None = None
        if isinstance(root, exp.Create) and str(root.args.get("kind") or "").upper() == "TABLE" \
                and statement["kind"] == "create_table":
            table = root.this.this if isinstance(root.this, exp.Schema) else None
        elif isinstance(root, exp.Alter) and statement["kind"] == "add_foreign_key":
            actions = root.args.get("actions") or []
            if actions and all(isinstance(a, exp.AddConstraint) for a in actions):
                table = root.this
        if not isinstance(table, exp.Table) or table.db != SANDBOX_SCHEMA or table.catalog:
            violations.append(PolicyViolation(
                "DDL_OUTSIDE_SANDBOX",
                f"Statement {index}: only CREATE TABLE and ALTER TABLE ... ADD CONSTRAINT in schema "
                f"{SANDBOX_SCHEMA} may be generated.", {"statement": index}))
    return violations


def build_preview(proposal_id: str, body: dict, snapshot: SchemaSnapshotOut,
                  names_in_use: set[str] | None = None) -> dict:
    """``DdlPreview`` JSON. Executes nothing. ``names_in_use`` are sandbox table
    names already registered on this target by any workspace (table names are
    unique per target even though each workspace only sees its own tables)."""
    generated = generate(body)
    statements = generated["statements"]
    tables = generated["tables"]
    existing = {t.qualified_name for t in snapshot.tables() if t.schema_name == SANDBOX_SCHEMA}
    existing |= {f"{SANDBOX_SCHEMA}.{name}" for name in (names_in_use or set())}
    reason = f"A table with this name already exists in {SANDBOX_SCHEMA}."
    conflicts = [{"table": t, "reason": reason} for t in tables if t in existing]

    extra = structural_violations(statements)
    if statements:
        # Role is checked on approve; the preview validates structure with the approver's role.
        decision = validate_ddl([s["sql"] for s in statements], snapshot, "admin")
        checks = list(decision.checks)
        violations = list(decision.violations) + extra
    else:
        checks = [PolicyCheck("parse", False, "There is nothing to create: the proposal has no entities with columns.")]
        violations = [PolicyViolation("EMPTY_STATEMENT", "The proposal has no entities with columns.")]
    validation = {
        "status": "failed" if violations else "passed",
        "checks": [{"name": c.name, "passed": c.passed, "message": c.message} for c in checks],
        "violations": [{"code": v.code, "message": v.message, "detail": dict(v.detail)} for v in violations],
    }
    executable = bool(statements) and not violations and not conflicts

    fk_count = len(generated["foreign_keys"])
    if not tables:
        summary = "Nothing to create: the proposal has no entities with columns."
    else:
        summary = f"Creates {_plural(len(tables), 'table')}"
        if fk_count:
            summary += f" and {_plural(fk_count, 'foreign key')}"
        summary += f" in schema {SANDBOX_SCHEMA}. No existing objects are changed."
        if conflicts:
            summary += (f" {_plural(len(conflicts), 'table')} already exist{'s' if len(conflicts) == 1 else ''}, so "
                        "this cannot run until the entities are renamed.")

    risk_reasons = [f"New tables are created only in schema {SANDBOX_SCHEMA}; nothing in public is touched.",
                    "Runs in one transaction: either every statement succeeds or nothing is created."]
    if conflicts or violations:
        risk = "high"
        risk_reasons = (["A table name is already taken."] if conflicts else []) + \
                       (["The generated DDL did not pass validation."] if violations else [])
    elif generated["warnings"]:
        risk = "medium"
        risk_reasons.append("Review the warnings: some parts of the proposal were skipped or inferred.")
    else:
        risk = "low"

    ddl_sql = generated["ddl_sql"]
    return {
        "proposal_id": proposal_id,
        "target_schema": SANDBOX_SCHEMA,
        "dialect": "postgres",
        "ddl_sql": ddl_sql,
        "statements": statements,
        "tables": tables,
        "summary": summary,
        "validation": validation,
        "conflicts": conflicts,
        "warnings": generated["warnings"],
        "executable": executable,
        "confirmation_phrase": confirmation_phrase(len(tables)),
        "risk": risk,
        "risk_reasons": risk_reasons,
        "ddl_hash": ddl_hash(ddl_sql),
        "generated_at": iso(utcnow()),
    }

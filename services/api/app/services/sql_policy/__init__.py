"""SQL policy gate (plan 7.2 / 7.3, docs/API.md 3.6 and 4.6).

The gate decides from the SQLGlot AST, never from regular expressions on the
SQL text: it parses with the PostgreSQL dialect, requires exactly one statement,
classifies the statement and every nested construct, denies statement classes and
functions outside policy, denies system catalogs and foreign schemas, and resolves
every table and column against the current schema snapshot. Anything SQLGlot can
only represent as a generic ``Command``, or that the gate cannot classify, is
denied.

The gate never executes SQL and never raises for bad SQL: every outcome is a
``PolicyDecision``."""

from __future__ import annotations

import difflib
import logging
import re
from dataclasses import dataclass, field, replace
from typing import Literal

import sqlglot
from sqlglot import exp
from sqlglot.errors import OptimizeError, ParseError, SqlglotError, TokenError
from sqlglot.optimizer.qualify import qualify
from sqlglot.optimizer.scope import traverse_scope
from sqlglot.schema import MappingSchema

from app.core.config import get_settings
from app.core.errors import AppError, BadRequestError
from app.core.identifiers import ALLOWED_SCHEMAS, IDENTIFIER_RE, SANDBOX_SCHEMA
from app.schemas.schema import SchemaSnapshotOut, TableInfo
from app.services.audit import sql_hash
from app.services.sql_policy.functions import (
    DENIED_TYPE_NAMES,
    MAX_GENERATED_ROWS,
    MAX_REPEAT_COUNT,
    VOLATILE_FUNCTIONS,
    deny_reason,
    is_known_safe,
)

# SQLGlot logs a warning for every statement it falls back to parsing as a
# Command; those statements are denied below, the log line is noise.
logging.getLogger("sqlglot").setLevel(logging.ERROR)
_log = logging.getLogger(__name__)

DIALECT = "postgres"
PolicyMode = Literal["read_only", "read_write", "ddl_sandbox"]
ROLE_ORDER = {"viewer": 0, "editor": 1, "admin": 2, "owner": 3}
CHECK_NAMES = (
    "size_limit", "parse", "single_statement", "statement_type",
    "dangerous_constructs", "system_catalogs", "schema_grounding", "role_permission",
)
DML_TYPES = ("insert", "update", "delete")
DDL_TYPES = ("create", "alter")
_HIGH_RISK_TYPES = {"create", "alter", "drop", "truncate", "grant", "revoke", "copy", "call", "do"}
_SYSTEM_SCHEMAS = {"pg_catalog", "information_schema", "pg_toast"}
_ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")
_LEADING_NAME_RE = re.compile(r"^\s*([A-Za-z_][A-Za-z_0-9]*)")
_EXPLAIN_OPTIONS = {
    "analyze", "analyse", "verbose", "costs", "settings", "generic_plan", "buffers", "wal", "timing",
    "summary", "format", "memory", "serialize",
}
_COMMAND_TYPES = {
    "CALL": "call", "DO": "do", "SET": "set", "RESET": "set", "CREATE": "create", "ALTER": "alter",
    "DROP": "drop", "GRANT": "grant", "REVOKE": "revoke", "COPY": "copy", "TRUNCATE": "truncate",
    "EXPLAIN": "explain",
}
# First words of PostgreSQL commands. Text that parses as a bare expression and does not start
# with one of these is reported as a parse error (a typo), not as a forbidden statement.
_STATEMENT_KEYWORDS = frozenset(
    """
    ABORT ALTER ANALYSE ANALYZE BEGIN CALL CHECKPOINT CLOSE CLUSTER COMMENT COMMIT COPY CREATE DEALLOCATE
    DECLARE DELETE DISCARD DO DROP END EXECUTE EXPLAIN FETCH GRANT IMPORT INSERT LISTEN LOAD LOCK MERGE MOVE
    NOTIFY PREPARE REASSIGN REFRESH REINDEX RELEASE RESET REVOKE ROLLBACK SAVEPOINT SECURITY SELECT SET SHOW
    START TABLE TRUNCATE UNLISTEN UPDATE VACUUM VALUES WITH
    """.split()
)
_TYPE_LABELS = {
    "select": "SELECT", "explain": "EXPLAIN", "insert": "INSERT", "update": "UPDATE", "delete": "DELETE",
    "create": "CREATE", "alter": "ALTER", "drop": "DROP", "truncate": "TRUNCATE", "grant": "GRANT",
    "revoke": "REVOKE", "copy": "COPY", "call": "CALL", "do": "DO", "set": "SET/RESET",
}


# --------------------------------------------------------------------------- #
# Public types
# --------------------------------------------------------------------------- #

@dataclass(frozen=True)
class PolicyCheck:
    name: str
    passed: bool
    message: str

    def to_dict(self) -> dict:
        return {"name": self.name, "passed": self.passed, "message": self.message}


@dataclass(frozen=True)
class PolicyViolation:
    code: str
    message: str
    detail: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        return {"code": self.code, "message": self.message, "detail": dict(self.detail)}


@dataclass(frozen=True)
class PolicyDecision:
    status: Literal["allowed", "requires_approval", "denied"]
    statement_type: str
    risk: Literal["low", "medium", "high"]
    requires_approval: bool
    tables_used: list[str]
    columns_used: list[str]
    normalized_sql: str
    query_hash: str
    has_where: bool
    checks: list[PolicyCheck]
    violations: list[PolicyViolation]
    warnings: list[str]
    schema_version: int
    is_explain: bool = False
    explain_analyze: bool = False
    inner_sql: str | None = None

    @property
    def allowed(self) -> bool:
        return self.status == "allowed"

    @property
    def denied(self) -> bool:
        return self.status == "denied"

    def to_dict(self) -> dict:
        """Exact PolicyResult JSON (docs/API.md 3.6)."""
        return {
            "status": self.status,
            "statement_type": self.statement_type,
            "risk": self.risk,
            "requires_approval": self.requires_approval,
            "tables_used": list(self.tables_used),
            "columns_used": list(self.columns_used),
            "normalized_sql": self.normalized_sql,
            "query_hash": self.query_hash,
            "has_where": self.has_where,
            "checks": [c.to_dict() for c in self.checks],
            "violations": [v.to_dict() for v in self.violations],
            "warnings": list(self.warnings),
            "schema_version": self.schema_version,
        }

    def compact(self) -> dict:
        """Small form stored on runs and audit events."""
        return {
            "status": self.status,
            "statement_type": self.statement_type,
            "risk": self.risk,
            "violations": [v.code for v in self.violations],
        }

    def violation_codes(self) -> list[str]:
        return [v.code for v in self.violations]

    def first_message(self) -> str:
        return self.violations[0].message if self.violations else "The statement is not allowed."


@dataclass(frozen=True)
class DdlDecision:
    status: Literal["passed", "failed"]
    checks: list[PolicyCheck]
    violations: list[PolicyViolation]
    statements: list[PolicyDecision]

    def to_dict(self) -> dict:
        return {
            "status": self.status,
            "checks": [c.to_dict() for c in self.checks],
            "violations": [v.to_dict() for v in self.violations],
        }


def deny(decision: PolicyDecision, code: str, message: str, detail: dict | None = None,
         *, check: str = "statement_type") -> PolicyDecision:
    """A copy of ``decision`` that is denied for one more reason (used by callers
    that narrow the policy, for example /sql/execute refusing EXPLAIN)."""
    violation = PolicyViolation(code, message, dict(detail or {}))
    checks = [PolicyCheck(c.name, False, message) if c.name == check else c for c in decision.checks]
    if not any(c.name == check for c in checks):
        checks.append(PolicyCheck(check, False, message))
    return replace(
        decision, status="denied", requires_approval=False, checks=checks,
        violations=[*decision.violations, violation],
    )


# --------------------------------------------------------------------------- #
# Small helpers
# --------------------------------------------------------------------------- #

def _ident(node: exp.Expression | None) -> str:
    """Identifier text the way PostgreSQL folds it: unquoted -> lower case."""
    if node is None:
        return ""
    if isinstance(node, exp.Identifier):
        return node.this if node.args.get("quoted") else str(node.this).lower()
    return str(getattr(node, "name", "") or "").lower()


def _clean(message: str) -> str:
    return _ANSI_RE.sub("", str(message or "")).strip()


def _suggest(name: str, candidates: list[str], n: int = 3) -> list[str]:
    return difflib.get_close_matches((name or "").lower(), sorted(set(candidates)), n=n, cutoff=0.6)


def _dedupe(items: list[str]) -> list[str]:
    seen: dict[str, None] = {}
    for item in items:
        seen.setdefault(item, None)
    return list(seen)


class _Known:
    """Tables the statement may reference: the snapshot plus (DDL validation only)
    tables created by earlier statements of the same batch."""

    def __init__(self, snapshot: SchemaSnapshotOut, extra: dict[str, list[str]] | None = None):
        self.tables: dict[tuple[str, str], list[str]] = {}
        for table in snapshot.tables():
            if table.schema_name in ALLOWED_SCHEMAS:
                self.tables[(table.schema_name, table.name)] = table.column_names()
        for qualified_name, columns in (extra or {}).items():
            schema, _, name = qualified_name.partition(".")
            self.tables[(schema, name)] = list(columns)

    def resolve(self, schema: str | None, name: str) -> tuple[str, str] | None:
        if schema:
            return (schema, name) if (schema, name) in self.tables else None
        for candidate in ALLOWED_SCHEMAS:  # public first, then sandbox
            if (candidate, name) in self.tables:
                return (candidate, name)
        return None

    def columns(self, key: tuple[str, str]) -> list[str]:
        return self.tables.get(key, [])

    def names(self) -> list[str]:
        return [name for _, name in self.tables]

    def mapping(self) -> MappingSchema:
        nested: dict[str, dict[str, dict[str, str]]] = {}
        for (schema, name), columns in self.tables.items():
            nested.setdefault(schema, {})[name] = {column: "text" for column in columns}
        return MappingSchema(nested, dialect=DIALECT) if nested else MappingSchema(dialect=DIALECT)


class _Result:
    def __init__(self) -> None:
        self.checks: list[PolicyCheck] = []
        self.violations: list[PolicyViolation] = []
        self.warnings: list[str] = []
        self.statement_type = "unknown"
        self.tables: list[str] = []
        self.columns: list[str] = []
        self.normalized = ""
        self.has_where = False
        self.final_status: str | None = None

    def ok(self, name: str, message: str) -> None:
        self.checks.append(PolicyCheck(name, True, message))

    def fail(self, name: str, violations: list[PolicyViolation]) -> None:
        self.checks.append(PolicyCheck(name, False, violations[0].message))
        self.violations.extend(violations)


def _risk(statement_type: str, has_where: bool) -> str:
    if statement_type in ("select", "explain", "unknown"):
        return "low"
    if statement_type == "insert":
        return "medium"
    if statement_type in ("update", "delete"):
        return "medium" if has_where else "high"
    if statement_type in _HIGH_RISK_TYPES:
        return "high"
    return "medium"


def _finish(result: _Result, sql: str, snapshot: SchemaSnapshotOut, **extra: object) -> PolicyDecision:
    if result.violations:
        status = "denied"
    elif result.statement_type in DML_TYPES:
        status = "requires_approval"
    else:
        status = "allowed"
    return PolicyDecision(
        status=status,  # type: ignore[arg-type]
        statement_type=result.statement_type,
        risk=_risk(result.statement_type, result.has_where),  # type: ignore[arg-type]
        requires_approval=status == "requires_approval",
        tables_used=_dedupe(result.tables),
        columns_used=_dedupe(result.columns),
        normalized_sql=result.normalized,
        query_hash=sql_hash(sql if isinstance(sql, str) else ""),
        has_where=result.has_where,
        checks=list(result.checks),
        violations=list(result.violations),
        warnings=_dedupe(result.warnings),
        schema_version=int(snapshot.version),
        **extra,  # type: ignore[arg-type]
    )


# --------------------------------------------------------------------------- #
# Parsing
# --------------------------------------------------------------------------- #

def _parse_statements(text: str) -> tuple[list[exp.Expression], PolicyViolation | None]:
    try:
        trees = sqlglot.parse(text, read=DIALECT)
    except ParseError as exc:
        info = (exc.errors or [{}])[0]
        line, column = info.get("line"), info.get("col")
        near = (info.get("highlight") or "").strip()
        # The parser's own description names internal classes; it goes to the debug log, not to people.
        _log.debug("SQL parse error: %s", info.get("description"))
        where = f" near \"{near[:60]}\"" if near else ""
        position = f" (line {line}, column {column})" if line else ""
        return [], PolicyViolation(
            "PARSE_ERROR",
            f"QueryFlow couldn't read this SQL{where}{position}. Check for a typo, a missing word or a missing comma.",
            {"line": line, "column": column, "near": near[:120]},
        )
    except TokenError as exc:
        _log.debug("SQL token error: %s", _clean(str(exc))[:200])
        return [], PolicyViolation(
            "PARSE_ERROR",
            "QueryFlow couldn't read this SQL. Check for an unclosed quote or a stray character.",
            {"line": None, "column": None},
        )
    except RecursionError:
        return [], PolicyViolation(
            "PARSE_ERROR", "The SQL is nested too deeply to be analysed.", {"line": None, "column": None}
        )
    except (SqlglotError, ValueError, TypeError, AttributeError, KeyError, IndexError) as exc:
        _log.debug("SQL parse failure: %s", type(exc).__name__)
        return [], PolicyViolation(
            "PARSE_ERROR", "QueryFlow couldn't read this SQL. Check it for typos and try again.",
            {"line": None, "column": None},
        )
    statements = [t for t in trees if t is not None and not isinstance(t, exp.Semicolon)]
    return statements, None


def _split_explain(text: str) -> tuple[bool, bool, str, str | None]:
    """-> (is_explain, analyze, inner_sql, option_error). The first token is found
    with the SQLGlot tokenizer so leading comments cannot hide the keyword."""
    try:
        tokens = sqlglot.tokenize(text, read=DIALECT)
    except (SqlglotError, RecursionError, ValueError):
        return False, False, text, None
    if not tokens or tokens[0].text.upper() != "EXPLAIN":
        return False, False, text, None
    rest = text[tokens[0].end + 1:]
    analyze = False
    stripped = rest.lstrip()
    if stripped.startswith("("):
        close = stripped.find(")")
        if close < 0:
            return True, False, "", "The EXPLAIN option list is not closed."
        for part in stripped[1:close].split(","):
            words = part.split()
            if not words or len(words) > 2:
                return True, False, "", "The EXPLAIN option list is not valid."
            option = words[0].lower()
            if option not in _EXPLAIN_OPTIONS:
                return True, False, "", f"EXPLAIN option {words[0][:30]} is not supported."
            if option in ("analyze", "analyse"):
                value = words[1].lower() if len(words) == 2 else "true"
                analyze = analyze or value not in ("false", "off", "0")
        return True, analyze, stripped[close + 1:], None
    while True:
        match = re.match(r"(analyze|analyse|verbose)\b", stripped, re.IGNORECASE)
        if not match:
            break
        if match.group(1).lower() != "verbose":
            analyze = True
        stripped = stripped[match.end():].lstrip()
    return True, analyze, stripped, None


def _classify(root: exp.Expression) -> str:
    if isinstance(root, (exp.Select, exp.SetOperation)):
        return "select"
    if isinstance(root, exp.Subquery) and isinstance(root.unnest(), (exp.Select, exp.SetOperation)):
        return "select"
    if isinstance(root, exp.Insert):
        return "insert"
    if isinstance(root, exp.Update):
        return "update"
    if isinstance(root, exp.Delete):
        return "delete"
    if isinstance(root, exp.Create):
        return "create"
    if isinstance(root, exp.Alter):
        return "alter"
    if isinstance(root, exp.Drop):
        return "drop"
    if isinstance(root, exp.TruncateTable):
        return "truncate"
    if isinstance(root, exp.Grant):
        return "grant"
    if isinstance(root, exp.Revoke):
        return "revoke"
    if isinstance(root, exp.Copy):
        return "copy"
    if isinstance(root, exp.Set):
        return "set"
    if isinstance(root, exp.Command):
        keyword = str(root.this or "").strip().upper().split(" ")[0] if root.this else ""
        return _COMMAND_TYPES.get(keyword, "other")
    return "other"


# --------------------------------------------------------------------------- #
# Checks on the tree
# --------------------------------------------------------------------------- #

def _function_names(node: exp.Func) -> set[str]:
    """Every name a function call can be known by: SQLGlot's name for the node and
    the name it renders as in PostgreSQL."""
    if isinstance(node, exp.Anonymous):
        return {_ident(node.this) if isinstance(node.this, exp.Identifier) else str(node.this or "").lower()}
    names = {node.sql_name().lower()}
    try:
        match = _LEADING_NAME_RE.match(node.sql(dialect=DIALECT))
    except (SqlglotError, ValueError, RecursionError):
        match = None
    if match:
        names.add(match.group(1).lower())
    return names


def _literal_number(node: exp.Expression | None) -> float | None:
    """Value of a plain (optionally signed / parenthesised) numeric literal, else None."""
    sign = 1.0
    while isinstance(node, (exp.Paren, exp.Neg)):
        if isinstance(node, exp.Neg):
            sign = -sign
        node = node.this
    if isinstance(node, exp.Literal) and not node.is_string:
        try:
            return sign * float(node.this)
        except (TypeError, ValueError):
            return None
    return None


def _size_violation(node: exp.Func, names: set[str]) -> tuple[str, str] | None:
    """Calls whose literal arguments alone would produce an enormous result."""
    if "generate_series" in names:
        args = [a for a in (node.args.get("start"), node.args.get("end"), node.args.get("step")) if a is not None]
        if isinstance(node, exp.Anonymous):
            args = list(node.expressions)
        numbers = [_literal_number(a) for a in args[:3]]
        if len(numbers) >= 2 and numbers[0] is not None and numbers[1] is not None:
            step = numbers[2] if len(numbers) == 3 else 1.0
            if step is not None and step != 0:
                rows = (numbers[1] - numbers[0]) / step + 1
                if rows > MAX_GENERATED_ROWS:
                    return ("generate_series",
                            f"generate_series() would produce more than {MAX_GENERATED_ROWS:,} rows; "
                            "use smaller bounds.")
    if "repeat" in names:
        count_node = node.args.get("times")
        if isinstance(node, exp.Anonymous) and len(node.expressions) >= 2:
            count_node = node.expressions[1]
        count = _literal_number(count_node)
        if count is not None and count > MAX_REPEAT_COUNT:
            return ("repeat", f"repeat() with a count above {MAX_REPEAT_COUNT:,} is not allowed.")
    return None


def _type_name(node: exp.Expression) -> str:
    """Bare lower-case name of a type node (``pg_catalog."RegClass"`` -> ``regclass``)."""
    if isinstance(node, exp.ObjectIdentifier):
        return str(getattr(node.this, "value", node.this) or "").lower()
    kind = node.args.get("kind")
    if kind is not None:
        last = kind.expression if isinstance(kind, exp.Dot) else kind
        return _ident(last).lower() if isinstance(last, exp.Identifier) else str(getattr(last, "name", "")).lower()
    return str(getattr(node.this, "value", node.this) or "").lower()


def _type_violations(root: exp.Expression) -> list[PolicyViolation]:
    """Object-identifier pseudo types (regclass, regrole, regnamespace, ...) turn
    OIDs into catalog object names and back, which is the same disclosure as the
    denied to_reg*() functions. They are denied wherever a type can appear."""
    found: dict[str, PolicyViolation] = {}
    for node in root.find_all(exp.ObjectIdentifier, exp.DataType):
        name = _type_name(node)
        if name in DENIED_TYPE_NAMES:
            found.setdefault(name, PolicyViolation(
                "DANGEROUS_FUNCTION",
                f"The type {name} is blocked: it resolves system catalog objects (roles, schemas, tables) by name.",
                {"function": name, "construct": "type_cast"},
            ))
    return list(found.values())


def _function_violations(root: exp.Expression) -> list[PolicyViolation]:
    found: dict[str, PolicyViolation] = {}

    def block(name: str, message: str) -> None:
        found.setdefault(name, PolicyViolation("DANGEROUS_FUNCTION", message, {"function": name}))

    for node in root.find_all(exp.Func):
        names = _function_names(node)
        if isinstance(node, exp.Anonymous):
            name = next(iter(names))
            reason = deny_reason(name)
            if reason:
                block(name, reason)
                continue
            if not is_known_safe(name):
                block(name, f"The function {name[:60]}() is not on the QueryFlow allow-list.")
                continue
        else:
            for name in names:
                reason = deny_reason(name)
                if reason:
                    block(name, reason)
        size = _size_violation(node, names)
        if size is not None:
            block(*size)
    return list(found.values())


def volatile_constructs(root: exp.Expression) -> list[str]:
    """Names of non-deterministic constructs in a statement (random(), TABLESAMPLE,
    ...). A mutation that uses one can select different rows each time it is
    evaluated, so a preview of it does not describe what will run."""
    found: dict[str, None] = {}
    for node in root.find_all(exp.Func):
        names = _function_names(node) & VOLATILE_FUNCTIONS
        if names:  # SQLGlot's own name and the PostgreSQL name can both match; show the PostgreSQL one
            found.setdefault(f"{max(names, key=len)}()", None)
    if root.find(exp.TableSample) is not None:
        found.setdefault("TABLESAMPLE", None)
    return list(found)


def _construct_violations(root: exp.Expression) -> list[PolicyViolation]:
    violations: list[PolicyViolation] = []
    seen: set[str] = set()

    def add(code: str, message: str, detail: dict | None = None) -> None:
        if code + message not in seen:
            seen.add(code + message)
            violations.append(PolicyViolation(code, message, detail or {}))

    for node in root.walk():
        if node is root:
            continue
        if isinstance(node, (exp.Insert, exp.Update, exp.Delete, exp.Merge)):
            kind = type(node).__name__.lower()
            add("STATEMENT_NOT_ALLOWED",
                "Data-modifying statements inside a query (CTE or subquery) are not allowed.",
                {"statement_type": kind, "construct": "nested_dml"})
        elif isinstance(node, (exp.Command, exp.Copy, exp.Create, exp.Drop, exp.Alter, exp.Set, exp.Grant,
                               exp.TruncateTable)):
            add("STATEMENT_NOT_ALLOWED", "A nested utility statement is not allowed.",
                {"statement_type": type(node).__name__.lower(), "construct": "nested_statement"})
        elif isinstance(node, exp.Into):
            add("SELECT_INTO_NOT_ALLOWED", "SELECT ... INTO creates a table and is not allowed.")
        elif isinstance(node, exp.Lock):
            add("LOCKING_CLAUSE_NOT_ALLOWED", "Row-locking clauses (FOR UPDATE / FOR SHARE) are not allowed.")
    violations.extend(_function_violations(root))
    violations.extend(_type_violations(root))
    return violations


def _real_tables(root: exp.Expression) -> list[exp.Table]:
    return [t for t in root.find_all(exp.Table) if isinstance(t.this, exp.Identifier)]


def _catalog_violations(root: exp.Expression) -> tuple[list[PolicyViolation], set[int]]:
    violations: list[PolicyViolation] = []
    flagged: set[int] = set()
    seen: set[str] = set()

    def add(node: exp.Expression | None, code: str, message: str, obj: str) -> None:
        if node is not None:
            flagged.add(id(node))
        if obj not in seen:
            seen.add(obj)
            violations.append(PolicyViolation(code, message, {"object": obj}))

    for table in _real_tables(root):
        name = _ident(table.this)
        schema = _ident(table.args.get("db")) if table.args.get("db") else ""
        label = f"{schema}.{name}" if schema else name
        if table.args.get("catalog"):
            add(table, "SCHEMA_NOT_ALLOWED",
                "Cross-database references are not allowed; use schema.table.", table.sql(dialect=DIALECT)[:120])
        elif schema.lower() in _SYSTEM_SCHEMAS or schema.lower().startswith("pg_"):
            add(table, "SYSTEM_CATALOG_ACCESS", f"System catalog {label} cannot be queried.", label)
        elif name.lower().startswith("pg_"):
            add(table, "SYSTEM_CATALOG_ACCESS", f"System object {label} cannot be queried.", label)
        elif schema and schema not in ALLOWED_SCHEMAS:
            add(table, "SCHEMA_NOT_ALLOWED",
                f"Schema {schema} is not available. Only {' and '.join(ALLOWED_SCHEMAS)} can be used.", label)
    for cte in root.find_all(exp.CTE):
        alias = (cte.alias or "").lower()
        if alias.startswith("pg_") or alias in _SYSTEM_SCHEMAS:
            add(None, "SYSTEM_CATALOG_ACCESS", f"The name {alias} is reserved for system objects.", alias)
    return violations, flagged


def _ground_tables(root: exp.Expression, known: _Known, flagged: set[int],
                   result: _Result) -> list[PolicyViolation]:
    """Resolves every table reference; sets the schema on resolved tables so later
    column resolution is unambiguous. Returns UNKNOWN_TABLE violations."""
    cte_names = {(cte.alias or "").lower() for cte in root.find_all(exp.CTE)}
    violations: list[PolicyViolation] = []
    missing: set[str] = set()
    for table in _real_tables(root):
        if id(table) in flagged:
            continue
        name = _ident(table.this)
        schema = _ident(table.args.get("db")) if table.args.get("db") else None
        if schema is None and name.lower() in cte_names:
            continue  # reference to a CTE of this statement; scope is verified by column resolution
        key = known.resolve(schema, name)
        label = f"{schema}.{name}" if schema else name
        if key is None:
            if label not in missing:
                missing.add(label)
                violations.append(PolicyViolation(
                    "UNKNOWN_TABLE", f"Table {label} does not exist in the current schema.",
                    {"table": label, "suggestions": _suggest(name, known.names())},
                ))
            continue
        result.tables.append(f"{key[0]}.{key[1]}")
        if schema is None:
            table.set("db", exp.to_identifier(key[0]))
    return violations


def _column_violation(message: str, tables: list[str], known: _Known) -> PolicyViolation:
    text = _clean(message)
    candidates: dict[str, list[str]] = {}
    for qualified_name in tables:
        schema, _, name = qualified_name.partition(".")
        for column in known.columns((schema, name)):
            candidates.setdefault(column, []).append(qualified_name)
    match = re.search(r"Column '?\"?([^'\"]+)\"?'? could not be resolved(?: for table: '?\"?([^'\"]+)\"?'?)?", text)
    column = table = None
    if match:
        column, table = match.group(1), match.group(2)
    else:
        match = re.search(r"Unknown column: \"?([^\"\s]+)\"?", text)
        if match:
            column = match.group(1)
        else:
            match = re.search(r"Cannot automatically join: \"?([^\"\s]+)\"?", text)
            if match:
                column = match.group(1)
    if column is None:
        match = re.search(r"Unknown table: \"?([^\"\s]+)\"?", text)
        if match:
            name = match.group(1)
            return PolicyViolation(
                "UNKNOWN_TABLE", f"Table or alias {name} is not available at that point of the query.",
                {"table": name, "suggestions": _suggest(name, known.names())},
            )
        return PolicyViolation(
            "UNKNOWN_COLUMN", "Not every column reference could be verified against the schema: "
            + text.split(". Line")[0][:200],
            {"column": None, "table": None, "suggestions": []},
        )
    owners = candidates.get(column) or candidates.get(column.lower()) or []
    if table is None and len(owners) > 1:
        return PolicyViolation(
            "AMBIGUOUS_COLUMN",
            f"Column {column} exists in more than one table ({', '.join(owners)}); qualify it with a table name.",
            {"column": column, "tables": owners},
        )
    where = f" in {table}" if table else (f" in {', '.join(tables)}" if tables else "")
    return PolicyViolation(
        "UNKNOWN_COLUMN", f"Column {column} does not exist{where}.",
        {"column": column, "table": table, "suggestions": _suggest(column, list(candidates))},
    )


def _qualify_tree(tree: exp.Expression, known: _Known, result: _Result) -> PolicyViolation | None:
    """Resolves every column of a query (aliases, CTEs, subqueries, stars) against
    the schema. Works on a copy; fails closed on any optimizer error."""
    try:
        qualified = qualify(
            tree.copy(), schema=known.mapping(), dialect=DIALECT, validate_qualify_columns=True,
            quote_identifiers=False, identify=False,
        )
        for scope in traverse_scope(qualified):
            for column in scope.columns:
                source = None
                current = scope
                while current is not None and source is None:
                    source = current.sources.get(column.table)
                    current = current.parent
                if isinstance(source, exp.Table) and source.db and isinstance(source.this, exp.Identifier):
                    if column.name and column.name != "*":
                        result.columns.append(f"{source.db}.{source.name}.{column.name}")
    except OptimizeError as exc:
        return _column_violation(str(exc), _dedupe(result.tables), known)
    except RecursionError:
        return PolicyViolation("UNKNOWN_COLUMN", "The query is nested too deeply to verify its columns.",
                               {"column": None, "table": None, "suggestions": []})
    except (SqlglotError, ValueError, TypeError, AttributeError, KeyError, IndexError) as exc:
        return PolicyViolation(
            "UNKNOWN_COLUMN",
            f"The column references of this statement could not be verified ({type(exc).__name__}).",
            {"column": None, "table": None, "suggestions": []},
        )
    return None


def _qualify_sql(sql_text: str, known: _Known, result: _Result) -> PolicyViolation | None:
    try:
        tree = sqlglot.parse_one(sql_text, read=DIALECT)
    except (SqlglotError, RecursionError, ValueError) as exc:
        return PolicyViolation(
            "UNKNOWN_COLUMN", f"The statement could not be analysed for column references ({type(exc).__name__}).",
            {"column": None, "table": None, "suggestions": []},
        )
    return _qualify_tree(tree, known, result)


def _target_key(table: exp.Expression | None, known: _Known) -> tuple[str, str] | None:
    if not isinstance(table, exp.Table) or not isinstance(table.this, exp.Identifier):
        return None
    schema = _ident(table.args.get("db")) if table.args.get("db") else None
    return known.resolve(schema, _ident(table.this))


def _check_target_columns(names: list[str], key: tuple[str, str], known: _Known,
                          result: _Result) -> list[PolicyViolation]:
    violations = []
    columns = known.columns(key)
    label = f"{key[0]}.{key[1]}"
    for name in names:
        if name in columns:
            result.columns.append(f"{label}.{name}")
        else:
            violations.append(PolicyViolation(
                "UNKNOWN_COLUMN", f"Column {name} does not exist in {label}.",
                {"column": name, "table": label, "suggestions": _suggest(name, columns)},
            ))
    return violations


def _sql(node: exp.Expression) -> str:
    return node.sql(dialect=DIALECT)


def _ground_dml(root: exp.Expression, known: _Known, result: _Result) -> list[PolicyViolation]:
    """Column grounding for INSERT / UPDATE / DELETE. SQLGlot's optimizer only
    validates queries, so each expression of the statement is checked through an
    equivalent SELECT over the same sources."""
    violations: list[PolicyViolation] = []
    with_node = root.args.get("with_")
    prefix = (_sql(with_node) + " ") if with_node is not None else ""
    returning = root.args.get("returning")
    returning_sql = [_sql(e) for e in returning.expressions] if returning is not None else []

    def check(select_sql: str) -> None:
        violation = _qualify_sql(prefix + select_sql, known, result)
        if violation is not None and violation.message not in {v.message for v in violations}:
            violations.append(violation)

    if isinstance(root, exp.Insert):
        target = root.this.this if isinstance(root.this, exp.Schema) else root.this
        key = _target_key(target, known)
        if key is None:
            return [PolicyViolation("UNKNOWN_TABLE", "The INSERT target could not be resolved.",
                                    {"table": None, "suggestions": []})]
        if isinstance(root.this, exp.Schema):
            violations.extend(_check_target_columns([_ident(c) for c in root.this.expressions], key, known, result))
        source = root.args.get("expression")
        if isinstance(source, exp.Values):
            cells = [cell for row in source.expressions for cell in (row.expressions if isinstance(row, exp.Tuple)
                                                                     else [row])]
            cells = [c for c in cells if not (isinstance(c, exp.Var) and c.name.upper() == "DEFAULT")]
            for start in range(0, len(cells), 200):
                check("SELECT " + ", ".join(_sql(c) for c in cells[start:start + 200]))
        elif source is not None:
            check(_sql(source))
        target_sql = _sql(target)
        conflict = root.args.get("conflict")
        if conflict is not None:
            keys = []
            for item in conflict.args.get("conflict_keys") or []:
                column = item.this if isinstance(item, exp.Ordered) else item
                if isinstance(column, (exp.Column, exp.Identifier)):
                    keys.append(_ident(column.this if isinstance(column, exp.Column) else column))
            violations.extend(_check_target_columns(keys, key, known, result))
            assignments = conflict.args.get("expressions") or []
            targets, values = _assignments(assignments, violations)
            violations.extend(_check_target_columns(targets, key, known, result))
            where = conflict.args.get("where")
            if values or where is not None:
                plain = exp.Table(this=exp.to_identifier(key[1]), db=exp.to_identifier(key[0]))
                check("SELECT " + (", ".join(values) or "1") + f" FROM {target_sql}, {_sql(plain)} AS excluded"
                      + (" " + _sql(where) if where is not None else ""))
        if returning_sql:
            check("SELECT " + ", ".join(returning_sql) + f" FROM {target_sql}")
        return violations

    target = root.this
    key = _target_key(target, known)
    if key is None:
        return [PolicyViolation("UNKNOWN_TABLE", "The target table could not be resolved.",
                                {"table": None, "suggestions": []})]
    sources = [_sql(target)]
    values: list[str] = []
    if isinstance(root, exp.Update):
        targets, values = _assignments(root.expressions, violations)
        violations.extend(_check_target_columns(targets, key, known, result))
        from_node = root.args.get("from_")
        if from_node is not None:
            sources.append(_sql(from_node)[len("FROM "):])
    else:
        for item in root.args.get("using") or []:
            sources.append(_sql(item))
    where = root.args.get("where")
    select_list = ", ".join(values + returning_sql) or "1"
    check(f"SELECT {select_list} FROM {', '.join(sources)}" + (" " + _sql(where) if where is not None else ""))
    return violations


def _assignments(items: list[exp.Expression], violations: list[PolicyViolation]) -> tuple[list[str], list[str]]:
    """SET a = x, (b, c) = (y, z) -> (target column names, value expression SQL)."""
    targets: list[str] = []
    values: list[str] = []
    for item in items:
        left = item.this if isinstance(item, exp.EQ) else None
        columns = left.expressions if isinstance(left, exp.Tuple) else [left]
        if not isinstance(item, exp.EQ) or not all(isinstance(c, exp.Column) for c in columns):
            violations.append(PolicyViolation(
                "UNKNOWN_COLUMN", "The SET clause could not be verified against the schema.",
                {"column": None, "table": None, "suggestions": []},
            ))
            continue
        targets.extend(_ident(c.this) for c in columns)
        right = item.expression
        if isinstance(right, exp.Tuple):
            values.extend(_sql(e) for e in right.expressions)
        elif not (isinstance(right, exp.Var) and right.name.upper() == "DEFAULT"):
            values.append(_sql(right))
    return targets, values


def _trivial_where(where: exp.Expression | None) -> bool:
    if where is None:
        return True
    condition = where.this
    while isinstance(condition, exp.Paren):
        condition = condition.this
    if isinstance(condition, exp.Boolean):
        return bool(condition.this)
    if isinstance(condition, exp.EQ) and isinstance(condition.this, exp.Literal) \
            and isinstance(condition.expression, exp.Literal):
        return condition.this == condition.expression
    return False


# --------------------------------------------------------------------------- #
# DDL (mode="ddl_sandbox")
# --------------------------------------------------------------------------- #

_ALLOWED_COLUMN_CONSTRAINTS = (
    exp.PrimaryKeyColumnConstraint, exp.NotNullColumnConstraint, exp.UniqueColumnConstraint,
    exp.DefaultColumnConstraint, exp.CheckColumnConstraint, exp.GeneratedAsIdentityColumnConstraint,
    exp.Reference,
)
_ALLOWED_TABLE_ELEMENTS = (
    exp.ColumnDef, exp.Constraint, exp.PrimaryKey, exp.UniqueColumnConstraint, exp.ForeignKey,
    exp.CheckColumnConstraint,
)


def _outside(message: str, detail: dict | None = None) -> PolicyViolation:
    return PolicyViolation("DDL_OUTSIDE_SANDBOX", message, detail or {})


def _safe_name(node: exp.Expression | None) -> str | None:
    name = _ident(node)
    return name if IDENTIFIER_RE.match(name) and not name.startswith("pg_") else None


def _sandbox_target(table: exp.Expression | None) -> tuple[str | None, PolicyViolation | None]:
    if not isinstance(table, exp.Table) or not isinstance(table.this, exp.Identifier):
        return None, _outside("The DDL target must be a table in schema sandbox.")
    schema = _ident(table.args.get("db")) if table.args.get("db") else ""
    if table.args.get("catalog") or schema != SANDBOX_SCHEMA:
        return None, _outside(
            f"DDL is only allowed in schema {SANDBOX_SCHEMA}; write the target as {SANDBOX_SCHEMA}.<table>.",
            {"schema": schema or None},
        )
    name = _safe_name(table.this)
    if name is None:
        return None, _outside("Table names must be lower snake case (a-z, 0-9, _) and at most 63 characters.")
    return name, None


def _check_reference(reference: exp.Expression, known: _Known, created: dict[str, list[str]],
                     violations: list[PolicyViolation]) -> None:
    schema_node = reference.this
    table = schema_node.this if isinstance(schema_node, exp.Schema) else schema_node
    name, violation = _sandbox_target(table)
    if violation is not None:
        violations.append(_outside("Foreign keys may only reference tables in schema sandbox."))
        return
    columns = created.get(f"{SANDBOX_SCHEMA}.{name}") or known.columns((SANDBOX_SCHEMA, name or ""))
    if not columns:
        violations.append(PolicyViolation(
            "UNKNOWN_TABLE", f"Referenced table {SANDBOX_SCHEMA}.{name} does not exist.",
            {"table": f"{SANDBOX_SCHEMA}.{name}", "suggestions": []},
        ))
        return
    if isinstance(schema_node, exp.Schema):
        for column in schema_node.expressions:
            if _ident(column) not in columns:
                violations.append(PolicyViolation(
                    "UNKNOWN_COLUMN", f"Referenced column {_ident(column)} does not exist in {SANDBOX_SCHEMA}.{name}.",
                    {"column": _ident(column), "table": f"{SANDBOX_SCHEMA}.{name}", "suggestions": []},
                ))


def _check_constraint(node: exp.Expression, own_columns: list[str], label: str, known: _Known,
                      created: dict[str, list[str]], violations: list[PolicyViolation]) -> None:
    items = node.expressions if isinstance(node, exp.Constraint) else [node]
    for item in items:
        local: list[exp.Expression] = []
        if isinstance(item, exp.ForeignKey):
            local = list(item.expressions)
            reference = item.args.get("reference")
            if reference is None:
                violations.append(_outside("A foreign key needs a REFERENCES clause."))
            else:
                _check_reference(reference, known, created, violations)
        elif isinstance(item, exp.PrimaryKey):
            local = [e.this if isinstance(e, exp.Ordered) else e for e in item.expressions]
        elif isinstance(item, exp.UniqueColumnConstraint):
            local = list(item.this.expressions) if isinstance(item.this, exp.Schema) else []
        elif isinstance(item, exp.CheckColumnConstraint):
            local = [c.this for c in item.find_all(exp.Column)]
        else:
            violations.append(_outside(f"Constraint type {type(item).__name__} is not allowed."))
            continue
        for column in local:
            name = _ident(column.this if isinstance(column, exp.Column) else column)
            if name not in own_columns:
                violations.append(PolicyViolation(
                    "UNKNOWN_COLUMN", f"Column {name} does not exist in {label}.",
                    {"column": name, "table": label, "suggestions": _suggest(name, own_columns)},
                ))


def _check_ddl(root: exp.Expression, known: _Known, result: _Result,
               created: dict[str, list[str]]) -> list[PolicyViolation]:
    violations: list[PolicyViolation] = []
    if any(isinstance(n, (exp.Select, exp.SetOperation, exp.Subquery)) for n in root.walk()):
        return [_outside("DDL that contains a query (for example CREATE TABLE AS) is not allowed.")]

    if isinstance(root, exp.Create):
        kind = str(root.args.get("kind") or "").upper()
        if root.args.get("properties") is not None or root.args.get("replace") or root.args.get("clone"):
            return [_outside("Table options (TEMPORARY, UNLOGGED, INHERITS, PARTITION, WITH, ...) are not allowed.")]
        if kind == "TABLE":
            schema_node = root.this
            if not isinstance(schema_node, exp.Schema) or root.args.get("expression") is not None:
                return [_outside("Only CREATE TABLE with an explicit column list is allowed.")]
            name, violation = _sandbox_target(schema_node.this)
            if violation is not None:
                return [violation]
            label = f"{SANDBOX_SCHEMA}.{name}"
            result.tables.append(label)
            columns: list[str] = []
            for element in schema_node.expressions:
                if not isinstance(element, _ALLOWED_TABLE_ELEMENTS):
                    violations.append(_outside(f"Table element {type(element).__name__} is not allowed."))
                    continue
                if isinstance(element, exp.ColumnDef):
                    column = _safe_name(element.this)
                    if column is None:
                        violations.append(_outside("Column names must be lower snake case (a-z, 0-9, _)."))
                        continue
                    if column in columns:
                        violations.append(_outside(f"Column {column} is defined more than once."))
                    columns.append(column)
                    if not isinstance(element.args.get("kind"), exp.DataType):
                        violations.append(_outside(f"Column {column} needs a data type."))
            if not columns:
                violations.append(_outside("A table needs at least one column."))
            created_now = {**created, label: columns}
            for element in schema_node.expressions:
                if isinstance(element, exp.ColumnDef):
                    for constraint in element.args.get("constraints") or []:
                        kind_node = constraint.args.get("kind")
                        if not isinstance(kind_node, _ALLOWED_COLUMN_CONSTRAINTS):
                            violations.append(_outside(
                                f"Column constraint {type(kind_node).__name__} is not allowed."))
                        elif isinstance(kind_node, exp.Reference):
                            _check_reference(kind_node, known, created_now, violations)
                elif isinstance(element, _ALLOWED_TABLE_ELEMENTS):
                    _check_constraint(element, columns, label, known, created_now, violations)
            result.columns.extend(f"{label}.{c}" for c in columns)
            if not violations:
                created[label] = columns
            return violations
        if kind == "INDEX":
            index = root.this
            table = index.args.get("table") if isinstance(index, exp.Index) else None
            name, violation = _sandbox_target(table)
            if violation is not None:
                return [violation]
            label = f"{SANDBOX_SCHEMA}.{name}"
            own = created.get(label) or known.columns((SANDBOX_SCHEMA, name or ""))
            if not own:
                return [PolicyViolation("UNKNOWN_TABLE", f"Table {label} does not exist.",
                                        {"table": label, "suggestions": []})]
            result.tables.append(label)
            if isinstance(index.this, exp.Identifier) and _safe_name(index.this) is None:
                violations.append(_outside("Index names must be lower snake case (a-z, 0-9, _)."))
            for column in root.find_all(exp.Column):
                if _ident(column.this) not in own:
                    violations.append(PolicyViolation(
                        "UNKNOWN_COLUMN", f"Column {_ident(column.this)} does not exist in {label}.",
                        {"column": _ident(column.this), "table": label, "suggestions": _suggest(column.name, own)},
                    ))
            return violations
        return [_outside(f"CREATE {kind or 'object'} is not allowed; only tables and indexes in sandbox.",
                         {"kind": kind.lower()})]

    if isinstance(root, exp.Alter):
        if str(root.args.get("kind") or "").upper() != "TABLE":
            return [_outside("Only ALTER TABLE ... ADD CONSTRAINT is allowed.")]
        name, violation = _sandbox_target(root.this)
        if violation is not None:
            return [violation]
        label = f"{SANDBOX_SCHEMA}.{name}"
        own = created.get(label) or known.columns((SANDBOX_SCHEMA, name or ""))
        if not own:
            return [PolicyViolation("UNKNOWN_TABLE", f"Table {label} does not exist.",
                                    {"table": label, "suggestions": []})]
        result.tables.append(label)
        actions = root.args.get("actions") or []
        if not actions or not all(isinstance(a, exp.AddConstraint) for a in actions):
            return [_outside("Only ALTER TABLE ... ADD CONSTRAINT is allowed.")]
        for action in actions:
            for constraint in action.expressions:
                _check_constraint(constraint, own, label, known, created, violations)
        return violations
    return [_outside("Only CREATE TABLE, CREATE INDEX and ALTER TABLE ... ADD CONSTRAINT are allowed.")]


# --------------------------------------------------------------------------- #
# The gate
# --------------------------------------------------------------------------- #

def _analyze(text: str, known: _Known, mode: str, role: str, max_chars: int,
             created: dict[str, list[str]] | None = None) -> _Result:
    result = _Result()
    settings = get_settings()

    # 1. size
    if len(text) > max_chars:
        result.fail("size_limit", [PolicyViolation(
            "QUERY_TOO_LARGE", f"The SQL text is {len(text)} characters; the limit is {max_chars}.",
            {"limit": max_chars, "length": len(text)},
        )])
        return result
    result.ok("size_limit", "Query length is within the limit.")

    # 2. parse
    if "\x00" in text:
        result.fail("parse", [PolicyViolation("PARSE_ERROR", "The SQL contains a NUL character.",
                                              {"line": None, "column": None})])
        return result
    statements, parse_violation = _parse_statements(text)
    if parse_violation is not None:
        result.fail("parse", [parse_violation])
        return result
    result.ok("parse", "Parsed as PostgreSQL.")

    # 3. exactly one statement
    if not statements:
        result.fail("single_statement", [PolicyViolation("EMPTY_STATEMENT", "There is no SQL statement to run.")])
        return result
    if len(statements) > 1:
        result.fail("single_statement", [PolicyViolation(
            "MULTIPLE_STATEMENTS",
            f"Exactly one statement is allowed per request; {len(statements)} were found.",
            {"count": len(statements)},
        )])
        return result
    result.ok("single_statement", "Exactly one statement.")

    root = statements[0]
    first_word, line, column = "", 1, 1
    if isinstance(root, (exp.Condition, exp.Alias)) and not isinstance(root, (exp.Query, exp.Subquery)):
        try:
            first = sqlglot.tokenize(text, read=DIALECT)[0]
            first_word, line, column = first.text, first.line, first.col - len(first.text) + 1
        except (SqlglotError, IndexError, ValueError, RecursionError):
            first_word = "?"
    if first_word and first_word.upper() not in _STATEMENT_KEYWORDS:
        # SQLGlot parsed a bare expression ("SELEC * FRM students" is the alias expression
        # ``SELEC * FRM AS students``) and the text does not start with a SQL command: it is
        # not a statement, most often a typo. Real commands SQLGlot has no node for
        # (CHECKPOINT, CLUSTER, ...) keep falling through to STATEMENT_NOT_ALLOWED below.
        result.checks.pop()  # single_statement
        result.checks.pop()  # parse
        near = "" if first_word == "?" else first_word
        result.fail("parse", [PolicyViolation(
            "PARSE_ERROR",
            "This is not a complete SQL statement"
            + (f': it starts with "{near[:40]}", which is not a SQL command' if near else "")
            + f" (line {line}, column {max(1, column)}). Statements start with a keyword such as SELECT.",
            {"line": line, "column": max(1, column), "near": near[:120]},
        )])
        return result
    statement_type = _classify(root)
    result.statement_type = statement_type
    try:
        result.normalized = root.sql(dialect=DIALECT)
    except (SqlglotError, ValueError, RecursionError):
        result.normalized = ""
    if isinstance(root, exp.Subquery):
        root = root.unnest()
    work = root.copy()
    where_node = work.args.get("where")
    result.has_where = where_node is not None
    label = _TYPE_LABELS.get(statement_type, "This kind of")

    def best_effort_tables() -> None:
        scratch = _Result()
        try:
            _ground_tables(work, known, set(), scratch)
        except (SqlglotError, ValueError, AttributeError, RecursionError):
            return
        result.tables.extend(scratch.tables)

    # 4. statement class
    type_violation: PolicyViolation | None = None
    if statement_type == "select":
        if mode == "ddl_sandbox":
            type_violation = PolicyViolation(
                "STATEMENT_NOT_ALLOWED", "Only sandbox DDL is accepted here.", {"statement_type": statement_type})
    elif statement_type in DML_TYPES:
        if mode == "ddl_sandbox":
            type_violation = PolicyViolation(
                "STATEMENT_NOT_ALLOWED", "Only sandbox DDL is accepted here.", {"statement_type": statement_type})
        elif statement_type in ("update", "delete") and _trivial_where(where_node):
            type_violation = PolicyViolation(
                "MISSING_WHERE",
                f"{label} without a WHERE condition would change every row and is blocked."
                if where_node is None else
                f"{label} with a WHERE condition that is always true would change every row and is blocked.",
                {"statement_type": statement_type},
            )
        elif mode == "read_only":
            type_violation = PolicyViolation(
                "MUTATION_NOT_ALLOWED_IN_READ_ONLY",
                f"{label} changes data. It cannot run directly; request it through the approval flow.",
                {"statement_type": statement_type},
            )
    elif statement_type in DDL_TYPES and not isinstance(root, exp.Command):
        if mode != "ddl_sandbox":
            type_violation = PolicyViolation(
                "DDL_NOT_ALLOWED_HERE",
                f"{label} statements cannot be run from the editor. Schema changes go through a reviewed "
                f"proposal into the {SANDBOX_SCHEMA} schema.",
                {"statement_type": statement_type},
            )
    else:
        if statement_type == "other":
            message = "This kind of statement is not allowed in QueryFlow."
        else:
            message = f"{label} statements are not allowed in QueryFlow."
        type_violation = PolicyViolation("STATEMENT_NOT_ALLOWED", message, {"statement_type": statement_type})
    if type_violation is not None:
        result.fail("statement_type", [type_violation])
        best_effort_tables()
        return result
    if statement_type == "select":
        result.ok("statement_type", "SELECT is allowed.")
    elif statement_type in DML_TYPES:
        result.ok("statement_type", f"{label} is allowed only after review and approval.")
    else:
        result.ok("statement_type", f"{label} is allowed in the {SANDBOX_SCHEMA} schema after approval.")

    # 5. dangerous constructs
    constructs = _construct_violations(work)
    if constructs:
        result.fail("dangerous_constructs", constructs)
    else:
        result.ok("dangerous_constructs", "No blocked functions or clauses.")

    # 6. system catalogs and schemas
    if statement_type in DDL_TYPES:
        catalog_violations, flagged = [], set()
        result.ok("system_catalogs", "No system catalog access.")
    else:
        catalog_violations, flagged = _catalog_violations(work)
        if catalog_violations:
            result.fail("system_catalogs", catalog_violations)
        else:
            result.ok("system_catalogs", "No system catalog access.")

    # 7. schema grounding
    if statement_type in DDL_TYPES:
        grounding = _check_ddl(work, known, result, created if created is not None else {})
    else:
        grounding = _ground_tables(work, known, flagged, result)
        if not grounding and not catalog_violations:
            if statement_type == "select":
                violation = _qualify_tree(work, known, result)
                grounding = [violation] if violation is not None else []
            else:
                grounding = _ground_dml(work, known, result)
    if grounding:
        result.fail("schema_grounding", grounding)
    elif catalog_violations:
        result.checks.append(PolicyCheck(
            "schema_grounding", False, "Not verified: the statement references objects outside the schema."))
    else:
        tables, columns = len(_dedupe(result.tables)), len(_dedupe(result.columns))
        result.ok(
            "schema_grounding",
            f"All {tables} table{'s' if tables != 1 else ''} and {columns} column{'s' if columns != 1 else ''} "
            f"exist in schema version {known_version(known)}.",
        )

    # 8. role capability
    required = "viewer"
    if statement_type in DML_TYPES:
        required = "editor"
    elif statement_type in DDL_TYPES:
        required = "admin"
    if ROLE_ORDER.get(role, -1) < ROLE_ORDER[required]:
        action = "request data changes" if required == "editor" else "run schema changes"
        result.fail("role_permission", [PolicyViolation(
            "ROLE_FORBIDDEN", f"Your role ({role}) may not {action}; the {required} role or higher is required.",
            {"required": required, "actual": role},
        )])
    elif statement_type == "select":
        result.ok("role_permission", "Your role may run read queries.")
    elif statement_type in DML_TYPES:
        result.ok("role_permission", "Your role may request data changes; an admin must approve them.")
    else:
        result.ok("role_permission", "Your role may approve sandbox schema changes.")

    # warnings (advisory only)
    if statement_type == "select":
        if work.args.get("limit") is None and work.args.get("fetch") is None:
            result.warnings.append(f"No LIMIT clause; results are capped at {settings.sql_max_rows} rows.")
        select = work if isinstance(work, exp.Select) else None
        if select is not None and any(
            isinstance(e, exp.Star) or (isinstance(e, exp.Column) and isinstance(e.this, exp.Star))
            for e in select.expressions
        ):
            result.warnings.append("SELECT * returns every column.")
    elif statement_type == "insert" and not isinstance(root.this, exp.Schema):
        result.warnings.append("INSERT without a column list depends on the table's column order.")
    return result


def known_version(known: _Known) -> int:
    return getattr(known, "version", 0)


def _known_for(snapshot: SchemaSnapshotOut, extra: dict[str, list[str]] | None = None) -> _Known:
    known = _Known(snapshot, extra)
    known.version = int(snapshot.version)  # type: ignore[attr-defined]
    return known


def validate_sql(sql: str, snapshot: SchemaSnapshotOut, mode: PolicyMode = "read_only",
                 role: str = "viewer") -> PolicyDecision:
    """Validates one statement against the policy matrix and the schema snapshot.

    Never raises for bad SQL: parse errors, multiple statements and oversize
    input are ``denied`` decisions. ``role`` is the caller's workspace role."""
    return _validate(sql, snapshot, mode, role, _known_for(snapshot), None)


def _validate(sql: str, snapshot: SchemaSnapshotOut, mode: str, role: str, known: _Known,
              created: dict[str, list[str]] | None) -> PolicyDecision:
    if mode not in ("read_only", "read_write", "ddl_sandbox"):
        raise ValueError(f"Unknown policy mode: {mode!r}")
    original = sql if isinstance(sql, str) else ""
    text = original.replace("\r\n", "\n").replace("\r", "\n")
    max_chars = get_settings().sql_max_query_chars

    is_explain, analyze, inner, option_error = (False, False, text, None)
    if len(text) <= max_chars and "\x00" not in text:
        is_explain, analyze, inner, option_error = _split_explain(text)
    if not is_explain:
        return _finish(_analyze(text, known, mode, role, max_chars, created), original, snapshot)

    # EXPLAIN: allowed only around a SELECT that passes every check itself.
    result = _Result()
    result.statement_type = "explain"
    if option_error is not None:
        result.ok("size_limit", "Query length is within the limit.")
        result.fail("parse", [PolicyViolation("PARSE_ERROR", option_error, {"line": 1, "column": None})])
        return _finish(result, original, snapshot, is_explain=True, explain_analyze=analyze, inner_sql=None)
    inner_result = _analyze(inner, known, "read_only" if mode != "ddl_sandbox" else mode, role, max_chars, created)
    structural_failed = any(not c.passed for c in inner_result.checks if c.name in CHECK_NAMES[:3])
    if structural_failed:
        inner_result.statement_type = "explain" if inner_result.checks[-1].name != "parse" else "unknown"
        return _finish(inner_result, original, snapshot, is_explain=True, explain_analyze=analyze, inner_sql=None)
    if inner_result.statement_type != "select":
        result.checks = [c for c in inner_result.checks if c.name in CHECK_NAMES[:3]]
        kind = _TYPE_LABELS.get(inner_result.statement_type, "that statement")
        result.fail("statement_type", [PolicyViolation(
            "EXPLAIN_TARGET_NOT_SELECT",
            f"EXPLAIN is only allowed for a SELECT query, not for {kind}.",
            {"statement_type": inner_result.statement_type},
        )])
        result.tables = inner_result.tables
        result.normalized = ("EXPLAIN " + inner_result.normalized).strip()
        return _finish(result, original, snapshot, is_explain=True, explain_analyze=analyze, inner_sql=None)
    inner_result.statement_type = "explain"
    inner_result.checks = [
        PolicyCheck(c.name, c.passed, "EXPLAIN of a SELECT is allowed.")
        if c.name == "statement_type" and c.passed else c
        for c in inner_result.checks
    ]
    inner_result.normalized = ("EXPLAIN " + ("ANALYZE " if analyze else "") + inner_result.normalized).strip()
    return _finish(inner_result, original, snapshot, is_explain=True, explain_analyze=analyze,
                   inner_sql=inner.strip())


def validate_ddl(statements: list[str], snapshot: SchemaSnapshotOut, role: str = "admin") -> DdlDecision:
    """Each statement must be one CREATE TABLE / CREATE INDEX in ``sandbox`` or one
    ALTER TABLE sandbox.x ADD CONSTRAINT whose references stay inside ``sandbox``
    (tables of the snapshot or created earlier in the same list)."""
    known = _known_for(snapshot)
    created: dict[str, list[str]] = {}
    decisions: list[PolicyDecision] = []
    violations: list[PolicyViolation] = []
    seen_targets: set[str] = set()
    for index, statement in enumerate(statements, start=1):
        decision = _validate(statement, snapshot, "ddl_sandbox", role, known, created)
        if decision.statement_type == "create" and not decision.violations and decision.tables_used:
            target = decision.tables_used[0]
            is_table = bool(decision.columns_used)
            if is_table and (target in seen_targets or known.resolve(*target.split(".", 1)) is not None):
                decision = deny(decision, "DDL_OUTSIDE_SANDBOX", f"Table {target} already exists.",
                                {"table": target}, check="schema_grounding")
            elif is_table:
                seen_targets.add(target)
        decisions.append(decision)
        for violation in decision.violations:
            violations.append(PolicyViolation(
                violation.code, f"Statement {index}: {violation.message}", {**violation.detail, "statement": index}))
    checks: list[PolicyCheck] = []
    count = len(statements)
    if not statements:
        violations.append(PolicyViolation("EMPTY_STATEMENT", "There is no DDL to validate."))
        checks.append(PolicyCheck("parse", False, "There is no DDL to validate."))
    else:
        parsed = all(all(c.passed for c in d.checks if c.name in CHECK_NAMES[:3]) for d in decisions)
        checks.append(PolicyCheck("parse", parsed, f"All {count} statement{'s' if count != 1 else ''} parsed."
                                  if parsed else "At least one statement could not be parsed as a single statement."))
        for name, ok_message, fail_message in (
            ("statement_type", "Only CREATE TABLE / CREATE INDEX / ADD CONSTRAINT statements.",
             "A statement is not an allowed DDL statement."),
            ("dangerous_constructs", "No blocked functions or clauses.", "A blocked function or clause is used."),
            ("schema_grounding", f"Every object stays inside schema {SANDBOX_SCHEMA}.",
             f"A statement reaches outside schema {SANDBOX_SCHEMA} or references a missing object."),
            ("role_permission", "Your role may approve sandbox schema changes.",
             "The admin role or higher is required."),
        ):
            failed = [c for d in decisions for c in d.checks if c.name == name and not c.passed]
            checks.append(PolicyCheck(name, not failed, failed[0].message if failed else ok_message)
                          if failed or parsed else PolicyCheck(name, False, fail_message))
    return DdlDecision(
        status="failed" if violations else "passed", checks=checks, violations=violations, statements=decisions
    )


# --------------------------------------------------------------------------- #
# Formatting / parsing helpers for other services
# --------------------------------------------------------------------------- #

def _parse_error(violation: PolicyViolation) -> BadRequestError:
    return BadRequestError(
        violation.message, code="SQL_PARSE_ERROR",
        details={"line": violation.detail.get("line"), "column": violation.detail.get("column"),
                 "near": violation.detail.get("near")},
    )


def _check_size(sql: str) -> None:
    limit = get_settings().sql_max_query_chars
    if len(sql or "") > limit:
        raise AppError("PAYLOAD_TOO_LARGE", f"The SQL text is longer than {limit} characters.",
                       status_code=413, details={"limit": limit})


def format_sql(sql: str) -> str:
    """Pretty prints with SQLGlot. Formatting never implies the statement is allowed."""
    _check_size(sql)
    text = (sql or "").replace("\r\n", "\n").replace("\r", "\n")
    is_explain, _analyze_flag, inner, option_error = _split_explain(text) if "\x00" not in text else (
        False, False, text, None)
    prefix = ""
    if is_explain and option_error is None:
        try:
            first = sqlglot.tokenize(text, read=DIALECT)[0]
            head = text[: len(text) - len(inner)] if inner and text.endswith(inner) else text[: first.end + 1]
        except (SqlglotError, IndexError):
            head = "EXPLAIN"
        prefix = head.strip() if ("--" in head or "/*" in head) else " ".join(head.split()).upper()
        prefix += "\n"
        text = inner
    statements, violation = _parse_statements(text) if "\x00" not in text else ([], PolicyViolation(
        "PARSE_ERROR", "The SQL contains a NUL character.", {"line": None, "column": None}))
    if violation is not None:
        raise _parse_error(violation)
    if not statements:
        raise BadRequestError("There is no SQL statement to format.", code="SQL_PARSE_ERROR",
                              details={"line": None, "column": None, "near": None})
    try:
        return prefix + ";\n\n".join(s.sql(dialect=DIALECT, pretty=True) for s in statements)
    except (SqlglotError, ValueError, RecursionError) as exc:
        raise BadRequestError("The SQL could not be formatted.", code="SQL_PARSE_ERROR",
                              details={"line": None, "column": None, "near": None}) from exc


def parse_one(sql: str) -> exp.Expression:
    """Parses exactly one statement. Raises BadRequestError(SQL_PARSE_ERROR), or
    BadRequestError(BAD_REQUEST) for multiple statements."""
    _check_size(sql)
    text = (sql or "").replace("\r\n", "\n").replace("\r", "\n")
    statements, violation = _parse_statements(text)
    if violation is not None:
        raise _parse_error(violation)
    if not statements:
        raise BadRequestError("There is no SQL statement.", code="SQL_PARSE_ERROR",
                              details={"line": None, "column": None, "near": None})
    if len(statements) > 1:
        raise BadRequestError("Exactly one SQL statement is allowed.", details={"count": len(statements)})
    return statements[0]


def resolve_table(snapshot: SchemaSnapshotOut, name: str) -> TableInfo | None:
    """Exact (case-sensitive) lookup of ``table`` or ``schema.table`` in the allowed
    schemas; unqualified names resolve public first, then sandbox."""
    text = (name or "").strip()
    schema: str | None = None
    if "." in text:
        schema, _, text = text.partition(".")
    for table in snapshot.tables():
        if table.name == text and table.schema_name in ALLOWED_SCHEMAS and schema in (None, table.schema_name):
            if schema is not None or table.schema_name == "public":
                return table
    if schema is None:
        for table in snapshot.tables():
            if table.name == text and table.schema_name == SANDBOX_SCHEMA:
                return table
    return None


__all__ = [
    "PolicyMode", "PolicyCheck", "PolicyViolation", "PolicyDecision", "DdlDecision",
    "validate_sql", "validate_ddl", "format_sql", "parse_one", "deny", "resolve_table", "DIALECT",
    "volatile_constructs",
]

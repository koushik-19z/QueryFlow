"""Policy gate behaviour: what is allowed, how statements are classified, schema
grounding, the role matrix, DDL validation and formatting. Pure unit tests."""

from __future__ import annotations

import pytest
from policy_fixtures import university_snapshot

from app.core.errors import AppError
from app.services.sql_policy import (
    DdlDecision,
    PolicyDecision,
    deny,
    format_sql,
    parse_one,
    resolve_table,
    validate_ddl,
    validate_sql,
)

SNAPSHOT = university_snapshot()
CHECKS = ["size_limit", "parse", "single_statement", "statement_type", "dangerous_constructs", "system_catalogs",
          "schema_grounding", "role_permission"]

ALLOWED_SELECTS = [
    "SELECT student_name, cgpa FROM students ORDER BY cgpa DESC LIMIT 5",
    "select * from students",
    "SELECT * FROM public.students;",
    "SELECT s.student_name, d.department_name FROM students AS s JOIN departments d "
    "ON d.department_id = s.department_id WHERE d.department_name = 'CSE' ORDER BY s.cgpa DESC LIMIT 10",
    "SELECT d.department_name, count(*) AS n, round(avg(s.cgpa), 2) AS avg_cgpa FROM students s "
    "JOIN departments d USING (department_id) GROUP BY d.department_name HAVING count(*) > 1 ORDER BY avg_cgpa DESC",
    "WITH top AS (SELECT student_id, cgpa FROM students WHERE cgpa >= 3.5) "
    "SELECT s.student_name, t.cgpa FROM top t JOIN students s ON s.student_id = t.student_id",
    "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 5) SELECT n FROM r",
    "SELECT student_name FROM students WHERE cgpa > (SELECT avg(cgpa) FROM students)",
    "SELECT student_name FROM students s WHERE EXISTS "
    "(SELECT 1 FROM enrollments e WHERE e.student_id = s.student_id AND e.grade = 'A')",
    "SELECT student_name FROM students UNION SELECT course_name FROM courses ORDER BY 1",
    "SELECT student_name, rank() OVER (PARTITION BY department_id ORDER BY cgpa DESC) AS r FROM students",
    "SELECT q.n FROM (SELECT count(*) AS n FROM students) AS q",
    "SELECT s.student_name, x.cnt FROM students s, LATERAL "
    "(SELECT count(*) AS cnt FROM enrollments e WHERE e.student_id = s.student_id) x",
    "SELECT STUDENT_NAME FROM STUDENTS WHERE CGPA BETWEEN 3 AND 4",
    'SELECT "student_name" FROM "public"."students"',
    "SELECT lower(student_name), coalesce(email, 'n/a'), date_trunc('month', created_at) FROM students",
    "SELECT student_name FROM students WHERE student_name ILIKE '%; DROP TABLE students; --%'",
    "SELECT student_name /* ; DROP TABLE students */ FROM students -- ; DELETE FROM students",
    "SELECT $$;$$ AS text_with_semicolon, student_id FROM students",
    "SELECT 'it''s; fine' AS s",
    "SELECT * FROM sandbox.notes",
    "SELECT body FROM notes",
    "SELECT count(*) FILTER (WHERE cgpa > 3.5) AS high, count(*) AS total FROM students",
    "SELECT student_name FROM students ORDER BY cgpa DESC NULLS LAST FETCH FIRST 3 ROWS ONLY",
    "SELECT student_id, CASE WHEN cgpa >= 3.75 THEN 'honours' ELSE 'regular' END AS band FROM students",
    "SELECT e.semester, string_agg(c.course_code, ', ') FROM enrollments e JOIN courses c "
    "ON c.course_id = e.course_id GROUP BY e.semester",
    "SELECT pg_typeof(cgpa) FROM students LIMIT 1",
    "(SELECT student_name FROM students LIMIT 1)",
    "TABLE departments",
    "শিক্ষার্থী".join(["SELECT '", "' AS bangla_literal, student_name FROM students"]),
]


@pytest.mark.parametrize("sql", ALLOWED_SELECTS)
@pytest.mark.parametrize("role", ["viewer", "owner"])
def test_selects_are_allowed_for_every_role(sql: str, role: str) -> None:
    for mode in ("read_only", "read_write"):
        decision = validate_sql(sql, SNAPSHOT, mode, role)
        assert decision.status == "allowed", (sql, decision.violations)
        assert decision.statement_type == "select" and decision.risk == "low"
        assert decision.violations == [] and not decision.requires_approval
        assert [c.name for c in decision.checks] == CHECKS
        assert all(c.passed for c in decision.checks)
        assert decision.schema_version == 7 and decision.query_hash.startswith("sha256:")


def test_policy_result_shape_and_grounding() -> None:
    sql = ("SELECT s.student_name, s.cgpa FROM students AS s JOIN departments AS d "
           "ON d.department_id = s.department_id WHERE d.department_name = 'CSE' ORDER BY s.cgpa DESC LIMIT 10")
    decision = validate_sql(sql, SNAPSHOT)
    body = decision.to_dict()
    assert set(body) == {
        "status", "statement_type", "risk", "requires_approval", "tables_used", "columns_used", "normalized_sql",
        "query_hash", "has_where", "checks", "violations", "warnings", "schema_version",
    }
    assert body["tables_used"] == ["public.students", "public.departments"]
    assert set(body["columns_used"]) == {
        "public.students.student_name", "public.students.cgpa", "public.students.department_id",
        "public.departments.department_id", "public.departments.department_name",
    }
    assert body["has_where"] is True and body["warnings"] == []
    assert body["normalized_sql"].startswith("SELECT s.student_name, s.cgpa FROM students AS s JOIN")
    assert "\n" not in body["normalized_sql"]
    assert body["checks"][6]["message"] == "All 2 tables and 5 columns exist in schema version 7."
    assert decision.compact() == {"status": "allowed", "statement_type": "select", "risk": "low", "violations": []}


def test_star_expansion_and_warnings() -> None:
    decision = validate_sql("SELECT * FROM students", SNAPSHOT)
    assert len(decision.columns_used) == 6
    assert any("No LIMIT" in w for w in decision.warnings)
    assert "SELECT * returns every column." in decision.warnings
    assert validate_sql("SELECT student_id FROM students LIMIT 3", SNAPSHOT).warnings == []


def test_unqualified_tables_resolve_public_then_sandbox() -> None:
    assert validate_sql("SELECT body FROM notes", SNAPSHOT).tables_used == ["sandbox.notes"]
    assert validate_sql("SELECT student_id FROM students", SNAPSHOT).tables_used == ["public.students"]


def test_cte_names_and_aliases_are_scoped() -> None:
    ok = validate_sql("WITH t AS (SELECT student_id AS sid FROM students) SELECT sid FROM t", SNAPSHOT)
    assert ok.allowed and ok.tables_used == ["public.students"]
    assert ok.columns_used == ["public.students.student_id"]
    bad = validate_sql("WITH t AS (SELECT student_id AS sid FROM students) SELECT cgpa FROM t", SNAPSHOT)
    assert bad.denied and bad.violation_codes() == ["UNKNOWN_COLUMN"]


def test_unknown_column_has_suggestions() -> None:
    decision = validate_sql("SELECT student_nam FROM students", SNAPSHOT)
    violation = decision.violations[0]
    assert violation.code == "UNKNOWN_COLUMN" and violation.detail["column"] == "student_nam"
    assert "student_name" in violation.detail["suggestions"]
    table = validate_sql("SELECT * FROM student", SNAPSHOT).violations[0]
    assert table.code == "UNKNOWN_TABLE" and "students" in table.detail["suggestions"]


def test_structural_failures_stop_the_check_list() -> None:
    multi = validate_sql("SELECT 1; SELECT 2", SNAPSHOT)
    assert [c.name for c in multi.checks] == CHECKS[:3] and not multi.checks[-1].passed
    parse = validate_sql("SELECT FROM WHERE", SNAPSHOT)
    assert parse.statement_type == "unknown" and [c.name for c in parse.checks][-1] == "parse"
    assert parse.violations[0].code == "PARSE_ERROR" and "line" in parse.violations[0].detail
    drop = validate_sql("DROP TABLE students", SNAPSHOT)
    assert [c.name for c in drop.checks] == CHECKS[:4]
    assert drop.statement_type == "drop" and drop.risk == "high" and drop.tables_used == ["public.students"]
    assert drop.violations[0].detail == {"statement_type": "drop"}
    assert drop.violations[0].message == "DROP statements are not allowed in QueryFlow."


@pytest.mark.parametrize(("sql", "stype"), [
    ("TRUNCATE students", "truncate"), ("GRANT SELECT ON students TO x", "grant"),
    ("REVOKE SELECT ON students FROM x", "revoke"), ("COPY students TO STDOUT", "copy"), ("CALL p()", "call"),
    ("DO $$ BEGIN END $$", "do"), ("SET ROLE postgres", "set"), ("RESET ALL", "set"), ("SHOW ALL", "other"),
    ("VACUUM", "other"), ("BEGIN", "other"), ("CREATE TABLE t (id int)", "create"),
    ("ALTER TABLE students ADD COLUMN x int", "alter"), ("CREATE EXTENSION dblink", "create"),
])
def test_statement_classification(sql: str, stype: str) -> None:
    decision = validate_sql(sql, SNAPSHOT, "read_write", "owner")
    assert decision.denied and decision.statement_type == stype


# ----------------------------------------------------------------------------- DML matrix

DML = [
    ("INSERT INTO departments (department_name) VALUES ('Pharmacy')", "insert", False),
    ("INSERT INTO courses (course_code, course_name, credits) VALUES ('X1', 'Y', 3.0), ('X2', 'Z', 1.5)", "insert",
     False),
    ("INSERT INTO sandbox.notes (body) SELECT student_name FROM students WHERE cgpa > 3.9", "insert", False),
    ("INSERT INTO departments (department_name) VALUES ('P') ON CONFLICT (department_name) DO UPDATE "
     "SET department_name = EXCLUDED.department_name RETURNING department_id", "insert", False),
    ("UPDATE students SET cgpa = 3.80 WHERE student_id = 3", "update", True),
    ("UPDATE students AS s SET email = lower(s.email), cgpa = s.cgpa WHERE s.department_id = 1 RETURNING s.student_id",
     "update", True),
    ("UPDATE students s SET cgpa = 0 FROM departments d WHERE d.department_id = s.department_id "
     "AND d.department_name = 'BBA'", "update", True),
    ("UPDATE enrollments SET grade = 'A' WHERE student_id IN (SELECT student_id FROM students WHERE cgpa > 3.9)",
     "update", True),
    ("DELETE FROM enrollments WHERE enrollment_id = 17", "delete", True),
    ("DELETE FROM enrollments e USING students s WHERE s.student_id = e.student_id AND s.cgpa < 1", "delete", True),
    ("WITH low AS (SELECT student_id FROM students WHERE cgpa < 1) DELETE FROM enrollments "
     "WHERE student_id IN (SELECT student_id FROM low)", "delete", True),
]


@pytest.mark.parametrize(("sql", "stype", "has_where"), DML)
def test_dml_requires_approval_in_read_write(sql: str, stype: str, has_where: bool) -> None:
    for role in ("editor", "admin", "owner"):
        decision = validate_sql(sql, SNAPSHOT, "read_write", role)
        assert decision.status == "requires_approval", (sql, decision.violations)
        assert decision.requires_approval and not decision.allowed and not decision.denied
        assert decision.statement_type == stype and decision.risk == "medium"
        assert decision.has_where is has_where
        assert all(c.passed for c in decision.checks) and len(decision.checks) == 8


@pytest.mark.parametrize(("sql", "stype", "has_where"), DML)
def test_dml_is_denied_in_read_only_and_for_viewers(sql: str, stype: str, has_where: bool) -> None:
    read_only = validate_sql(sql, SNAPSHOT, "read_only", "owner")
    assert read_only.denied and read_only.violation_codes() == ["MUTATION_NOT_ALLOWED_IN_READ_ONLY"]
    viewer = validate_sql(sql, SNAPSHOT, "read_write", "viewer")
    assert viewer.denied and viewer.violation_codes() == ["ROLE_FORBIDDEN"]
    assert viewer.violations[0].detail["required"] == "editor"
    assert validate_sql(sql, SNAPSHOT, "ddl_sandbox", "owner").denied


def test_dml_columns_are_grounded() -> None:
    decision = validate_sql("UPDATE students SET cgpa = 3.8 WHERE student_id = 3", SNAPSHOT, "read_write", "editor")
    assert decision.tables_used == ["public.students"]
    assert set(decision.columns_used) == {"public.students.cgpa", "public.students.student_id"}
    missing = validate_sql("UPDATE students SET cgpa = 4", SNAPSHOT, "read_write", "owner")
    assert missing.risk == "high" and missing.violation_codes() == ["MISSING_WHERE"]


# ----------------------------------------------------------------------------- EXPLAIN

@pytest.mark.parametrize(("sql", "analyze"), [
    ("EXPLAIN SELECT * FROM students", False),
    ("explain analyze select student_name from students where cgpa > 3", True),
    ("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT 1 FROM students", True),
    ("EXPLAIN (ANALYZE false, VERBOSE) SELECT 1 FROM students", False),
    ("EXPLAIN VERBOSE SELECT 1 FROM students", False),
    ("-- plan please\nEXPLAIN SELECT 1 FROM students", False),
])
def test_explain_of_select_is_allowed(sql: str, analyze: bool) -> None:
    decision = validate_sql(sql, SNAPSHOT, "read_only", "viewer")
    assert decision.allowed and decision.statement_type == "explain" and decision.is_explain
    assert decision.explain_analyze is analyze
    assert decision.inner_sql and decision.inner_sql.lower().startswith("select")
    assert decision.tables_used == ["public.students"]
    assert "is_explain" not in decision.to_dict()


def test_explain_of_non_select_is_denied_with_specific_code() -> None:
    decision = validate_sql("EXPLAIN ANALYZE DELETE FROM students WHERE student_id = 1", SNAPSHOT, "read_write",
                            "owner")
    assert decision.denied and decision.is_explain and decision.explain_analyze
    assert decision.violation_codes() == ["EXPLAIN_TARGET_NOT_SELECT"] and decision.inner_sql is None
    assert [c.name for c in decision.checks] == CHECKS[:4]


def test_deny_helper_adds_a_reason() -> None:
    allowed = validate_sql("EXPLAIN SELECT 1 FROM students", SNAPSHOT)
    denied = deny(allowed, "STATEMENT_NOT_ALLOWED", "EXPLAIN runs through the explain endpoint.")
    assert isinstance(denied, PolicyDecision) and denied.denied and allowed.allowed
    assert denied.violation_codes() == ["STATEMENT_NOT_ALLOWED"]
    assert [c for c in denied.checks if c.name == "statement_type"][0].passed is False


# ----------------------------------------------------------------------------- DDL sandbox

GOOD_DDL = [
    "CREATE TABLE sandbox.students (\n  student_id INTEGER NOT NULL,\n  student_name VARCHAR(100) NOT NULL,\n"
    "  PRIMARY KEY (student_id)\n)",
    "CREATE TABLE sandbox.enrollments (\n  enrollment_id INTEGER NOT NULL,\n  student_id INTEGER NOT NULL,\n"
    "  grade NUMERIC(3,2) CHECK (grade >= 0),\n  note TEXT DEFAULT 'none',\n  PRIMARY KEY (enrollment_id),\n"
    "  UNIQUE (student_id, grade)\n);",
    "ALTER TABLE sandbox.enrollments\n  ADD CONSTRAINT fk_enrollments_student_id FOREIGN KEY (student_id) "
    "REFERENCES sandbox.students (student_id);",
    "CREATE INDEX idx_enrollments_student ON sandbox.enrollments (student_id)",
]


def test_validate_ddl_accepts_sandbox_tables_and_foreign_keys() -> None:
    decision = validate_ddl(GOOD_DDL, SNAPSHOT, "admin")
    assert isinstance(decision, DdlDecision)
    assert decision.status == "passed", decision.violations
    assert decision.violations == [] and all(c.passed for c in decision.checks)
    assert decision.checks[0].name == "parse" and decision.checks[0].message == "All 4 statements parsed."
    assert [d.statement_type for d in decision.statements] == ["create", "create", "alter", "create"]
    assert all(d.allowed and d.risk == "high" for d in decision.statements)
    assert set(decision.to_dict()) == {"status", "checks", "violations"}
    generated = validate_ddl([
        "CREATE TABLE sandbox.import_x (\n  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,\n"
        "  student_name TEXT NOT NULL,\n  cgpa NUMERIC\n)"], SNAPSHOT, "owner")
    assert generated.status == "passed", generated.violations


@pytest.mark.parametrize(("statements", "code"), [
    (["CREATE TABLE students2 (id int)"], "DDL_OUTSIDE_SANDBOX"),
    (["CREATE TABLE public.students2 (id int)"], "DDL_OUTSIDE_SANDBOX"),
    (["CREATE TABLE pg_catalog.x (id int)"], "DDL_OUTSIDE_SANDBOX"),
    (["CREATE TABLE sandbox.x AS SELECT * FROM public.students"], "DDL_OUTSIDE_SANDBOX"),
    (["CREATE TEMP TABLE x (id int)"], "DDL_OUTSIDE_SANDBOX"),
    (["CREATE TABLE sandbox.x (LIKE public.students)"], "DDL_OUTSIDE_SANDBOX"),
    (["CREATE TABLE sandbox.x (id int) INHERITS (public.students)"], "DDL_OUTSIDE_SANDBOX"),
    (["CREATE TABLE sandbox.x (id int REFERENCES public.students (student_id))"], "DDL_OUTSIDE_SANDBOX"),
    (["CREATE TABLE sandbox.x (id int, FOREIGN KEY (id) REFERENCES public.students (student_id))"],
     "DDL_OUTSIDE_SANDBOX"),
    (["CREATE TABLE sandbox.x (id int DEFAULT pg_backend_pid())"], "DANGEROUS_FUNCTION"),
    (["CREATE TABLE sandbox.x (body text DEFAULT pg_read_file('/etc/passwd'))"], "DANGEROUS_FUNCTION"),
    (['CREATE TABLE sandbox."Bad Name" (id int)'], "DDL_OUTSIDE_SANDBOX"),
    (["CREATE TABLE sandbox.pg_evil (id int)"], "DDL_OUTSIDE_SANDBOX"),
    (["CREATE TABLE sandbox.notes (id int)"], "DDL_OUTSIDE_SANDBOX"),  # already exists
    (["CREATE TABLE sandbox.a (id int)", "CREATE TABLE sandbox.a (id int)"], "DDL_OUTSIDE_SANDBOX"),
    (["CREATE VIEW sandbox.v AS SELECT 1"], "DDL_OUTSIDE_SANDBOX"),
    (["CREATE FUNCTION sandbox.f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql"], "DDL_OUTSIDE_SANDBOX"),
    (["CREATE SCHEMA evil"], None),
    (["CREATE INDEX i ON public.students (cgpa)"], "DDL_OUTSIDE_SANDBOX"),
    (["CREATE INDEX i ON sandbox.notes (missing)"], "UNKNOWN_COLUMN"),
    (["ALTER TABLE public.students ADD CONSTRAINT c CHECK (cgpa > 0)"], "DDL_OUTSIDE_SANDBOX"),
    (["ALTER TABLE sandbox.notes ADD COLUMN x int"], "DDL_OUTSIDE_SANDBOX"),
    (["ALTER TABLE sandbox.notes DROP COLUMN body"], "DDL_OUTSIDE_SANDBOX"),
    (["ALTER TABLE sandbox.notes ADD CONSTRAINT fk FOREIGN KEY (id) REFERENCES public.students (student_id)"],
     "DDL_OUTSIDE_SANDBOX"),
    (["ALTER TABLE sandbox.notes ADD CONSTRAINT fk FOREIGN KEY (nope) REFERENCES sandbox.notes (id)"],
     "UNKNOWN_COLUMN"),
    (["ALTER TABLE sandbox.notes ADD CONSTRAINT fk FOREIGN KEY (id) REFERENCES sandbox.ghost (id)"], "UNKNOWN_TABLE"),
    (["ALTER TABLE sandbox.ghost ADD CONSTRAINT u UNIQUE (id)"], "UNKNOWN_TABLE"),
    (["DROP TABLE sandbox.notes"], "STATEMENT_NOT_ALLOWED"),
    (["TRUNCATE sandbox.notes"], "STATEMENT_NOT_ALLOWED"),
    (["GRANT ALL ON sandbox.notes TO PUBLIC"], "STATEMENT_NOT_ALLOWED"),
    (["SELECT * FROM students"], "STATEMENT_NOT_ALLOWED"),
    (["INSERT INTO sandbox.notes (body) VALUES ('x')"], "STATEMENT_NOT_ALLOWED"),
    (["CREATE TABLE sandbox.a (id int); DROP TABLE public.students"], "MULTIPLE_STATEMENTS"),
    (["CREATE TABLE sandbox.a (id int"], "PARSE_ERROR"),
    ([], "EMPTY_STATEMENT"),
])
def test_validate_ddl_rejects(statements: list[str], code: str | None) -> None:
    decision = validate_ddl(statements, SNAPSHOT, "owner")
    assert decision.status == "failed", statements
    assert decision.violations and any(not c.passed for c in decision.checks)
    if code is not None:
        assert code in [v.code for v in decision.violations], [v.code for v in decision.violations]


def test_validate_ddl_requires_admin() -> None:
    for role in ("viewer", "editor"):
        decision = validate_ddl(GOOD_DDL[:1], SNAPSHOT, role)
        assert decision.status == "failed" and decision.violations[0].code == "ROLE_FORBIDDEN"
    assert validate_ddl(GOOD_DDL[:1], SNAPSHOT, "admin").status == "passed"


def test_foreign_key_to_a_table_created_later_fails() -> None:
    decision = validate_ddl([GOOD_DDL[2], GOOD_DDL[0], GOOD_DDL[1]], SNAPSHOT, "owner")
    assert decision.status == "failed" and decision.violations[0].detail["statement"] == 1


# ----------------------------------------------------------------------------- helpers

def test_format_sql_pretty_prints() -> None:
    assert format_sql("select * from students where cgpa>3.5") == "SELECT\n  *\nFROM students\nWHERE\n  cgpa > 3.5"
    assert format_sql("select 1; select 2") == "SELECT\n  1;\n\nSELECT\n  2"
    explained = format_sql("explain analyze select student_id from students")
    assert explained.startswith("EXPLAIN ANALYZE\nSELECT")
    assert "DROP TABLE" in format_sql("drop table students")  # formatting never implies permission


def test_format_sql_errors() -> None:
    with pytest.raises(AppError) as parse_error:
        format_sql("select from where (")
    assert parse_error.value.code == "SQL_PARSE_ERROR" and parse_error.value.status_code == 400
    assert set(parse_error.value.details) == {"line", "column", "near"}
    with pytest.raises(AppError) as empty:
        format_sql("   ")
    assert empty.value.code == "SQL_PARSE_ERROR"
    with pytest.raises(AppError) as too_large:
        format_sql("select 1 -- " + "x" * 30000)
    assert too_large.value.status_code == 413 and too_large.value.code == "PAYLOAD_TOO_LARGE"


def test_parse_one() -> None:
    assert parse_one("SELECT 1").sql() == "SELECT 1"
    with pytest.raises(AppError) as multi:
        parse_one("SELECT 1; SELECT 2")
    assert multi.value.code == "BAD_REQUEST"
    with pytest.raises(AppError) as bad:
        parse_one("SELEC (")
    assert bad.value.code == "SQL_PARSE_ERROR"


def test_resolve_table_is_exact() -> None:
    assert resolve_table(SNAPSHOT, "students").qualified_name == "public.students"
    assert resolve_table(SNAPSHOT, "public.students").qualified_name == "public.students"
    assert resolve_table(SNAPSHOT, "notes").qualified_name == "sandbox.notes"
    assert resolve_table(SNAPSHOT, "sandbox.students") is None
    assert resolve_table(SNAPSHOT, "Students") is None
    assert resolve_table(SNAPSHOT, "pg_catalog.pg_class") is None
    assert resolve_table(SNAPSHOT, 'students"; DROP TABLE students; --') is None


def test_invalid_mode_is_a_programming_error() -> None:
    with pytest.raises(ValueError):
        validate_sql("SELECT 1", SNAPSHOT, "superuser")  # type: ignore[arg-type]

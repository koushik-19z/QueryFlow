"""/sql/validate, /sql/execute, /sql/explain, /sql/format against the embedded database."""

from __future__ import annotations

import pytest
from sql_helpers import audit_events, execute

from app.core.config import get_settings


def _validate(client, sql: str, **extra):
    return client.post("/sql/validate", json={"connection_id": client.context["connection_id"], "sql": sql, **extra})


def _codes(body: dict) -> list[str]:
    return [v["code"] for v in body["violations"]]


# ---- validate -------------------------------------------------------------------------------------

def test_validate_select_allowed_with_full_policy_result(demo_client):
    body = _validate(demo_client, "SELECT s.student_name, d.department_name FROM students s "
                                  "JOIN departments d ON d.department_id = s.department_id LIMIT 5").json()
    assert body["status"] == "allowed" and body["statement_type"] == "select" and body["risk"] == "low"
    assert body["tables_used"] == ["public.students", "public.departments"]
    assert "public.students.student_name" in body["columns_used"]
    assert [c["name"] for c in body["checks"]] == [
        "size_limit", "parse", "single_statement", "statement_type", "dangerous_constructs", "system_catalogs",
        "schema_grounding", "role_permission"]
    assert all(c["passed"] for c in body["checks"]) and body["schema_version"] >= 1
    assert body["query_hash"].startswith("sha256:")


def test_validate_has_no_side_effects(demo_client):
    marker = "SELECT 424242 AS validate_side_effect_probe"
    assert _validate(demo_client, marker).status_code == 200
    history = demo_client.get("/history", params={"workspace_id": demo_client.context["workspace_id"],
                                                  "search": "validate_side_effect_probe"}).json()
    assert history["total"] == 0


def test_validate_dml_depends_on_mode_and_role(demo_client, viewer_client):
    sql = "UPDATE students SET cgpa = 3.5 WHERE student_id = 1"
    assert _validate(demo_client, sql).json()["status"] == "requires_approval"
    read_only = _validate(demo_client, sql, mode="read_only").json()
    assert read_only["status"] == "denied" and "MUTATION_NOT_ALLOWED_IN_READ_ONLY" in _codes(read_only)
    viewer = _validate(viewer_client, sql).json()
    assert viewer["status"] == "denied" and "ROLE_FORBIDDEN" in _codes(viewer)


@pytest.mark.parametrize("sql,code", [
    ("DROP TABLE students", "STATEMENT_NOT_ALLOWED"),
    ("SELECT 1; SELECT 2", "MULTIPLE_STATEMENTS"),
    ("SELECT * FROM information_schema.tables", "SYSTEM_CATALOG_ACCESS"),
    ("SELECT nope FROM students", "UNKNOWN_COLUMN"),
    ("SELECT * FROM secret_table", "UNKNOWN_TABLE"),
    ("UPDATE students SET cgpa = 0", "MISSING_WHERE"),
    ("SELECT FROM WHERE", "PARSE_ERROR"),
    ("SELECT pg_sleep(10)", "DANGEROUS_FUNCTION"),
])
def test_validate_denials_are_200_with_violation(demo_client, sql, code):
    response = _validate(demo_client, sql)
    assert response.status_code == 200
    assert response.json()["status"] == "denied" and code in _codes(response.json())


def test_validate_request_errors(demo_client, other_workspace_client, client):
    assert _validate(other_workspace_client, "SELECT 1").status_code == 200
    stranger = other_workspace_client.post("/sql/validate", json={
        "connection_id": demo_client.context["connection_id"], "sql": "SELECT 1"})
    assert stranger.status_code == 404 and stranger.json()["error"]["code"] == "NOT_FOUND"
    assert demo_client.post("/sql/validate", json={
        "connection_id": demo_client.context["connection_id"], "sql": "SELECT 1", "role": "owner",
    }).status_code == 422
    assert demo_client.post("/sql/validate", json={"connection_id": demo_client.context["connection_id"],
                                                   "sql": ""}).status_code == 422
    assert client.post("/api/v1/sql/validate", json={"connection_id": "x", "sql": "SELECT 1"}).status_code == 401


# ---- execute --------------------------------------------------------------------------------------

def test_execute_select_returns_bounded_typed_rows_and_records_run(demo_client):
    response = execute(demo_client, "SELECT student_id, student_name, cgpa FROM students "
                                    "WHERE student_id <= 5 ORDER BY student_id", source="ask")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "succeeded" and body["statement_type"] == "select"
    assert body["columns"] == [{"name": "student_id", "type": "int4"}, {"name": "student_name", "type": "varchar"},
                               {"name": "cgpa", "type": "numeric"}]
    assert [r[1] for r in body["rows"]] == ["Rahim Ahmed", "Karim Hasan", "Samira Akter", "Nadia Islam",
                                            "Arif Hossain"]
    assert body["rows"][0] == [1, "Rahim Ahmed", 3.92]
    assert body["row_count"] == 5 and body["truncated"] is False and body["truncation_reason"] is None
    settings = get_settings()
    assert body["limits"] == {"max_rows": settings.sql_max_rows, "max_bytes": settings.sql_max_result_bytes,
                              "statement_timeout_ms": settings.sql_statement_timeout_ms}
    assert body["policy"]["status"] == "allowed"

    run = demo_client.get(f"/history/{body['run_id']}").json()
    assert run["status"] == "succeeded" and run["source"] == "ask" and run["row_count"] == 5
    assert run["column_names"] == ["student_id", "student_name", "cgpa"] and run["replayable"] is True
    assert run["tables_used"] == ["public.students"]
    assert "rows" not in run  # result rows are never stored
    assert [e["event_type"] for e in run["audit_events"]] == ["sql.executed"]


def test_value_serialization(demo_client):
    body = execute(demo_client, """
        SELECT 1.50::numeric AS n, 7::bigint AS i, 2.5::float8 AS f, TRUE AS b, NULL AS z,
               DATE '2026-01-02' AS d, TIMESTAMP '2026-01-02 03:04:05' AS ts,
               '00000000-0000-0000-0000-000000000001'::uuid AS u, ARRAY[1, 2, 3] AS arr,
               '{"k": [1, {"x": null}]}'::jsonb AS j, '\\xdeadbeef'::bytea AS raw, INTERVAL '1 day' AS iv,
               10::numeric AS whole
    """).json()
    row = dict(zip([c["name"] for c in body["columns"]], body["rows"][0], strict=True))
    assert row["n"] == 1.5 and row["i"] == 7 and row["f"] == 2.5 and row["b"] is True and row["z"] is None
    assert row["d"] == "2026-01-02" and row["ts"] == "2026-01-02T03:04:05"
    assert row["u"] == "00000000-0000-0000-0000-000000000001" and row["arr"] == [1, 2, 3]
    assert row["j"] == {"k": [1, {"x": None}]} and row["raw"] == "\\xdeadbeef"
    assert isinstance(row["iv"], str) and row["whole"] == 10


def test_row_cap_truncates_with_notice(demo_client):
    body = execute(demo_client, "SELECT * FROM enrollments ORDER BY enrollment_id", max_rows=7).json()
    assert body["row_count"] == 7 and len(body["rows"]) == 7
    assert body["truncated"] is True and body["truncation_reason"] == "row_limit"
    assert body["limits"]["max_rows"] == 7
    cap = get_settings().sql_max_rows
    raised = execute(demo_client, "SELECT a.enrollment_id FROM enrollments a CROSS JOIN departments d",
                     max_rows=cap + 5000).json()
    assert raised["limits"]["max_rows"] == cap and raised["row_count"] == cap and raised["truncated"] is True
    # a LIMIT inside the SQL larger than the cap cannot lift it either
    limited = execute(demo_client, "SELECT a.enrollment_id FROM enrollments a CROSS JOIN departments d "
                                   "LIMIT 100000").json()
    assert limited["row_count"] == cap and limited["truncation_reason"] == "row_limit"
    run = demo_client.get(f"/history/{body['run_id']}").json()
    assert run["truncated"] is True and run["truncation_reason"] == "row_limit"


def test_byte_cap_truncates_with_notice(demo_client, monkeypatch):
    monkeypatch.setattr(get_settings(), "sql_max_result_bytes", 600)
    body = execute(demo_client, "SELECT * FROM students ORDER BY student_id").json()
    assert body["truncated"] is True and body["truncation_reason"] == "byte_limit"
    assert 0 < body["row_count"] < 45 and body["limits"]["max_bytes"] == 600


def test_timeout_cancels_the_query_with_safe_suggestions(demo_client, monkeypatch):
    monkeypatch.setattr(get_settings(), "sql_statement_timeout_ms", 150)
    response = execute(demo_client, "SELECT count(*) FROM enrollments a, enrollments b, enrollments c, "
                                    "enrollments d WHERE a.grade < d.semester")
    assert response.status_code == 408, response.text
    error = response.json()["error"]
    assert error["code"] == "QUERY_TIMEOUT" and error["details"]["timeout_ms"] == 150
    assert error["details"]["suggestions"] and "150" in error["message"]
    run = demo_client.get(f"/history/{error['details']['run_id']}").json()
    assert run["status"] == "timeout" and run["error_code"] == "QUERY_TIMEOUT"
    assert [e["event_type"] for e in run["audit_events"]] == ["sql.timeout"]


@pytest.mark.parametrize("sql,code", [
    ("DROP TABLE students", "STATEMENT_NOT_ALLOWED"),
    ("TRUNCATE enrollments", "STATEMENT_NOT_ALLOWED"),
    ("GRANT ALL ON students TO PUBLIC", "STATEMENT_NOT_ALLOWED"),
    ("COPY students TO '/tmp/x.csv'", "STATEMENT_NOT_ALLOWED"),
    ("CALL do_something()", "STATEMENT_NOT_ALLOWED"),
    ("SELECT 1; DELETE FROM enrollments", "MULTIPLE_STATEMENTS"),
    ("SELECT * FROM pg_catalog.pg_user", "SYSTEM_CATALOG_ACCESS"),
    ("SELECT * FROM audit.secret_things", "SCHEMA_NOT_ALLOWED"),
    ("SELECT password FROM students", "UNKNOWN_COLUMN"),
    ("DELETE FROM enrollments", "MISSING_WHERE"),
    ("EXPLAIN SELECT * FROM students", "STATEMENT_NOT_ALLOWED"),
    ("SELECT * FROM students FOR UPDATE", "LOCKING_CLAUSE_NOT_ALLOWED"),
    ("CREATE TABLE sandbox.x (id int)", "DDL_NOT_ALLOWED_HERE"),
    ("SELECT pg_read_file('/etc/passwd')", "DANGEROUS_FUNCTION"),
])
def test_execute_denies_and_records(demo_client, sql, code):
    response = execute(demo_client, sql)
    assert response.status_code == 403, response.text
    error = response.json()["error"]
    assert error["code"] == "POLICY_DENIED"
    assert code in [v["code"] for v in error["details"]["policy"]["violations"]]
    run = demo_client.get(f"/history/{error['details']['run_id']}").json()
    assert run["status"] == "denied" and run["row_count"] is None
    # Only reads can be replayed from history; a refused DROP/DML/DDL is recorded as what it was.
    is_read = sql.split()[0].upper() in ("SELECT", "EXPLAIN")
    assert run["replayable"] is is_read
    assert (run["run_type"] in ("select", "explain")) is (is_read or sql.split()[0].upper() in ("GRANT", "COPY", "CALL"))
    if sql.startswith(("DROP", "TRUNCATE", "CREATE")):
        assert run["run_type"] == "ddl"
    if sql.startswith("DELETE"):
        assert run["run_type"] == "mutation"
    assert run["policy"]["status"] == "denied" and code in run["policy"]["violations"]
    assert [(e["event_type"], e["outcome"]) for e in run["audit_events"]] == [("sql.denied", "denied")]


def test_execute_dml_is_routed_to_approval_and_changes_nothing(demo_client):
    before = execute(demo_client, "SELECT cgpa FROM students WHERE student_id = 2").json()["rows"]
    response = execute(demo_client, "UPDATE students SET cgpa = 0.5 WHERE student_id = 2")
    assert response.status_code == 409
    error = response.json()["error"]
    assert error["code"] == "APPROVAL_REQUIRED" and error["details"]["policy"]["status"] == "requires_approval"
    assert execute(demo_client, "SELECT cgpa FROM students WHERE student_id = 2").json()["rows"] == before
    run = demo_client.get(f"/history/{error['details']['run_id']}").json()
    assert run["status"] == "denied" and run["statement_type"] == "update"


def test_viewer_can_read_but_dml_is_denied_outright(viewer_client):
    assert execute(viewer_client, "SELECT count(*) FROM students").json()["rows"] == [[45]]
    response = execute(viewer_client, "DELETE FROM enrollments WHERE enrollment_id = 1")
    assert response.status_code == 403
    assert "ROLE_FORBIDDEN" in [v["code"] for v in response.json()["error"]["details"]["policy"]["violations"]]


def test_database_error_is_structured(demo_client):
    response = execute(demo_client, "SELECT 1 / (student_id - student_id) FROM students")
    assert response.status_code == 400
    error = response.json()["error"]
    assert error["code"] == "SQL_EXECUTION_ERROR" and error["details"]["pg_code"] == "22012"
    assert "division by zero" in error["message"]
    run = demo_client.get(f"/history/{error['details']['run_id']}").json()
    assert run["status"] == "failed" and run["audit_events"][0]["event_type"] == "sql.failed"


def test_oversized_sql_is_413(demo_client):
    limit = get_settings().sql_max_query_chars
    response = execute(demo_client, "SELECT 1 /* " + "x" * limit + " */")
    assert response.status_code == 413 and response.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"
    run = demo_client.get(f"/history/{response.json()['error']['details']['run_id']}").json()
    assert run["sql_text"] is None and run["status"] == "denied"


def test_execute_is_tenant_scoped(demo_client, other_workspace_client, client):
    foreign = other_workspace_client.post("/sql/execute", json={
        "connection_id": demo_client.context["connection_id"], "sql": "SELECT 1"})
    assert foreign.status_code == 404
    assert client.post("/api/v1/sql/execute", json={"connection_id": demo_client.context["connection_id"],
                                                    "sql": "SELECT 1"}).status_code == 401
    assert execute(demo_client, "SELECT 1", source="mutation").status_code == 422


def test_reader_role_cannot_write_even_without_the_gate(demo_client, db):
    """Defence in depth: the database itself refuses writes on the read path."""
    import psycopg

    from app.models import DbConnection
    from app.services.execution import map_db_error, run_reader_query

    connection = db.get(DbConnection, demo_client.context["connection_id"])
    for statement in ("DELETE FROM students WHERE student_id = 1",
                      "CREATE TABLE sandbox.should_not_exist (id int)",
                      "UPDATE students SET cgpa = 0 WHERE student_id = 1 RETURNING student_id"):
        with pytest.raises(psycopg.Error) as caught:
            run_reader_query(connection, statement)
        assert map_db_error(caught.value).code in ("DB_PERMISSION_DENIED", "SQL_EXECUTION_ERROR")
    assert execute(demo_client, "SELECT count(*) FROM students").json()["rows"] == [[45]]


# ---- explain / format -----------------------------------------------------------------------------

def test_explain_returns_plan_summary_and_cautious_hints(viewer_client):
    response = viewer_client.post("/sql/explain", json={
        "connection_id": viewer_client.context["connection_id"],
        "sql": "SELECT * FROM students WHERE cgpa > 3.5 ORDER BY student_name"})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["plan"][0]["Plan"]["Node Type"] and "Seq Scan on students" in body["plan_text"]
    assert body["summary"]["analyzed"] is False and "students" in body["summary"]["relations"]
    assert body["summary"]["execution_time_ms"] is None and body["policy"]["statement_type"] == "explain"
    for hint in body["hints"]:
        assert hint["severity"] in ("info", "warning") and hint["title"] and hint["detail"] and hint["evidence"]
        assert "guarantee" not in hint["detail"].lower() and "will be faster" not in hint["detail"].lower()
    run = viewer_client.get(f"/history/{body['run_id']}").json()
    assert run["run_type"] == "explain" and run["audit_events"][0]["event_type"] == "sql.explained"


def test_explain_analyze_and_leading_explain_keyword(demo_client):
    body = demo_client.post("/sql/explain", json={
        "connection_id": demo_client.context["connection_id"],
        "sql": "EXPLAIN SELECT count(*) FROM enrollments", "analyze": True}).json()
    assert body["summary"]["analyzed"] is True and body["summary"]["execution_time_ms"] is not None
    assert "Actual Rows" in body["plan"][0]["Plan"]


@pytest.mark.parametrize("sql", [
    "DELETE FROM enrollments WHERE enrollment_id = 1",
    "EXPLAIN ANALYZE DELETE FROM enrollments WHERE enrollment_id = 1",
    "UPDATE students SET cgpa = 1 WHERE student_id = 1",
    "DROP TABLE students",
])
def test_explain_of_non_select_is_denied_and_never_executed(demo_client, sql):
    count = execute(demo_client, "SELECT count(*) FROM enrollments").json()["rows"]
    response = demo_client.post("/sql/explain", json={"connection_id": demo_client.context["connection_id"],
                                                      "sql": sql, "analyze": True})
    assert response.status_code == 403
    error = response.json()["error"]
    assert error["code"] == "POLICY_DENIED"
    assert "EXPLAIN_TARGET_NOT_SELECT" in [v["code"] for v in error["details"]["policy"]["violations"]]
    assert execute(demo_client, "SELECT count(*) FROM enrollments").json()["rows"] == count


def test_format(demo_client, client):
    response = demo_client.post("/sql/format", json={"sql": "select student_name from students where cgpa>3.5",
                                                     "dialect": "postgres"})
    assert response.json() == {"sql": "SELECT\n  student_name\nFROM students\nWHERE\n  cgpa > 3.5"}
    bad = demo_client.post("/sql/format", json={"sql": "select from where ((", "dialect": "postgres"})
    assert bad.status_code == 400 and bad.json()["error"]["code"] == "SQL_PARSE_ERROR"
    assert demo_client.post("/sql/format", json={"sql": "select 1", "dialect": "mysql"}).status_code == 422
    # formatting a destructive statement works, and says nothing about whether it may run
    assert demo_client.post("/sql/format", json={"sql": "drop table students"}).json()["sql"] == "DROP TABLE students"
    assert client.post("/api/v1/sql/format", json={"sql": "select 1"}).status_code == 401


def test_audit_trail_has_denials_and_no_result_rows(demo_client):
    execute(demo_client, "SELECT student_name FROM students WHERE student_id = 1")
    execute(demo_client, "TRUNCATE students")
    events = audit_events(demo_client, event_type="sql.")
    types = {e["event_type"] for e in events}
    assert {"sql.executed", "sql.denied"} <= types
    assert "Rahim Ahmed" not in str(events)
    denied = next(e for e in events if e["event_type"] == "sql.denied")
    assert denied["outcome"] == "denied" and denied["target_type"] == "query_run"
    assert denied["metadata"]["violations"]

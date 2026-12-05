"""Visual data browser and query builder (docs/API.md 3.7, 3.8)."""

from __future__ import annotations

import csv
import io
import json

import pytest
from sql_helpers import audit_events, execute, rows_of

from app.core.config import get_settings


def _get(client, table: str, **params):
    query = {"connection_id": client.context["connection_id"], **params}
    if "filters" in query and not isinstance(query["filters"], str):
        query["filters"] = json.dumps(query["filters"])
    return client.get(f"/tables/{table}/rows", params=query)


# ---- rows -----------------------------------------------------------------------------------------

def test_rows_default_page_and_shape(demo_client):
    body = rows_of(demo_client, "public.students")
    assert body["table"] == "public.students" and body["primary_key"] == ["student_id"]
    assert [c["name"] for c in body["columns"]] == ["student_id", "student_name", "email", "department_id", "cgpa",
                                                    "created_at"]
    assert body["columns"][0] == {"name": "student_id", "type": "integer", "nullable": False, "is_primary_key": True}
    assert body["page"] == 1 and body["page_size"] == 50 and body["total_rows"] == 45 and body["has_more"] is False
    assert [r[0] for r in body["rows"]] == list(range(1, 46))  # primary key ascending by default
    assert body["rows"][0][:5] == [1, "Rahim Ahmed", "rahim@example.test", 1, 3.92]
    assert body["sort"] == "student_id" and body["dir"] == "asc" and body["filters"] == []
    assert body["sql_preview"].startswith("SELECT student_id, student_name") and "LIMIT 50 OFFSET 0" in body["sql_preview"]
    assert rows_of(demo_client, "students")["total_rows"] == 45  # bare name resolves to public


def test_rows_sort_filter_search_and_paging(viewer_client):
    top = rows_of(viewer_client, "public.students", sort="cgpa", dir="desc", page_size=5)
    cgpas = [r[4] for r in top["rows"]]
    assert cgpas == sorted(cgpas, reverse=True) and top["has_more"] is True and len(top["rows"]) == 5
    page2 = rows_of(viewer_client, "public.students", sort="cgpa", dir="desc", page_size=5, page=2)
    assert not {r[0] for r in top["rows"]} & {r[0] for r in page2["rows"]}

    filtered = rows_of(viewer_client, "public.students", filters=[
        {"column": "department_id", "op": "eq", "value": 1}, {"column": "cgpa", "op": "gte", "value": "3.8"}])
    assert filtered["total_rows"] >= 3 and all(r[3] == 1 and r[4] >= 3.8 for r in filtered["rows"])
    assert "department_id = 1 AND cgpa >= 3.8" in filtered["sql_preview"]

    names = rows_of(viewer_client, "public.students", filters=[{"column": "student_name", "op": "starts_with",
                                                                 "value": "rah"}])
    assert [r[1] for r in names["rows"]] == ["Rahim Ahmed"]
    assert rows_of(viewer_client, "public.students", filters=[
        {"column": "student_id", "op": "in", "value": [1, "2", 3]}])["total_rows"] == 3
    assert rows_of(viewer_client, "public.enrollments", filters=[
        {"column": "grade", "op": "is_null"}])["total_rows"] > 0
    not_null = rows_of(viewer_client, "public.enrollments", filters=[{"column": "grade", "op": "is_not_null"}])
    assert all(r[4] is not None for r in not_null["rows"])
    assert rows_of(viewer_client, "public.students", filters=[
        {"column": "student_id", "op": "contains", "value": "45"}])["total_rows"] == 1  # text match on a number
    assert rows_of(viewer_client, "public.students", filters=[
        {"column": "created_at", "op": "lt", "value": "2000-01-01T00:00:00Z"}])["total_rows"] == 0
    search = rows_of(viewer_client, "public.students", search="NADIA")
    assert [r[1] for r in search["rows"]] == ["Nadia Islam"]
    # LIKE wildcards in user text are literal
    assert rows_of(viewer_client, "public.students", search="%")["total_rows"] == 0
    assert rows_of(viewer_client, "public.students", filters=[
        {"column": "student_name", "op": "contains", "value": "_"}])["total_rows"] == 0


def test_rows_reject_bad_input(demo_client):
    def error(**params):
        response = _get(demo_client, "public.students", **params)
        return response.status_code, response.json()["error"]["code"]

    assert error(sort="nope") == (400, "UNKNOWN_COLUMN")
    assert error(filters=[{"column": "nope", "op": "eq", "value": 1}]) == (400, "UNKNOWN_COLUMN")
    assert error(filters=[{"column": "cgpa", "op": "gte", "value": "high"}]) == (400, "INVALID_FILTER")
    assert error(filters=[{"column": "student_id", "op": "eq", "value": 3.5}]) == (400, "INVALID_FILTER")
    assert error(filters=[{"column": "student_id", "op": "eq", "value": 99999999999}]) == (400, "INVALID_FILTER")
    assert error(filters=[{"column": "cgpa", "op": "like", "value": "x"}]) == (400, "INVALID_FILTER")
    assert error(filters=[{"column": "cgpa", "op": "eq"}]) == (400, "INVALID_FILTER")
    assert error(filters=[{"column": "student_id", "op": "in", "value": list(range(101))}]) == (400, "INVALID_FILTER")
    assert error(filters="not json") == (400, "INVALID_FILTER")
    assert error(filters=[{"column": "cgpa", "op": "eq", "value": 1}] * 21) == (400, "INVALID_FILTER")
    assert error(dir="sideways")[0] == 422
    assert error(page_size=get_settings().table_page_size_max + 1) == (422, "VALIDATION_ERROR")
    assert error(page=0)[0] == 422
    assert _get(demo_client, "public.students", page_size=get_settings().table_page_size_max).status_code == 200


@pytest.mark.parametrize("table", [
    "public.nope", "pg_catalog.pg_class", "information_schema.tables", "students; DROP TABLE students",
    'public.students" UNION SELECT 1 --', "PUBLIC.STUDENTS", "sandbox.students", "queryflow.users",
])
def test_unknown_or_forbidden_tables_are_404(demo_client, table):
    for suffix in ("rows", "meta", "export"):
        response = demo_client.get(f"/tables/{table}/{suffix}",
                                   params={"connection_id": demo_client.context["connection_id"]})
        assert response.status_code == 404, response.text
        assert response.json()["error"]["code"] in ("TABLE_NOT_FOUND", "NOT_FOUND")


def test_injection_attempts_in_values_and_identifiers_are_inert(demo_client):
    hostile = "x' OR '1'='1"
    assert rows_of(demo_client, "public.students", filters=[
        {"column": "student_name", "op": "eq", "value": hostile}])["total_rows"] == 0
    assert rows_of(demo_client, "public.students", search="'; DROP TABLE students; --")["total_rows"] == 0
    preview = rows_of(demo_client, "public.students", filters=[
        {"column": "student_name", "op": "eq", "value": hostile}])["sql_preview"]
    assert "'x'' OR ''1''=''1'" in preview
    response = _get(demo_client, "public.students", sort="cgpa; DROP TABLE students")
    assert response.status_code == 400 and response.json()["error"]["code"] == "UNKNOWN_COLUMN"
    response = _get(demo_client, "public.students", filters=[{"column": "cgpa) OR (1=1", "op": "eq", "value": 1}])
    assert response.status_code == 400
    assert rows_of(demo_client, "public.students")["total_rows"] == 45


def test_rows_are_tenant_scoped_and_audited(demo_client, other_workspace_client, client):
    foreign = other_workspace_client.get("/tables/public.students/rows",
                                         params={"connection_id": demo_client.context["connection_id"]})
    assert foreign.status_code == 404 and foreign.json()["error"]["code"] == "NOT_FOUND"
    assert client.get("/api/v1/tables/public.students/rows",
                      params={"connection_id": demo_client.context["connection_id"]}).status_code == 401
    rows_of(demo_client, "public.courses", page_size=3)
    event = next(e for e in audit_events(demo_client, event_type="table.browsed")
                 if e["target_id"] == "public.courses")
    assert event["metadata"]["row_count"] == 3 and event["target_type"] == "table"
    assert "Database Systems" not in json.dumps(event)  # no row values in the audit trail


# ---- meta / export --------------------------------------------------------------------------------

def test_meta(demo_client, viewer_client):
    params = {"connection_id": demo_client.context["connection_id"]}
    meta = demo_client.get("/tables/public.students/meta", params=params).json()
    assert meta["table"]["qualified_name"] == "public.students" and meta["row_count"] == 45
    assert meta["referenced_by"] == [{"schema": "public", "table": "enrollments", "columns": ["student_id"],
                                      "ref_columns": ["student_id"], "constraint": "enrollments_student_id_fkey"}]
    assert meta["permissions"] == {"can_browse": True, "can_request_mutation": True, "can_approve": True}
    assert meta["editable"] is True and meta["editable_reason"] is None
    rules = {r["column"]: r for r in meta["column_rules"]}
    assert rules["student_id"]["editable"] is False and "Primary key" in rules["student_id"]["reason"]
    assert rules["email"] == {"column": "email", "editable": True, "reason": None}
    viewer = viewer_client.get("/tables/public.students/meta", params=params).json()
    assert viewer["permissions"] == {"can_browse": True, "can_request_mutation": False, "can_approve": False}


def test_export_csv(demo_client):
    response = demo_client.get("/tables/public.students/export", params={
        "connection_id": demo_client.context["connection_id"], "sort": "student_id",
        "filters": json.dumps([{"column": "department_id", "op": "eq", "value": 1}])})
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/csv")
    assert response.headers["content-disposition"] == 'attachment; filename="public.students.csv"'
    assert response.headers["x-queryflow-truncated"] == "false"
    rows = list(csv.reader(io.StringIO(response.text)))
    assert rows[0] == ["student_id", "student_name", "email", "department_id", "cgpa", "created_at"]
    assert rows[1][:2] == ["1", "Rahim Ahmed"] and all(r[3] == "1" for r in rows[1:])
    expected = rows_of(demo_client, "public.students", filters=[{"column": "department_id", "op": "eq", "value": 1}])
    assert len(rows) - 1 == expected["total_rows"]
    assert any(e["target_id"] == "public.students" for e in audit_events(demo_client, event_type="table.exported"))


def test_export_is_capped(demo_client, monkeypatch):
    monkeypatch.setattr(get_settings(), "export_max_rows", 10)
    response = demo_client.get("/tables/public.enrollments/export",
                               params={"connection_id": demo_client.context["connection_id"]})
    assert response.headers["x-queryflow-truncated"] == "true"
    assert len(list(csv.reader(io.StringIO(response.text)))) == 11


# ---- query builder --------------------------------------------------------------------------------

def _build(client, **body):
    return client.post("/query-builder/sql", json={"connection_id": client.context["connection_id"], **body})


def _col(table: str, column: str, **extra) -> dict:
    return {"table": table, "column": column, **extra}


JOIN = {"type": "inner", "table": "public.departments",
        "on": [{"left": _col("public.students", "department_id"), "right": _col("public.departments", "department_id")}]}


def test_builder_join_aggregate_matches_contract_and_runs(viewer_client):
    response = _build(
        viewer_client, base_table="public.students",
        columns=[_col("public.departments", "department_name"),
                 _col("public.students", "student_id", aggregate="count", alias="student_count"),
                 _col("public.students", "cgpa", aggregate="avg", alias="avg_cgpa")],
        joins=[JOIN], filters=[{**_col("public.students", "cgpa"), "op": "gte", "value": 3.0}],
        group_by=[_col("public.departments", "department_name")], order_by=[{"alias": "avg_cgpa", "dir": "desc"}],
        limit=100)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["sql"] == (
        "SELECT\n  d.department_name,\n  COUNT(s.student_id) AS student_count,\n  AVG(s.cgpa) AS avg_cgpa\n"
        "FROM public.students AS s\nJOIN public.departments AS d\n  ON s.department_id = d.department_id\n"
        "WHERE\n  s.cgpa >= 3.0\nGROUP BY\n  d.department_name\nORDER BY\n  avg_cgpa DESC\nLIMIT 100")
    assert body["policy"]["status"] == "allowed" and body["warnings"] == []
    assert body["tables_used"] == ["public.students", "public.departments"]
    result = execute(viewer_client, body["sql"], source="builder").json()
    assert {r[0] for r in result["rows"]} == {"CSE", "EEE", "BBA"}
    assert sum(r[1] for r in result["rows"]) <= 45


def test_builder_select_star_auto_group_and_literals(demo_client):
    star = _build(demo_client, base_table="students", columns=[]).json()
    assert star["sql"] == "SELECT\n  *\nFROM public.students AS s\nLIMIT 100"
    auto = _build(demo_client, base_table="public.students",
                  columns=[_col("public.students", "department_id"),
                           _col("public.students", "student_id", aggregate="count_distinct", alias="n")]).json()
    assert "GROUP BY\n  s.department_id" in auto["sql"] and "COUNT(DISTINCT s.student_id) AS n" in auto["sql"]
    assert any("GROUP BY" in w for w in auto["warnings"])
    hostile = _build(demo_client, base_table="public.students", distinct=True,
                     columns=[_col("public.students", "student_name")],
                     filters=[{**_col("public.students", "student_name"), "op": "eq", "value": "O'Brien; DROP TABLE x"},
                              {**_col("public.students", "student_id"), "op": "in", "value": [1, 2]},
                              {**_col("public.students", "email"), "op": "is_not_null"},
                              {**_col("public.students", "student_id"), "op": "contains", "value": "1"}],
                     order_by=[{**_col("public.students", "student_name"), "dir": "asc"}], limit=10).json()
    assert "'O''Brien; DROP TABLE x'" in hostile["sql"] and "SELECT DISTINCT" in hostile["sql"]
    assert "NOT s.email IS NULL" in hostile["sql"] or "s.email IS NOT NULL" in hostile["sql"]
    assert "CAST(s.student_id AS TEXT) ILIKE '%1%'" in hostile["sql"]
    assert execute(demo_client, hostile["sql"], source="builder").json()["rows"] == []
    left = _build(demo_client, base_table="public.departments",
                  columns=[_col("public.departments", "department_name"), _col("public.students", "student_name")],
                  joins=[{"type": "left", "table": "public.students",
                          "on": [{"left": _col("public.departments", "department_id"),
                                  "right": _col("public.students", "department_id")}]}]).json()
    assert "LEFT JOIN public.students AS s" in left["sql"]
    assert execute(demo_client, left["sql"]).status_code == 200


def test_builder_errors(demo_client, other_workspace_client):
    def error(**body):
        response = _build(demo_client, **body)
        return response.status_code, response.json()["error"]["code"]

    students = [_col("public.students", "student_name")]
    assert error(base_table="public.nope", columns=[]) == (404, "TABLE_NOT_FOUND")
    assert error(base_table="pg_catalog.pg_class", columns=[]) == (404, "TABLE_NOT_FOUND")
    assert error(base_table="public.students", columns=[_col("public.students", "nope")]) == (400, "UNKNOWN_COLUMN")
    assert error(base_table="public.students", columns=[_col("public.courses", "course_name")]) == (400, "BAD_REQUEST")
    assert error(base_table="public.students", columns=[], joins=[JOIN]) == (400, "BAD_REQUEST")
    assert error(base_table="public.students", columns=students, joins=[JOIN, JOIN]) == (400, "BAD_REQUEST")
    assert error(base_table="public.students", columns=[_col("public.students", "cgpa", alias="select")]) == (
        400, "BAD_REQUEST")
    assert error(base_table="public.students", columns=[_col("public.students", "cgpa", alias="x; drop")]) == (
        400, "BAD_REQUEST")
    assert error(base_table="public.students",
                 columns=[_col("public.students", "student_name", aggregate="sum")]) == (400, "BAD_REQUEST")
    assert error(base_table="public.students", columns=students,
                 filters=[{**_col("public.students", "cgpa"), "op": "gt", "value": "abc"}]) == (400, "INVALID_FILTER")
    assert error(base_table="public.students", columns=students, order_by=[{"alias": "nope", "dir": "asc"}]) == (
        400, "BAD_REQUEST")
    assert error(base_table="public.students", columns=students, limit=get_settings().sql_max_rows + 1) == (
        400, "BAD_REQUEST")
    assert error(base_table="public.students", columns=students, order_by=[{"dir": "asc"}])[0] == 422
    assert error(base_table="public.students", columns=students, having="1=1")[0] == 422
    foreign = other_workspace_client.post("/query-builder/sql", json={
        "connection_id": demo_client.context["connection_id"], "base_table": "public.students", "columns": []})
    assert foreign.status_code == 404

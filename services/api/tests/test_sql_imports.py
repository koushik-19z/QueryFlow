"""CSV / Excel import: parsing, type inference, RBAC, atomic commit and failure handling."""

from __future__ import annotations

import io
from datetime import date, datetime, timezone
from decimal import Decimal

import pytest
from conftest import AuthedClient
from sql_helpers import (
    audit_events,
    commit_body,
    drop_sandbox_table,
    execute,
    refresh_schema,
    rows_of,
    unique,
    upload,
)

from app.services.imports import convert, file_type_of, infer_type, parse_upload

CSV = (
    "Student Name,Age,GPA,Enrolled On,Active,Last Seen,Select,Notes\n"
    "Asha Rahman,21,3.75,2024-01-15,yes,2024-05-01 10:30:00,a,first\n"
    "Imran Khan,23,3.10,2024-02-01,no,2024-05-02 08:00:00,b,\n"
    "\"O'Brien, Pat\",19,2.9,2023-09-10,YES,2024-05-03T23:59:59,c,=HYPERLINK(\"http://x\")\n"
)


@pytest.fixture(scope="module")
def editor(client, demo, _make_user_factory) -> AuthedClient:
    user = _make_user_factory("editor", demo["workspace_id"])
    return AuthedClient(client, user["headers"], **demo, user=user["user"])


@pytest.fixture()
def created(demo_client):
    """Names of sandbox tables to drop after the test."""
    names: list[str] = []
    yield names
    for name in names:
        drop_sandbox_table(name)
    refresh_schema(demo_client)


def _commit(client, body: dict):
    return client.post("/imports/csv/commit", json=body)


def _error(response) -> tuple[int, str]:
    return response.status_code, response.json()["error"]["code"]


# ---- unit: inference and conversion ---------------------------------------------------------------

@pytest.mark.parametrize("values,expected", [
    (["1", "-2", "+30", None], "integer"),
    (["1", "3000000000"], "bigint"),
    (["1", "99999999999999999999"], "numeric"),   # 20 digits: beyond bigint
    (["9223372036854775808"], "numeric"),         # 19 digits, beyond bigint
    (["1.5", "2", ".5", "3."], "numeric"),
    (["007", "012"], "text"),                     # leading zeros are identifiers
    (["0", "10"], "integer"),
    (["0.5", "00.5"], "text"),
    (["true", "No", "Y", "f"], "boolean"),
    (["1", "0"], "integer"),                      # not silently boolean
    (["2024-01-15", "2023-12-31"], "date"),
    (["2024-02-30"], "text"),                     # not a real date
    (["2024-01-15", "2024-01-16 10:00"], "timestamp"),
    (["2024-01-15T10:00:00Z", "2024-01-15 10:00:00+06:00"], "timestamptz"),
    (["2024-01-15 10:00:00", "2024-01-15 10:00:00Z"], "text"),
    (["abc", "1"], "text"),
    ([None, None], "text"),
    ([], "text"),
])
def test_infer_type(values, expected):
    assert infer_type(values) == expected


def test_convert_values():
    assert convert(None, "integer") is None
    assert convert("42", "integer") == 42 and convert("-7", "bigint") == -7
    assert convert("1,234,567.50", "numeric") == Decimal("1234567.50")
    assert convert("3.14", "numeric") == Decimal("3.14")
    assert convert("YES", "boolean") is True and convert("0", "boolean") is False
    assert convert("2024-01-15", "date") == date(2024, 1, 15)
    assert convert("2024-01-15 10:30", "timestamp") == datetime(2024, 1, 15, 10, 30)
    assert convert("2024-01-15T10:30:00Z", "timestamptz") == datetime(2024, 1, 15, 10, 30, tzinfo=timezone.utc)
    assert convert("2024-01-15 10:30:00", "timestamptz").tzinfo is timezone.utc
    assert convert("x; DROP TABLE students", "text") == "x; DROP TABLE students"
    for value, type_name in [("1.5", "integer"), ("3000000000", "integer"), ("abc", "numeric"), ("NaN", "numeric"),
                             ("maybe", "boolean"), ("15/01/2024", "date"), ("2024-13-01", "date"),
                             ("2024-01-15T10:00:00Z", "timestamp"), ("soon", "timestamptz"), ("1", "jsonb")]:
        with pytest.raises(ValueError):
            convert(value, type_name)


def test_parse_upload_variants():
    semicolon = parse_upload(b"a;b\n1;2,5\n3;4\n", "x.csv")
    assert semicolon.headers == ["a", "b"] and semicolon.rows == [["1", "2,5"], ["3", "4"]]
    tsv = parse_upload(b"a\tb\n1\t2\n", "x.tsv")
    assert tsv.file_type == "tsv" and tsv.rows == [["1", "2"]]
    piped = parse_upload(b"a,b|c\n1,2|3\n", "x.csv", delimiter="pipe")
    assert piped.headers == ["a,b", "c"]
    headless = parse_upload(b"1,2\n3,4\n", "x.csv", has_header=False)
    assert headless.headers == ["column_1", "column_2"] and len(headless.rows) == 2
    bom = parse_upload(b"\xef\xbb\xbf" + "name,n\nZo\u00eb,1\n".encode(), "x.csv")
    assert bom.headers == ["name", "n"] and bom.rows == [["Zo\u00eb", "1"]]
    latin = parse_upload("name\nJos\xe9\n".encode("cp1252"), "x.csv")
    assert latin.rows == [["José"]] and any("Windows-1252" in w for w in latin.warnings)
    ragged = parse_upload(b"a,b,c\n1\n\n ,, \n2,3,4\n", "x.csv")
    assert ragged.rows == [["1", None, None], ["2", "3", "4"]] and ragged.warnings
    assert file_type_of("Data.XLSX") == "xlsx" and file_type_of("notes.txt") == "csv"


# ---- preview --------------------------------------------------------------------------------------

def test_preview_csv(editor):
    response = upload(editor, CSV, "Student List (2024).csv")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["file_type"] == "csv" and body["row_count"] == 3 and body["sheet_names"] is None
    assert body["suggested_table_name"] == "student_list_2024"
    columns = {c["source_name"]: c for c in body["columns"]}
    assert [c["name"] for c in body["columns"]][:6] == ["student_name", "age", "gpa", "enrolled_on", "active",
                                                        "last_seen"]
    assert {k: v["inferred_type"] for k, v in columns.items()} == {
        "Student Name": "text", "Age": "integer", "GPA": "numeric", "Enrolled On": "date", "Active": "boolean",
        "Last Seen": "timestamp", "Select": "text", "Notes": "text"}
    assert columns["Select"]["name"] != "select"  # reserved words never become identifiers
    assert columns["Notes"]["nullable"] is True and columns["Notes"]["null_count"] == 1
    assert columns["Age"]["nullable"] is False and columns["Age"]["sample_values"] == ["21", "23", "19"]
    assert body["sample_rows"][2][0] == "O'Brien, Pat"
    assert "numeric" in body["allowed_types"] and body["expires_at"]
    assert any("Notes" in w for w in body["warnings"])
    events = [e for e in audit_events(editor, event_type="import.previewed") if e["target_id"] == body["import_id"]]
    assert events and events[0]["metadata"]["row_count"] == 3


def test_preview_xlsx(editor):
    import openpyxl

    workbook = openpyxl.Workbook()
    first = workbook.active
    first.title = "Scores"
    first.append(["name", "score", "taken", "passed", "ratio"])
    first.append(["Asha", 91, date(2024, 3, 1), True, 0.5])
    first.append(["Imran", 78, date(2024, 3, 2), False, "=1/3"])  # formula: never evaluated
    second = workbook.create_sheet("Other")
    second.append(["k", "v"])
    second.append(["a", 1])
    buffer = io.BytesIO()
    workbook.save(buffer)

    body = upload(editor, buffer.getvalue(), "scores.xlsx").json()
    assert body["file_type"] == "xlsx" and body["sheet_names"] == ["Scores", "Other"] and body["row_count"] == 2
    types = {c["name"]: c["inferred_type"] for c in body["columns"]}
    assert types["name"] == "text" and types["score"] == "integer" and types["taken"] == "date"
    assert types["passed"] == "boolean"
    assert body["sample_rows"][0][:4] == ["Asha", "91", "2024-03-01", "true"]
    assert body["sample_rows"][1][4] is None  # an unevaluated formula has no cached value
    other = upload(editor, buffer.getvalue(), "scores.xlsx", sheet="Other").json()
    assert [c["name"] for c in other["columns"]] == ["k", "v"] and other["row_count"] == 1
    assert _error(upload(editor, buffer.getvalue(), "scores.xlsx", sheet="Nope")) == (400, "BAD_REQUEST")


def test_preview_rejects_bad_files(editor, viewer_client, other_workspace_client):
    assert _error(upload(editor, "a,b\n1,2\n", "payload.exe")) == (400, "INVALID_FILE")
    assert _error(upload(editor, "a,b\n1,2\n", "data.xls")) == (400, "INVALID_FILE")
    assert _error(upload(editor, b"", "empty.csv")) == (400, "INVALID_FILE")
    assert _error(upload(editor, "a,b\n", "header_only.csv")) == (400, "INVALID_FILE")
    assert _error(upload(editor, b"PK\x03\x04 not really", "data.csv")) == (400, "INVALID_FILE")
    assert _error(upload(editor, b"name\nplain text\n", "fake.xlsx")) == (400, "INVALID_FILE")
    assert _error(upload(editor, b"PK\x03\x04" + b"\x00" * 64, "broken.xlsx")) == (400, "INVALID_FILE")
    assert _error(upload(editor, b"a,b\n1,\x00\n", "nul.csv")) == (400, "INVALID_FILE")
    assert _error(upload(editor, ",".join(f"c{i}" for i in range(101)) + "\n" + ",".join(["1"] * 101) + "\n",
                         "wide.csv")) == (400, "INVALID_FILE")
    too_many = "n\n" + "\n".join(str(i) for i in range(5001)) + "\n"
    rejected = upload(editor, too_many, "long.csv")
    assert _error(rejected) == (400, "INVALID_FILE") and "5000 rows" in rejected.json()["error"]["message"]
    assert upload(editor, "n\n" + "\n".join(str(i) for i in range(5000)) + "\n", "max.csv").status_code == 200
    big = upload(editor, b"n\n" + b"1234567\n" * 700_000, "big.csv")
    assert _error(big) == (413, "PAYLOAD_TOO_LARGE")
    assert _error(upload(editor, "a,b\n1,2\n", "x.csv", delimiter="x")) == (400, "BAD_REQUEST")
    denied = [e for e in audit_events(editor, event_type="import.previewed", outcome="denied")]
    assert denied and denied[0]["metadata"]["reason"]

    assert _error(upload(viewer_client, "a\n1\n", "x.csv")) == (403, "INSUFFICIENT_ROLE")
    foreign = other_workspace_client.post(
        "/imports/csv/preview",
        data={"workspace_id": editor.context["workspace_id"], "connection_id": editor.context["connection_id"]},
        files={"file": ("x.csv", io.BytesIO(b"a\n1\n"), "text/csv")})
    assert foreign.status_code == 404
    mixed = other_workspace_client.post(
        "/imports/csv/preview",
        data={"workspace_id": other_workspace_client.context["workspace_id"],
              "connection_id": editor.context["connection_id"]},
        files={"file": ("x.csv", io.BytesIO(b"a\n1\n"), "text/csv")})
    assert mixed.status_code == 404
    assert editor.post("/imports/csv/preview", data={"workspace_id": editor.context["workspace_id"],
                                                     "connection_id": editor.context["connection_id"]},
                       ).status_code == 422  # no file


# ---- commit ---------------------------------------------------------------------------------------

def test_commit_creates_a_sandbox_table_atomically(editor, demo_client, viewer_client, created):
    preview = upload(editor, CSV, "people.csv").json()
    table = unique("people")
    body = commit_body(demo_client, preview, table)
    assert _error(_commit(editor, body)) == (403, "INSUFFICIENT_ROLE")       # editors preview, admins commit
    assert _error(_commit(viewer_client, body)) == (403, "INSUFFICIENT_ROLE")

    created.append(table)
    response = _commit(demo_client, body)
    assert response.status_code == 201, response.text
    done = response.json()
    assert done["table"] == f"sandbox.{table}" and done["rows_inserted"] == 3 and done["rolled_back"] is False
    assert done["ddl_sql"].startswith(f"CREATE TABLE sandbox.{table} (\n  id BIGINT GENERATED ALWAYS AS IDENTITY")
    assert "age INTEGER NOT NULL" in done["ddl_sql"] and "notes TEXT" in done["ddl_sql"]

    schema = demo_client.get(f"/connections/{demo_client.context['connection_id']}/schema").json()
    assert schema["version"] == done["schema_version"]
    meta = demo_client.get(f"/tables/sandbox.{table}/meta",
                           params={"connection_id": demo_client.context["connection_id"]}).json()
    assert meta["row_count"] == 3 and meta["table"]["primary_key"] == ["id"] and meta["editable"] is True
    types = {c["name"]: c["type"] for c in meta["table"]["columns"]}
    assert types["age"] == "integer" and types["gpa"] == "numeric" and types["enrolled_on"] == "date"
    assert types["active"] == "boolean" and types["last_seen"].startswith("timestamp")

    # readable by the reader role, values typed, hostile text stored as plain data
    result = execute(viewer_client, f"SELECT student_name, age, gpa, enrolled_on, active, notes "
                                    f"FROM sandbox.{table} ORDER BY id").json()
    assert result["rows"] == [["Asha Rahman", 21, 3.75, "2024-01-15", True, "first"],
                              ["Imran Khan", 23, 3.1, "2024-02-01", False, None],
                              ["O'Brien, Pat", 19, 2.9, "2023-09-10", True, '=HYPERLINK("http://x")']]
    assert rows_of(demo_client, "public.students")["total_rows"] == 45

    run = demo_client.get(f"/history/{done['run_id']}").json()
    assert run["run_type"] == "import" and run["source"] == "import" and run["status"] == "succeeded"
    assert run["row_count"] == 3 and run["tables_used"] == [f"sandbox.{table}"] and run["replayable"] is False
    committed = [e for e in audit_events(demo_client, event_type="import.committed")
                 if e["metadata"].get("table") == f"sandbox.{table}"]
    assert committed and committed[0]["metadata"]["rows_inserted"] == 3

    # the stored upload is single-use, and the name is now taken
    assert _error(_commit(demo_client, body)) == (404, "NOT_FOUND")
    again = upload(editor, CSV, "people.csv").json()
    conflict = _commit(demo_client, commit_body(demo_client, again, table))
    assert _error(conflict) == (409, "TABLE_ALREADY_EXISTS")
    assert conflict.json()["error"]["details"]["tables"] == [f"sandbox.{table}"]


def test_commit_column_choices(demo_client, created):
    preview = upload(demo_client, CSV, "choices.csv").json()
    table = unique("choices")
    columns = [
        {"source_name": "Student Name", "name": "full_name", "type": "text", "nullable": False},
        {"source_name": "Age", "name": "age_text", "type": "text"},
        {"source_name": "GPA", "name": "gpa", "type": "numeric"},
        {"source_name": "Notes", "name": "notes", "type": "text", "include": False},
    ]
    created.append(table)
    done = _commit(demo_client, commit_body(demo_client, preview, table, columns=columns, add_id_column=False))
    assert done.status_code == 201, done.text
    assert done.json()["ddl_sql"] == (f"CREATE TABLE sandbox.{table} (\n  full_name TEXT NOT NULL,\n"
                                      f"  age_text TEXT,\n  gpa NUMERIC\n)")
    result = execute(demo_client, f"SELECT * FROM sandbox.{table} ORDER BY full_name").json()
    assert [c["name"] for c in result["columns"]] == ["full_name", "age_text", "gpa"]
    assert result["rows"][0] == ["Asha Rahman", "21", 3.75]
    meta = demo_client.get(f"/tables/sandbox.{table}/meta",
                           params={"connection_id": demo_client.context["connection_id"]}).json()
    assert meta["table"]["primary_key"] == [] and meta["editable"] is False and meta["editable_reason"]


def test_commit_validation_failures_create_nothing(demo_client, other_workspace_client, created):
    preview = upload(demo_client, CSV, "strict.csv").json()
    table = unique("strict")
    good = commit_body(demo_client, preview, table)

    def with_column(index: int, **changes) -> dict:
        columns = [dict(c) for c in good["columns"]]
        columns[index].update(changes)
        return {**good, "columns": columns}

    assert _error(_commit(demo_client, {**good, "confirm": False})) == (400, "BAD_REQUEST")
    for name in ("Students", "drop table", "select", "pg_stuff", "1abc", "a" * 64, 'x"; DROP TABLE students; --'):
        response = _commit(demo_client, {**good, "table_name": name})
        assert response.status_code in (400, 422), (name, response.text)
    assert _error(_commit(demo_client, {**good, "table_name": "public.students"})) == (400, "BAD_REQUEST")
    assert _error(_commit(demo_client, with_column(0, name="Bad Name"))) == (400, "BAD_REQUEST")
    assert _error(_commit(demo_client, with_column(0, name="table"))) == (400, "BAD_REQUEST")
    assert _error(_commit(demo_client, with_column(0, name="age"))) == (400, "BAD_REQUEST")       # duplicate
    assert _error(_commit(demo_client, with_column(0, name="id"))) == (400, "BAD_REQUEST")        # clashes with id
    assert _error(_commit(demo_client, with_column(0, type="jsonb"))) == (400, "BAD_REQUEST")
    assert _error(_commit(demo_client, with_column(0, type="text); DROP TABLE x; --"))) == (400, "BAD_REQUEST")
    assert _error(_commit(demo_client, with_column(0, source_name="Missing"))) == (400, "BAD_REQUEST")
    assert _error(_commit(demo_client, {**good, "columns": [
        {**c, "include": False} for c in good["columns"]]})) == (400, "BAD_REQUEST")
    assert _commit(demo_client, {**good, "columns": []}).status_code == 422
    assert _commit(demo_client, {**good, "extra": 1}).status_code == 422

    bad_types = _commit(demo_client, with_column(0, type="integer"))  # names are not integers
    assert _error(bad_types) == (400, "IMPORT_VALIDATION_FAILED")
    details = bad_types.json()["error"]["details"]
    assert details["error_count"] == 3 and details["rolled_back"] is False
    assert details["errors"][0]["row"] == 1 and details["errors"][0]["column"] == "student_name"
    assert "Asha Rahman" in details["errors"][0]["message"]
    not_null = _commit(demo_client, with_column(7, nullable=False))  # Notes has an empty cell
    assert _error(not_null) == (400, "IMPORT_VALIDATION_FAILED")
    assert not_null.json()["error"]["details"]["errors"][0]["row"] == 2

    # another workspace cannot use this upload, and unknown ids are 404
    foreign = _commit(other_workspace_client, {**good, "connection_id": other_workspace_client.context[
        "connection_id"]})
    assert _error(foreign) == (404, "NOT_FOUND")
    assert _error(_commit(demo_client, {**good, "import_id": "00000000-0000-0000-0000-000000000000"})) == (
        404, "NOT_FOUND")

    # nothing was created by any of the failures; the upload is still usable once corrected
    refreshed = refresh_schema(demo_client)
    assert not any(t["name"] == table for s in refreshed["snapshot"]["schemas"] for t in s["tables"])
    created.append(table)
    assert _commit(demo_client, good).status_code == 201


def test_expired_upload_is_not_usable(demo_client, db):
    from datetime import timedelta

    from app.models import UploadedAsset

    preview = upload(demo_client, "a,b\n1,2\n", "old.csv").json()
    asset = db.get(UploadedAsset, preview["import_id"])
    assert asset is not None and asset.kind == "import" and asset.file_name == "old.csv"
    asset.created_at = asset.created_at - timedelta(hours=3)
    asset.retention_until = asset.retention_until - timedelta(hours=3)
    db.commit()
    table = unique("old")
    assert _error(_commit(demo_client, commit_body(demo_client, preview, table))) == (404, "NOT_FOUND")
    # the next preview purges expired uploads of the workspace
    assert upload(demo_client, "a\n1\n", "fresh.csv").status_code == 200
    db.expire_all()
    assert db.get(UploadedAsset, preview["import_id"]) is None


def test_database_failure_rolls_back_the_whole_import(demo_client, monkeypatch):
    """A failure after CREATE TABLE (here: the GRANT) must leave no table behind."""
    from app.services import imports

    preview = upload(demo_client, "a,b\n1,2\n3,4\n", "rollback.csv").json()
    table = unique("rollback")
    monkeypatch.setattr(imports, "_role_name", lambda url, fallback: "role_that_does_not_exist")
    try:
        response = _commit(demo_client, commit_body(demo_client, preview, table))
        assert _error(response) == (400, "DDL_EXECUTION_FAILED")
        details = response.json()["error"]["details"]
        assert details["rolled_back"] is True and details["pg_code"] == "42704"
        run = demo_client.get(f"/history/{details['run_id']}").json()
        assert run["status"] == "rolled_back" and run["run_type"] == "import"
        failed = [e for e in audit_events(demo_client, event_type="import.failed")
                  if e["metadata"].get("table") == f"sandbox.{table}"]
        assert failed and failed[0]["outcome"] == "error" and failed[0]["metadata"]["rolled_back"] is True
        monkeypatch.undo()
        refreshed = refresh_schema(demo_client)
        assert not any(t["name"] == table for s in refreshed["snapshot"]["schemas"] for t in s["tables"])
        denied = execute(demo_client, f"SELECT * FROM sandbox.{table}")
        assert denied.status_code == 403
    finally:
        drop_sandbox_table(table)

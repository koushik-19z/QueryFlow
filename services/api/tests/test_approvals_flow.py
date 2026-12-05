"""Mutation preview, approval workflow, RBAC, re-validation and truthful execution reporting."""

from __future__ import annotations

import pytest
from conftest import AuthedClient
from sql_helpers import (
    audit_events,
    drop_sandbox_table,
    execute,
    import_table,
    preview_mutation,
    refresh_schema,
    request_approval,
    rows_of,
)


@pytest.fixture(scope="module")
def editor(client, demo, _make_user_factory) -> AuthedClient:
    user = _make_user_factory("editor", demo["workspace_id"])
    return AuthedClient(client, user["headers"], **demo, user=user["user"])


@pytest.fixture(scope="module")
def admin(client, demo, _make_user_factory) -> AuthedClient:
    user = _make_user_factory("admin", demo["workspace_id"])
    return AuthedClient(client, user["headers"], **demo, user=user["user"])


@pytest.fixture(scope="module")
def sandbox_table(demo_client):
    """sandbox.<name>(id, label, amount) with 30 rows, created through the import API."""
    name = import_table(demo_client, rows=30)
    yield name
    drop_sandbox_table(name)
    refresh_schema(demo_client)


def _student(client, student_id: int) -> list:
    return rows_of(client, "public.students", filters=[{"column": "student_id", "op": "eq", "value": student_id}])[
        "rows"][0]


def _approve(client, approval_id: str, **body):
    return client.post(f"/approvals/{approval_id}/approve", json=body)


# ---- preview --------------------------------------------------------------------------------------

def test_preview_row_update_shape(editor):
    current = _student(editor, 3)
    response = preview_mutation(editor, {"kind": "row_update", "table": "public.students",
                                         "primary_key": {"student_id": 3},
                                         "changes": {"email": "samira.akter@example.test"}})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["kind"] == "row_update" and body["statement_type"] == "update"
    assert body["target_table"] == "public.students"
    assert body["sql"] == "UPDATE public.students SET email = 'samira.akter@example.test' WHERE student_id = 3"
    assert body["parameterized_sql"] == "UPDATE public.students SET email = :v_email WHERE student_id = :pk_student_id"
    assert body["parameters"] == [
        {"name": "v_email", "value": "samira.akter@example.test", "type": "character varying(160)"},
        {"name": "pk_student_id", "value": 3, "type": "integer"}]
    assert body["affected_rows_estimate"] == 1 and body["estimate_method"] == "exact_count"
    assert body["risk"] == "low" and body["requires_typed_confirmation"] is False
    assert body["confirmation_phrase"] is None
    assert body["before_rows"]["rows"] == [current] and body["before_rows"]["truncated"] is False
    assert body["changes"] == [{"column": "email", "before": current[2], "after": "samira.akter@example.test"}]
    assert body["policy"]["status"] == "requires_approval" and body["mutation_hash"].startswith("sha256:")
    assert _student(editor, 3) == current  # a preview changes nothing
    assert any(e["target_id"] == "public.students" for e in audit_events(editor, event_type="mutation.previewed"))


def test_preview_kinds_and_risk(editor, sandbox_table):
    table = f"sandbox.{sandbox_table}"
    insert = preview_mutation(editor, {"kind": "row_insert", "table": table,
                                       "values": {"label": "new", "amount": 5}}).json()
    assert insert["statement_type"] == "insert" and insert["risk"] == "low"
    assert insert["estimate_method"] == "values_count" and insert["affected_rows_estimate"] == 1
    assert insert["before_rows"]["rows"] == [] and "changes" not in insert
    assert insert["sql"] == f"INSERT INTO {table} (label, amount) VALUES ('new', 5)"

    delete = preview_mutation(editor, {"kind": "row_delete", "table": table, "primary_key": {"id": 1}}).json()
    assert delete["statement_type"] == "delete" and delete["risk"] == "medium"
    assert delete["affected_rows_estimate"] == 1 and len(delete["before_rows"]["rows"]) == 1

    missing = preview_mutation(editor, {"kind": "row_delete", "table": table, "primary_key": {"id": 99999}}).json()
    assert missing["affected_rows_estimate"] == 0 and "No rows currently match." in missing["warnings"]

    few = preview_mutation(editor, {"kind": "sql", "sql": f"UPDATE {table} SET amount = amount + 1 WHERE id <= 4"}).json()
    assert few["kind"] == "sql" and few["affected_rows_estimate"] == 4 and few["risk"] == "medium"
    assert few["parameters"] == [] and few["sql"] == few["parameterized_sql"]
    assert len(few["before_rows"]["rows"]) == 4

    many = preview_mutation(editor, {"kind": "sql", "sql": f"UPDATE {table} SET amount = 0 WHERE id > 0"}).json()
    assert many["affected_rows_estimate"] == 30 and many["risk"] == "high"
    assert many["requires_typed_confirmation"] is True
    assert many["confirmation_phrase"] == f"update 30 rows in {table}"
    assert many["before_rows"]["truncated"] is True and len(many["before_rows"]["rows"]) == 20

    two = preview_mutation(editor, {"kind": "sql", "sql": f"DELETE FROM {table} WHERE id IN (1, 2)"}).json()
    assert two["risk"] == "high" and two["confirmation_phrase"] == f"delete 2 rows in {table}"

    multi = preview_mutation(editor, {"kind": "sql", "sql": f"INSERT INTO {table} (label, amount) "
                                                            f"VALUES ('a', 1), ('b', 2), ('c', 3)"}).json()
    assert multi["affected_rows_estimate"] == 3 and multi["estimate_method"] == "values_count"
    copy = preview_mutation(editor, {"kind": "sql", "sql": f"INSERT INTO {table} (label, amount) "
                                                           f"SELECT label, amount FROM {table} WHERE id <= 5"}).json()
    assert copy["affected_rows_estimate"] == 5 and copy["estimate_method"] == "exact_count"


def test_preview_errors(editor, viewer_client, other_workspace_client):
    def error(mutation: dict):
        response = preview_mutation(editor, mutation)
        return response.status_code, response.json()["error"]["code"]

    update = {"kind": "row_update", "table": "public.students", "primary_key": {"student_id": 3}}
    assert error({**update, "changes": {"student_id": 9}}) == (400, "BAD_REQUEST")
    assert error({**update, "changes": {}}) == (400, "BAD_REQUEST")
    assert error({**update, "changes": {"nope": 1}}) == (400, "UNKNOWN_COLUMN")
    assert error({**update, "changes": {"cgpa": "excellent"}}) == (400, "INVALID_FILTER")
    assert error({**update, "changes": {"student_name": None}}) == (400, "INVALID_FILTER")
    assert error({**update, "changes": {"student_name": "x" * 121}}) == (400, "INVALID_FILTER")
    assert error({**update, "primary_key": {"email": "a"}, "changes": {"cgpa": 3}}) == (400, "BAD_REQUEST")
    assert error({**update, "table": "public.nope", "changes": {"cgpa": 3}}) == (404, "TABLE_NOT_FOUND")
    assert error({"kind": "row_insert", "table": "public.courses", "values": {"course_code": "X1"}}) == (
        400, "BAD_REQUEST")  # required columns missing
    assert error({"kind": "row_insert", "table": "public.courses",
                  "values": {"course_id": 99, "course_code": "X1", "course_name": "n", "credits": 3}}) == (
        400, "BAD_REQUEST")  # identity column
    assert error({"kind": "row_update", "table": "public.students", "changes": {"cgpa": 3}})[0] == 422
    assert error({"kind": "sql", "sql": "x", "table": "public.students"})[0] == 422

    for sql, code in [("SELECT * FROM students", None),
                      ("UPDATE students SET cgpa = 4", "MISSING_WHERE"),
                      ("DELETE FROM students WHERE 1 = 1", "MISSING_WHERE"),
                      ("DROP TABLE students", "STATEMENT_NOT_ALLOWED"),
                      ("UPDATE students SET cgpa = 4 WHERE student_id = 1; DELETE FROM enrollments WHERE true",
                       "MULTIPLE_STATEMENTS"),
                      ("UPDATE students SET nope = 1 WHERE student_id = 1", "UNKNOWN_COLUMN"),
                      ("UPDATE pg_catalog.pg_class SET relname = 'x' WHERE oid = 1", "SYSTEM_CATALOG_ACCESS"),
                      ("WITH d AS (DELETE FROM enrollments WHERE enrollment_id = 1 RETURNING 1) "
                       "UPDATE students SET cgpa = 1 WHERE student_id = 1", "STATEMENT_NOT_ALLOWED")]:
        response = preview_mutation(editor, {"kind": "sql", "sql": sql})
        assert response.status_code == 403, (sql, response.text)
        details = response.json()["error"]
        assert details["code"] == "POLICY_DENIED"
        if code:
            assert code in [v["code"] for v in details["details"]["policy"]["violations"]], sql

    viewer = preview_mutation(viewer_client, {**update, "changes": {"cgpa": 3}})
    assert viewer.status_code == 403 and viewer.json()["error"]["code"] == "INSUFFICIENT_ROLE"
    foreign = other_workspace_client.post("/mutations/preview", json={
        "connection_id": editor.context["connection_id"], **update, "changes": {"cgpa": 3}})
    assert foreign.status_code == 404


# ---- workflow -------------------------------------------------------------------------------------

def test_editor_requests_admin_approves_and_everything_is_audited(editor, admin, viewer_client, demo_client,
                                                                   other_workspace_client):
    original = _student(demo_client, 44)
    mutation = {"kind": "row_update", "table": "public.students", "primary_key": {"student_id": 44},
                "changes": {"cgpa": 2.22}}
    approval = request_approval(editor, mutation, purpose="Registrar corrected the CGPA.")
    assert approval["status"] == "pending" and approval["kind"] == "mutation"
    assert approval["requested_by"]["id"] == editor.context["user"]["id"] and approval["reviewer"] is None
    assert approval["preview"]["affected_rows_estimate"] == 1 and approval["preview_error"] is None
    assert approval["parameterized_sql"].startswith("UPDATE public.students SET cgpa = :v_cgpa")
    assert _student(demo_client, 44) == original  # requesting changes nothing

    # RBAC: editors request, viewers read, only admin+ decide
    for client_ in (editor, viewer_client):
        denied = _approve(client_, approval["id"])
        assert denied.status_code == 403 and denied.json()["error"]["code"] == "INSUFFICIENT_ROLE"
        assert client_.post(f"/approvals/{approval['id']}/reject", json={"reason": "no thanks"}).status_code == 403
    blocked = viewer_client.post("/approvals", json={
        "workspace_id": viewer_client.context["workspace_id"], "connection_id": viewer_client.context["connection_id"],
        "purpose": "viewer tries", "mutation": mutation, "mutation_hash": approval["preview"]["mutation_hash"]})
    assert blocked.status_code == 403
    assert viewer_client.get(f"/approvals/{approval['id']}").json()["status"] == "pending"
    listed = viewer_client.get("/approvals", params={"workspace_id": viewer_client.context["workspace_id"],
                                                     "status": "pending"}).json()
    summary = next(a for a in listed["items"] if a["id"] == approval["id"])
    assert "preview" not in summary and "parameters" not in summary
    assert other_workspace_client.get(f"/approvals/{approval['id']}").status_code == 404
    assert _approve(other_workspace_client, approval["id"]).status_code == 404
    assert _student(demo_client, 44) == original

    done = _approve(admin, approval["id"], reason="Verified with registrar.", expected_affected_rows=1)
    assert done.status_code == 200, done.text
    body = done.json()
    assert body["execution"] == {"status": "succeeded", "run_id": body["execution"]["run_id"], "affected_rows": 1,
                                 "duration_ms": body["execution"]["duration_ms"], "rolled_back": False,
                                 "outcome_known": True, "error": None}
    assert body["approval"]["status"] == "executed" and body["approval"]["decision"] == "approved"
    assert body["approval"]["reviewer"]["id"] == admin.context["user"]["id"]
    assert body["approval"]["affected_rows"] == 1 and body["approval"]["rolled_back"] is False
    assert body["approval"]["preview"] is None
    assert _student(demo_client, 44)[4] == 2.22

    run = admin.get(f"/history/{body['execution']['run_id']}").json()
    assert run["run_type"] == "mutation" and run["status"] == "succeeded" and run["approval_id"] == approval["id"]
    assert run["replayable"] is False and run["source"] == "data_browser"
    events = [e for e in audit_events(demo_client, event_type="approval.") + audit_events(
        demo_client, event_type="mutation.") if e["target_id"] == approval["id"]]
    assert {e["event_type"] for e in events} == {"approval.requested", "approval.approved", "mutation.executed"}
    approved = next(e for e in events if e["event_type"] == "approval.approved")
    assert approved["metadata"]["self_approved"] is False

    # a decided request cannot be decided or replayed again
    again = _approve(admin, approval["id"])
    assert again.status_code == 409 and again.json()["error"]["code"] == "INVALID_STATE"
    assert admin.post(f"/approvals/{approval['id']}/reject", json={"reason": "too late"}).status_code == 409
    assert admin.post(f"/approvals/{approval['id']}/cancel", json={}).status_code == 409

    # restore the seed value; an owner may approve their own request and it is recorded
    restore = request_approval(demo_client, {**mutation, "changes": {"cgpa": original[4]}})
    restored = _approve(demo_client, restore["id"]).json()
    assert restored["execution"]["status"] == "succeeded" and _student(demo_client, 44) == original
    own = next(e for e in audit_events(demo_client, event_type="approval.approved")
               if e["target_id"] == restore["id"])
    assert own["metadata"]["self_approved"] is True


def test_stale_preview_and_request_validation(editor):
    mutation = {"kind": "row_update", "table": "public.students", "primary_key": {"student_id": 5},
                "changes": {"cgpa": 3.0}}
    body = {"workspace_id": editor.context["workspace_id"], "connection_id": editor.context["connection_id"],
            "purpose": "stale check", "mutation": mutation, "mutation_hash": "sha256:" + "0" * 64}
    stale = editor.post("/approvals", json=body)
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "STALE_PREVIEW"
    expected = stale.json()["error"]["details"]["expected"]
    assert expected == preview_mutation(editor, mutation).json()["mutation_hash"]
    assert editor.post("/approvals", json={**body, "purpose": "x"}).status_code == 422
    assert editor.post("/approvals", json={**body, "mutation": {"kind": "sql", "sql": "DROP TABLE students"},
                                           }).status_code == 403
    assert editor.post("/approvals", json={**body, "draft_id": "00000000-0000-0000-0000-000000000000",
                                           "mutation_hash": expected}).status_code == 404


def test_reject_and_cancel(editor, admin, demo, client, _make_user_factory):
    mutation = {"kind": "row_update", "table": "public.students", "primary_key": {"student_id": 6},
                "changes": {"cgpa": 1.0}}
    before = _student(editor, 6)
    first = request_approval(editor, mutation)
    assert admin.post(f"/approvals/{first['id']}/reject", json={}).status_code == 422  # a reason is required
    rejected = admin.post(f"/approvals/{first['id']}/reject", json={"reason": "Value looks wrong."}).json()
    assert rejected["status"] == "rejected" and rejected["decision"] == "rejected"
    assert rejected["decision_reason"] == "Value looks wrong." and rejected["reviewer"]["id"] == admin.context["user"]["id"]
    assert rejected["executed_at"] is None and rejected["run_id"] is None and rejected["preview"] is None
    assert _approve(admin, first["id"]).json()["error"]["code"] == "INVALID_STATE"

    second = request_approval(editor, mutation)
    other_editor = _make_user_factory("editor", demo["workspace_id"])
    stranger = AuthedClient(client, other_editor["headers"], **demo)
    refused = stranger.post(f"/approvals/{second['id']}/cancel", json={})
    assert refused.status_code == 403 and refused.json()["error"]["code"] == "INSUFFICIENT_ROLE"
    cancelled = editor.post(f"/approvals/{second['id']}/cancel", json={}).json()
    assert cancelled["status"] == "cancelled"
    third = request_approval(editor, mutation)
    assert admin.post(f"/approvals/{third['id']}/cancel").json()["status"] == "cancelled"
    assert _student(editor, 6) == before
    types = {e["event_type"] for e in audit_events(admin, event_type="approval.")}
    assert {"approval.rejected", "approval.cancelled"} <= types


def test_database_failure_is_reported_truthfully_and_rolled_back(editor, admin):
    before = _student(editor, 7)
    approval = request_approval(editor, {"kind": "row_update", "table": "public.students",
                                         "primary_key": {"student_id": 7},
                                         "changes": {"email": "rahim@example.test"}})  # unique violation
    response = _approve(admin, approval["id"])
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["execution"]["status"] == "failed" and body["execution"]["rolled_back"] is True
    assert body["execution"]["outcome_known"] is True and body["execution"]["affected_rows"] == 0
    assert body["execution"]["error"]["code"] == "SQL_EXECUTION_ERROR"
    assert body["execution"]["error"]["pg_code"] == "23505"
    assert "students_email_key" in body["execution"]["error"]["message"]
    assert body["approval"]["status"] == "failed" and body["approval"]["rolled_back"] is True
    assert body["approval"]["error_message"]
    assert _student(editor, 7) == before
    run = admin.get(f"/history/{body['execution']['run_id']}").json()
    assert run["status"] == "failed" and run["run_type"] == "mutation"
    failed = [e for e in audit_events(admin, event_type="mutation.failed") if e["target_id"] == approval["id"]]
    assert failed and failed[0]["outcome"] == "error" and failed[0]["metadata"]["rolled_back"] is True

    check = request_approval(editor, {"kind": "row_update", "table": "public.students",
                                      "primary_key": {"student_id": 7}, "changes": {"cgpa": 9.5}})
    result = _approve(admin, check["id"]).json()["execution"]
    assert result["status"] == "failed" and result["rolled_back"] is True  # numeric(3,2) overflow / CHECK
    assert _student(editor, 7) == before


def test_high_risk_needs_typed_confirmation_and_row_guard(editor, admin, sandbox_table):
    table = f"sandbox.{sandbox_table}"
    approval = request_approval(editor, {"kind": "sql", "sql": f"UPDATE {table} SET amount = amount + 1000 "
                                                               f"WHERE id > 0"})
    assert approval["risk"] == "high" and approval["requires_typed_confirmation"] is True
    phrase = approval["confirmation_phrase"]
    assert phrase == f"update 30 rows in {table}"

    for text in (None, "", "update 29 rows in " + table, "yes"):
        wrong = _approve(admin, approval["id"], confirmation_text=text)
        assert wrong.status_code == 400 and wrong.json()["error"]["code"] == "CONFIRMATION_MISMATCH"
        assert wrong.json()["error"]["details"]["expected"] == phrase
    assert execute(admin, f"SELECT max(amount) FROM {table}").json()["rows"] == [[30]]

    guarded = _approve(admin, approval["id"], confirmation_text=phrase, expected_affected_rows=29)
    assert guarded.status_code == 409, guarded.text
    error = guarded.json()["error"]
    assert error["code"] == "AFFECTED_ROWS_CHANGED"
    assert error["details"]["expected"] == 29 and error["details"]["actual"] == 30
    assert error["details"]["rolled_back"] is True
    assert execute(admin, f"SELECT max(amount) FROM {table}").json()["rows"] == [[30]]  # rolled back
    assert admin.get(f"/approvals/{approval['id']}").json()["status"] == "pending"
    rolled = admin.get(f"/history/{error['details']['run_id']}").json()
    assert rolled["status"] == "rolled_back" and rolled["error_code"] == "AFFECTED_ROWS_CHANGED"

    done = _approve(admin, approval["id"], confirmation_text=f"  {phrase.upper()} ")
    assert done.status_code == 200 and done.json()["execution"]["affected_rows"] == 30
    assert execute(admin, f"SELECT min(amount), max(amount) FROM {table}").json()["rows"] == [[1001, 1030]]
    assert admin.get(f"/history/{done.json()['execution']['run_id']}").json()["source"] == "studio"


def test_typed_row_count_is_enforced_when_data_changes_after_review(editor, admin, demo_client):
    table = import_table(demo_client, rows=40)
    try:
        approval = request_approval(editor, {"kind": "sql", "sql": f"DELETE FROM sandbox.{table} WHERE amount > 10"})
        assert approval["confirmation_phrase"] == f"delete 30 rows in sandbox.{table}"
        # the data changes between review and decision
        shrink = request_approval(demo_client, {"kind": "row_delete", "table": f"sandbox.{table}",
                                                "primary_key": {"id": 40}})
        assert _approve(demo_client, shrink["id"]).json()["execution"]["affected_rows"] == 1
        stale = _approve(admin, approval["id"], confirmation_text=f"delete 30 rows in sandbox.{table}")
        assert stale.status_code == 400 and stale.json()["error"]["code"] == "CONFIRMATION_MISMATCH"
        live = admin.get(f"/approvals/{approval['id']}").json()
        assert live["affected_rows_estimate"] == 29
        assert live["confirmation_phrase"] == f"delete 29 rows in sandbox.{table}"
        done = _approve(admin, approval["id"], confirmation_text=live["confirmation_phrase"])
        assert done.json()["execution"]["affected_rows"] == 29
        assert execute(admin, f"SELECT count(*) FROM sandbox.{table}").json()["rows"] == [[10]]
    finally:
        drop_sandbox_table(table)
        refresh_schema(demo_client)


def test_guided_insert_and_delete_execute_with_bound_parameters(editor, admin, sandbox_table):
    table = f"sandbox.{sandbox_table}"
    hostile = "Robert'); DROP TABLE students; --"
    insert = request_approval(editor, {"kind": "row_insert", "table": table,
                                       "values": {"label": hostile, "amount": "77"}})
    inserted = _approve(admin, insert["id"]).json()["execution"]
    assert inserted["status"] == "succeeded" and inserted["affected_rows"] == 1
    found = rows_of(admin, table, filters=[{"column": "label", "op": "eq", "value": hostile}])
    assert found["total_rows"] == 1 and found["rows"][0][2] == 77
    assert rows_of(admin, "public.students")["total_rows"] == 45
    new_id = found["rows"][0][0]
    delete = request_approval(editor, {"kind": "row_delete", "table": table, "primary_key": {"id": new_id}})
    result = _approve(admin, delete["id"]).json()
    assert result["execution"]["status"] == "succeeded" and result["execution"]["affected_rows"] == 1
    assert rows_of(admin, table, filters=[{"column": "id", "op": "eq", "value": new_id}])["total_rows"] == 0


def test_approval_revalidates_against_the_current_schema(editor, admin, demo_client):
    table = import_table(demo_client, rows=3)
    try:
        guided = request_approval(editor, {"kind": "row_update", "table": f"sandbox.{table}",
                                           "primary_key": {"id": 1}, "changes": {"label": "changed"}})
        free = request_approval(editor, {"kind": "sql", "sql": f"UPDATE sandbox.{table} SET amount = 1 WHERE id = 2"})
    finally:
        drop_sandbox_table(table)
    refreshed = refresh_schema(demo_client)
    assert refreshed["changed"] is True
    for approval in (guided, free):
        response = _approve(admin, approval["id"])
        assert response.status_code == 409, response.text
        error = response.json()["error"]
        assert error["code"] == "SCHEMA_CHANGED"
        assert error["details"]["schema_version"] == refreshed["snapshot"]["version"]
        detail = admin.get(f"/approvals/{approval['id']}").json()
        assert detail["status"] == "pending" and detail["preview"] is None and detail["preview_error"]
        assert detail["run_id"] is None
    policy = _approve(admin, free["id"]).json()["error"]["details"]["policy"]
    assert "UNKNOWN_TABLE" in [v["code"] for v in policy["violations"]]
    denied = [e for e in audit_events(admin, event_type="approval.approved", outcome="denied")
              if e["target_id"] in (guided["id"], free["id"])]
    assert len(denied) >= 2
    assert admin.post(f"/approvals/{guided['id']}/reject", json={"reason": "table is gone"}).json()[
        "status"] == "rejected"
    assert editor.post(f"/approvals/{free['id']}/cancel", json={}).json()["status"] == "cancelled"


def test_writer_role_is_used_only_through_the_approval_path(demo_client, db):
    """The mutation service itself refuses to build anything the gate does not mark requires_approval."""
    from app.api.v1.deps import ConnectionContext
    from app.core.errors import AppError
    from app.models import DbConnection, User, WorkspaceMember
    from app.schemas.mutations import MutationSpec
    from app.services import mutations

    connection = db.get(DbConnection, demo_client.context["connection_id"])
    user = db.get(User, demo_client.context["owner_id"])
    member = db.get(WorkspaceMember, (demo_client.context["workspace_id"], user.id))
    ctx = ConnectionContext(connection=connection, workspace_id=connection.workspace_id, member=member,
                            role="owner", user=user)
    for sql in ("TRUNCATE students", "CREATE TABLE sandbox.z (id int)", "SELECT 1",
                "UPDATE students SET cgpa = 1", "GRANT ALL ON students TO queryflow_reader"):
        with pytest.raises(AppError) as caught:
            mutations.build(db, ctx, MutationSpec(kind="sql", sql=sql))
        assert caught.value.code == "POLICY_DENIED"
    viewer_ctx = ConnectionContext(connection=connection, workspace_id=connection.workspace_id, member=member,
                                   role="viewer", user=user)
    with pytest.raises(AppError) as caught:
        mutations.build(db, viewer_ctx, MutationSpec(kind="row_delete", table="public.enrollments",
                                                     primary_key={"enrollment_id": 1}))
    assert caught.value.code == "POLICY_DENIED"

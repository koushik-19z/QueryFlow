"""Proposal lifecycle: edit, deterministic DDL generation, preview, approval
(one transaction, owner role, sandbox only), rollback on failure, reject."""

# ruff: noqa: F811  (pytest fixtures are imported from ai_helpers and then requested by name)
from __future__ import annotations

import pytest
from ai_helpers import (  # noqa: F401
    analyze,
    drop_sandbox_tables,
    mock_provider,
    png_bytes,
    renamed_body,
    sandbox_table_exists,
    suffix,
)
from policy_fixtures import university_snapshot
from sql_helpers import audit_events, execute

from app.services.images import ddl as ddl_builder
from app.services.images.proposal import normalize_body
from app.services.sql_policy import validate_ddl


def new_proposal(client, tag: str | None = None, **form) -> dict:
    """Analyses an image with the mock provider; with ``tag`` the entities are renamed to unique names."""
    response = analyze(client, png_bytes(640, 400), **form)
    assert response.status_code == 201, response.text
    proposal = response.json()["proposal"]
    if tag:
        updated = client.put(f"/proposals/{proposal['id']}",
                             json={"proposal": renamed_body(proposal["proposal"], tag)})
        assert updated.status_code == 200, updated.text
        proposal = updated.json()
    return proposal


def preview_of(client, proposal_id: str) -> dict:
    response = client.post(f"/proposals/{proposal_id}/ddl-preview", json={})
    assert response.status_code == 200, response.text
    return response.json()


def approve(client, proposal_id: str, preview: dict, **overrides):
    body = {"confirmation_text": preview["confirmation_phrase"], "ddl_hash": preview["ddl_hash"], **overrides}
    return client.post(f"/proposals/{proposal_id}/approve", json=body)


@pytest.fixture()
def tag():
    value = suffix()
    yield value
    drop_sandbox_tables([f"student_{value}", f"course_{value}", f"enrollment_{value}"])


# --------------------------------------------------------------------------- #
# Deterministic DDL generation (pure)
# --------------------------------------------------------------------------- #

BODY = normalize_body({
    "source_type": "erd",
    "entities": [
        {"name": "Enrollment", "confidence": 0.9, "attributes": [
            {"name": "enrollment_id", "type_hint": "integer", "key": "primary", "confidence": 0.9},
            {"name": "student_id", "type_hint": "integer", "key": "foreign", "nullable": False,
             "references_entity": "Student", "references_attribute": "student_id", "confidence": 0.9},
            {"name": "course_id", "type_hint": "int", "key": "foreign", "nullable": False, "confidence": 0.9},
            {"name": "grade", "type_hint": "varchar(3)", "confidence": 0.9}]},
        {"name": "Student", "confidence": 0.9, "attributes": [
            {"name": "student_id", "type_hint": "integer", "key": "primary", "confidence": 0.9},
            {"name": "student_name", "type_hint": "varchar(120)", "nullable": False, "confidence": 0.9},
            {"name": "email", "type_hint": "varchar(160)", "key": "unique", "confidence": 0.9}]},
        {"name": "Course", "confidence": 0.9, "attributes": [
            {"name": "course_id", "type_hint": "integer", "key": "primary", "confidence": 0.9},
            {"name": "credits", "type_hint": "numeric(2,1)", "confidence": 0.9}]},
    ],
    "relationships": [
        {"from_entity": "Course", "to_entity": "Enrollment", "cardinality": "one_to_many", "confidence": 0.9},
        {"from_entity": "Student", "to_entity": "Enrollment", "cardinality": "one_to_many", "confidence": 0.9},
    ],
}, strict=False)


def test_generated_ddl_is_exact_and_in_dependency_order():
    generated = ddl_builder.generate(BODY)
    assert generated["tables"] == ["sandbox.student", "sandbox.course", "sandbox.enrollment"]
    assert [s["kind"] for s in generated["statements"]] == ["create_table"] * 3 + ["add_foreign_key"] * 2
    assert generated["statements"][0]["sql"] == (
        "CREATE TABLE sandbox.student (\n"
        "  student_id INTEGER NOT NULL,\n"
        "  student_name VARCHAR(120) NOT NULL,\n"
        "  email VARCHAR(160),\n"
        "  PRIMARY KEY (student_id),\n"
        "  UNIQUE (email)\n"
        ")")
    assert generated["statements"][3] == {
        "kind": "add_foreign_key", "target": "sandbox.enrollment",
        "sql": "ALTER TABLE sandbox.enrollment\n  ADD CONSTRAINT fk_enrollment_course_id FOREIGN KEY (course_id) "
               "REFERENCES sandbox.course (course_id)"}
    assert "fk_enrollment_student_id FOREIGN KEY (student_id) REFERENCES sandbox.student (student_id)" in \
        generated["statements"][4]["sql"]
    assert generated["ddl_sql"].count(";") == 5 and generated["warnings"] == []
    assert ddl_builder.generate(BODY) == generated                          # deterministic
    assert ddl_builder.structural_violations(generated["statements"]) == []
    decision = validate_ddl([s["sql"] for s in generated["statements"]], university_snapshot(), "admin")
    assert decision.status == "passed", decision.violations


def test_generated_ddl_never_leaves_sandbox_whatever_the_names_are():
    hostile = normalize_body({"entities": [
        {"name": 'public.students"; DROP TABLE public.students; --', "confidence": 1, "attributes": [
            {"name": "id) ; DROP SCHEMA public CASCADE; --", "type_hint": "integer; DROP TABLE x", "key": "primary"},
            {"name": "select", "type_hint": "text"}, {"name": "Order", "type_hint": "date"},
            {"name": "date", "type_hint": "date"}, {"name": "pg_class", "type_hint": "uuid"},
            {"name": "ünïcødé Näme", "type_hint": "double"}, {"name": "123abc", "type_hint": "bool"}]},
        {"name": "pg_catalog.pg_authid", "confidence": 1, "attributes": [{"name": "x", "type_hint": "text"}]},
    ]}, strict=False)
    generated = ddl_builder.generate(hostile)
    sql = generated["ddl_sql"]
    assert generated["tables"] == ["sandbox.public_students_drop_table_public_students",
                                   "sandbox.x_pg_catalog_pg_authid_entity"]
    assert "DROP" not in sql.upper().replace("_DROP_", "") and "--" not in sql and sql.count(";") == 2
    assert "  id_drop_schema_public_cascade TEXT NOT NULL" in sql            # hostile type hint -> TEXT
    assert '  "date" DATE' in sql and "  select_col TEXT" in sql and "  order_col DATE" in sql
    assert "  x_pg_class_col UUID" in sql and "  unicde_name DOUBLE PRECISION" in sql and "  col_123abc BOOLEAN" in sql
    assert all(s["target"].startswith("sandbox.") for s in generated["statements"])
    assert ddl_builder.structural_violations(generated["statements"]) == []
    assert validate_ddl([s["sql"] for s in generated["statements"]], university_snapshot(), "admin").status == "passed"


def test_structural_check_catches_text_that_is_not_plain_sandbox_ddl():
    bad = [
        {"kind": "create_table", "target": "public.x", "sql": "CREATE TABLE public.x (id INTEGER)"},
        {"kind": "create_table", "target": "sandbox.x", "sql": "CREATE TABLE sandbox.x (id INTEGER); DROP TABLE y"},
        {"kind": "create_table", "target": "sandbox.x", "sql": "DROP TABLE sandbox.x"},
        {"kind": "add_foreign_key", "target": "sandbox.x", "sql": "ALTER TABLE sandbox.x DROP COLUMN id"},
        {"kind": "create_table", "target": "sandbox.x", "sql": "CREATE TABLE x (id INTEGER)"},
    ]
    codes = [v.code for v in ddl_builder.structural_violations(bad)]
    assert codes == ["DDL_OUTSIDE_SANDBOX", "MULTIPLE_STATEMENTS", "DDL_OUTSIDE_SANDBOX", "DDL_OUTSIDE_SANDBOX",
                     "DDL_OUTSIDE_SANDBOX"]


def test_foreign_keys_that_cannot_work_are_skipped_with_warnings():
    body = normalize_body({"entities": [
        {"name": "a", "attributes": [{"name": "id", "type_hint": "integer", "key": "primary"},
                                     {"name": "code", "type_hint": "varchar(10)"}]},
        {"name": "b", "attributes": [
            {"name": "id", "type_hint": "integer", "key": "primary"},
            {"name": "a_code", "type_hint": "varchar(10)", "references_entity": "a", "references_attribute": "code"},
            {"name": "a_id", "type_hint": "varchar(10)", "references_entity": "a", "references_attribute": "id"},
            {"name": "ghost_id", "type_hint": "integer", "references_entity": "ghost", "references_attribute": "id"},
            {"name": "missing", "type_hint": "integer", "references_entity": "a", "references_attribute": "nope"},
            {"name": "loose", "type_hint": "integer", "key": "foreign"}]},
        {"name": "c", "attributes": [{"name": "k1", "type_hint": "integer", "key": "primary"},
                                     {"name": "k2", "type_hint": "integer", "key": "primary"}]},
        {"name": "empty", "attributes": []},
        {"name": "nokey", "attributes": [{"name": "v", "type_hint": "text"}]},
    ], "relationships": [
        {"from_entity": "a", "to_entity": "c", "cardinality": "many_to_many"},
        {"from_entity": "c", "to_entity": "nokey", "cardinality": "one_to_many"},
    ]}, strict=False)
    generated = ddl_builder.generate(body)
    warnings = " | ".join(generated["warnings"])
    assert [s["kind"] for s in generated["statements"]] == ["create_table"] * 4       # no FK survived
    assert "a.code is not a single-column primary key or unique column" in warnings
    assert "its type varchar(10) does not match a.id (integer)" in warnings
    assert "table ghost is not in this design" in warnings and "a has no column nope" in warnings
    assert "b.loose is marked as a foreign key but does not say which column it references" in warnings
    assert "linked many-to-many; no linking table is added for you" in warnings
    assert "The link c -> nokey was skipped" in warnings
    assert "empty has no columns and was left out" in warnings and "nokey has no primary key" in warnings
    assert "  PRIMARY KEY (k1, k2)" in generated["statements"][2]["sql"]              # composite key
    assert validate_ddl([s["sql"] for s in generated["statements"]], university_snapshot(), "admin").status == "passed"


def test_relationship_alone_can_define_a_foreign_key():
    body = normalize_body({"entities": [
        {"name": "dept", "attributes": [{"name": "dept_id", "type_hint": "integer", "key": "primary"}]},
        {"name": "emp", "attributes": [{"name": "emp_id", "type_hint": "bigint", "key": "primary"},
                                       {"name": "dept_id", "type_hint": "integer"}]},
    ], "relationships": [{"from_entity": "emp", "to_entity": "dept", "cardinality": "many_to_one"}]}, strict=False)
    generated = ddl_builder.generate(body)
    assert generated["tables"] == ["sandbox.dept", "sandbox.emp"]
    assert generated["statements"][-1]["sql"].endswith(
        "ADD CONSTRAINT fk_emp_dept_id FOREIGN KEY (dept_id) REFERENCES sandbox.dept (dept_id)")


# --------------------------------------------------------------------------- #
# GET / PUT
# --------------------------------------------------------------------------- #

def test_get_list_and_tenant_isolation(demo_client, viewer_client, other_workspace_client, mock_provider):
    proposal = new_proposal(demo_client)
    fetched = viewer_client.get(f"/proposals/{proposal['id']}")
    assert fetched.status_code == 200 and fetched.json() == proposal
    listing = demo_client.get("/proposals", params={"workspace_id": demo_client.context["workspace_id"],
                                                    "review_state": "draft", "page_size": 5}).json()
    first = listing["items"][0]
    assert first["id"] == proposal["id"] and first["entity_count"] == 3 and first["relationship_count"] == 2
    assert first["file_name"] == "diagram.png" and listing["page_size"] == 5 and listing["total"] >= 1
    assert set(first) == {"id", "asset_id", "workspace_id", "connection_id", "review_state", "source_type",
                          "entity_count", "relationship_count", "confidence_summary", "file_name", "created_by",
                          "created_at", "updated_at"}
    assert demo_client.get("/proposals", params={"workspace_id": demo_client.context["workspace_id"],
                                                 "review_state": "pending"}).status_code == 422

    for call in (
        lambda: other_workspace_client.get(f"/proposals/{proposal['id']}"),
        lambda: other_workspace_client.put(f"/proposals/{proposal['id']}", json={"proposal": proposal["proposal"]}),
        lambda: other_workspace_client.post(f"/proposals/{proposal['id']}/ddl-preview", json={}),
        lambda: other_workspace_client.post(f"/proposals/{proposal['id']}/approve",
                                            json={"confirmation_text": "x", "ddl_hash": "sha256:x"}),
        lambda: other_workspace_client.post(f"/proposals/{proposal['id']}/reject", json={"reason": "not mine"}),
        lambda: other_workspace_client.get("/proposals",
                                           params={"workspace_id": demo_client.context["workspace_id"]}),
        lambda: demo_client.get("/proposals/does-not-exist"),
    ):
        response = call()
        assert response.status_code == 404 and response.json()["error"]["code"] == "NOT_FOUND"


def test_put_renormalises_edits_and_clears_the_preview(demo_client, mock_provider):
    proposal = new_proposal(demo_client)
    preview_of(demo_client, proposal["id"])
    body = proposal["proposal"]
    body["entities"][0]["name"] = "Learner Profile"
    body["entities"][0]["attributes"][1].update({"name": "Full Name", "type_hint": "VARCHAR2(200)",
                                                 "confidence": 1.0})
    body["entities"][0]["attributes"].append({"name": "born", "type_hint": "datetime", "key": None,
                                              "nullable": True, "confidence": 1.0, "references": None})
    body["entities"][2]["attributes"][1]["references"] = {"entity": "Learner Profile", "attribute": "student_id"}
    body["relationships"][0]["from_entity"] = "Learner Profile"
    response = demo_client.put(f"/proposals/{proposal['id']}", json={"proposal": body})
    assert response.status_code == 200, response.text
    updated = response.json()
    entity = updated["proposal"]["entities"][0]
    assert entity["name"] == "learner_profile"
    assert entity["attributes"][1] == {"name": "full_name", "type_hint": "varchar(200)", "key": None,
                                       "nullable": False, "confidence": 1.0, "references": None}
    assert entity["attributes"][-1]["type_hint"] == "timestamp"
    assert updated["proposal"]["entities"][2]["attributes"][1]["references"] == {
        "entity": "learner_profile", "attribute": "student_id"}
    assert updated["proposal"]["relationships"][0]["from_entity"] == "learner_profile"
    assert updated["ddl"] is None and updated["review_state"] == "draft"
    assert updated["confidence_summary"]["overall"] > proposal["confidence_summary"]["overall"]
    assert audit_events(demo_client, event_type="proposal.updated")[0]["target_id"] == proposal["id"]


def test_put_validation_and_roles(demo_client, viewer_client, mock_provider):
    proposal = new_proposal(demo_client)
    body = proposal["proposal"]
    assert viewer_client.put(f"/proposals/{proposal['id']}", json={"proposal": body}).status_code == 403

    def put(change) -> int:
        import copy

        edited = copy.deepcopy(body)
        change(edited)
        return demo_client.put(f"/proposals/{proposal['id']}", json={"proposal": edited}).status_code

    assert put(lambda b: b["entities"][1].update(name="Student")) == 422                 # duplicate entity
    assert put(lambda b: b["entities"][0]["attributes"][1].update(name="student_id")) == 422   # duplicate attribute
    assert put(lambda b: b["entities"][0].update(name="!!!")) == 422                     # no usable identifier
    assert put(lambda b: b["entities"][0]["attributes"][0].update(key="clustered")) == 422
    assert put(lambda b: b["entities"][0]["attributes"][0].update(confidence=1.5)) == 422
    assert put(lambda b: b["relationships"][0].update(to_entity="ghost")) == 422
    assert put(lambda b: b.update(extra_field=1)) == 422
    assert put(lambda b: b["entities"].extend(
        {"name": f"e{i}", "confidence": 1, "attributes": []} for i in range(40))) == 422
    assert demo_client.get(f"/proposals/{proposal['id']}").json()["proposal"] == body    # nothing was stored


# --------------------------------------------------------------------------- #
# DDL preview
# --------------------------------------------------------------------------- #

def test_ddl_preview_shape_summary_and_stability(demo_client, viewer_client, mock_provider, tag):
    proposal = new_proposal(demo_client, tag)
    preview = preview_of(demo_client, proposal["id"])
    assert set(preview) == {"proposal_id", "target_schema", "dialect", "ddl_sql", "statements", "tables", "summary",
                            "validation", "conflicts", "warnings", "executable", "confirmation_phrase", "risk",
                            "risk_reasons", "ddl_hash", "generated_at"}
    assert preview["tables"] == [f"sandbox.student_{tag}", f"sandbox.course_{tag}", f"sandbox.enrollment_{tag}"]
    assert preview["summary"] == ("Creates 3 tables and 2 links between them in the Imported tables area. "
                                  "Nothing that already exists is changed.")
    assert preview["validation"]["status"] == "passed" and preview["validation"]["violations"] == []
    assert preview["conflicts"] == [] and preview["executable"] is True and preview["risk"] == "low"
    assert preview["confirmation_phrase"] == "create 3 tables in sandbox"
    assert preview["ddl_hash"].startswith("sha256:") and preview["target_schema"] == "sandbox"
    assert [s["kind"] for s in preview["statements"]] == ["create_table"] * 3 + ["add_foreign_key"] * 2
    assert f"CREATE TABLE sandbox.enrollment_{tag} (" in preview["ddl_sql"]

    again = preview_of(viewer_client, proposal["id"])                     # any member may preview
    assert again["ddl_hash"] == preview["ddl_hash"] and again["ddl_sql"] == preview["ddl_sql"]
    stored = demo_client.get(f"/proposals/{proposal['id']}").json()["ddl"]
    assert stored["ddl_hash"] == preview["ddl_hash"]
    assert not sandbox_table_exists(f"student_{tag}")                     # a preview executes nothing
    event = audit_events(demo_client, event_type="ddl.previewed")[0]
    assert event["metadata"]["ddl_hash"] == preview["ddl_hash"] and event["metadata"]["executable"] is True


def test_preview_of_proposal_without_entities_is_not_executable(demo_client, mock_provider):
    proposal = new_proposal(demo_client, source_type_hint="sql_task")
    preview = preview_of(demo_client, proposal["id"])
    assert preview["executable"] is False and preview["statements"] == [] and preview["tables"] == []
    assert preview["validation"]["status"] == "failed" and preview["risk"] == "high"
    response = approve(demo_client, proposal["id"], preview)
    assert response.status_code == 400 and response.json()["error"]["code"] == "BAD_REQUEST"


# --------------------------------------------------------------------------- #
# Approve
# --------------------------------------------------------------------------- #

def test_approve_runs_all_ddl_in_sandbox_and_grants_reader_access(demo_client, viewer_client, mock_provider, tag):
    proposal = new_proposal(demo_client, tag)
    pid = proposal["id"]
    preview = preview_of(demo_client, pid)
    tables = preview["tables"]

    # --- every gate before execution
    assert approve(viewer_client, pid, preview).status_code == 403
    wrong = approve(demo_client, pid, preview, confirmation_text="create 2 tables in sandbox")
    assert wrong.status_code == 400 and wrong.json()["error"] == {
        "code": "CONFIRMATION_MISMATCH", "message": "The confirmation text does not match.",
        "details": {"expected": "create 3 tables in sandbox"}}
    stale = approve(demo_client, pid, preview, ddl_hash="sha256:" + "0" * 64)
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "STALE_PREVIEW"
    assert stale.json()["error"]["details"]["expected"] == preview["ddl_hash"]
    assert demo_client.post(f"/proposals/{pid}/approve", json={"ddl_hash": preview["ddl_hash"]}).status_code == 422
    assert not any(sandbox_table_exists(t) for t in tables)

    # --- approve (confirmation is case- and whitespace-insensitive)
    response = approve(demo_client, pid, preview, confirmation_text="  Create 3 Tables in SANDBOX ",
                       reason="Reviewed with the team.")
    assert response.status_code == 200, response.text
    body = response.json()
    execution = body["execution"]
    assert execution["status"] == "succeeded" and execution["created_tables"] == tables
    assert execution["statements_executed"] == 5 and execution["rolled_back"] is False and execution["error"] is None
    assert body["proposal"]["review_state"] == "approved" and body["proposal"]["execution"] == execution
    assert body["proposal"]["decided_by"]["email"] == "demo@queryflow.test"
    assert body["proposal"]["decision_reason"] == "Reviewed with the team."
    assert all(sandbox_table_exists(t) for t in tables)

    # --- the snapshot was refreshed and the new tables are usable through the normal, policed routes
    schema = demo_client.get(f"/connections/{demo_client.context['connection_id']}/schema").json()
    assert schema["version"] == execution["schema_version"]
    sandbox = next(s for s in schema["schemas"] if s["name"] == "sandbox")
    created = {t["name"]: t for t in sandbox["tables"]}
    assert {f"student_{tag}", f"course_{tag}", f"enrollment_{tag}"} <= set(created)
    enrollment = created[f"enrollment_{tag}"]
    assert enrollment["primary_key"] == ["enrollment_id"]
    assert {(fk["columns"][0], fk["ref_schema"], fk["ref_table"]) for fk in enrollment["foreign_keys"]} == {
        ("student_id", "sandbox", f"student_{tag}"), ("course_id", "sandbox", f"course_{tag}")}
    public = next(s for s in schema["schemas"] if s["name"] == "public")
    assert {t["name"] for t in public["tables"]} == {"students", "courses", "enrollments", "departments"}
    read = execute(viewer_client, f"SELECT count(*) FROM sandbox.enrollment_{tag}")       # reader role has SELECT
    assert read.status_code == 200 and read.json()["rows"] == [[0]]
    insert = demo_client.post("/mutations/preview", json={                                # writer role path
        "connection_id": demo_client.context["connection_id"], "kind": "row_insert",
        "table": f"sandbox.course_{tag}", "values": {"course_id": 1, "course_name": "Databases"}})
    assert insert.status_code == 200, insert.text

    # --- traceability
    run = demo_client.get(f"/history/{execution['run_id']}").json()
    assert run["run_type"] == "ddl" and run["source"] == "image" and run["status"] == "succeeded"
    assert run["tables_used"] == tables and run["replayable"] is False
    types = [e["event_type"] for e in audit_events(demo_client) if e["target_id"] == pid]
    assert "proposal.approved" in types and "ddl.executed" in types
    approved = next(e for e in audit_events(demo_client, event_type="proposal.approved") if e["target_id"] == pid)
    assert approved["metadata"]["self_approved"] is True and approved["metadata"]["ddl_hash"] == preview["ddl_hash"]

    # --- an approved proposal is final
    for response in (approve(demo_client, pid, preview),
                     demo_client.put(f"/proposals/{pid}", json={"proposal": proposal["proposal"]}),
                     demo_client.post(f"/proposals/{pid}/ddl-preview", json={}),
                     demo_client.post(f"/proposals/{pid}/reject", json={"reason": "too late"})):
        assert response.status_code == 409 and response.json()["error"]["code"] == "INVALID_STATE"
        assert response.json()["error"]["details"] == {"state": "approved", "allowed": ["draft"]}


def test_existing_table_is_a_conflict_in_preview_and_approve(demo_client, mock_provider, tag):
    first = new_proposal(demo_client, tag)
    assert approve(demo_client, first["id"], preview_of(demo_client, first["id"])).status_code == 200

    second = new_proposal(demo_client, tag)
    preview = preview_of(demo_client, second["id"])
    assert preview["executable"] is False and preview["risk"] == "high"
    assert {c["table"] for c in preview["conflicts"]} == set(preview["tables"])
    assert preview["conflicts"][0]["reason"] == "A table with this name already exists in Imported tables."
    response = approve(demo_client, second["id"], preview)
    assert response.status_code == 409 and response.json()["error"]["code"] == "TABLE_ALREADY_EXISTS"
    assert set(response.json()["error"]["details"]["tables"]) == set(preview["tables"])
    assert demo_client.get(f"/proposals/{second['id']}").json()["review_state"] == "draft"


def test_approve_without_preview_or_after_an_edit_is_stale(demo_client, mock_provider, tag):
    proposal = new_proposal(demo_client, tag)
    missing = demo_client.post(f"/proposals/{proposal['id']}/approve", json={
        "confirmation_text": "create 3 tables in sandbox", "ddl_hash": "sha256:" + "1" * 64})
    assert missing.status_code == 409 and missing.json()["error"]["code"] == "STALE_PREVIEW"

    preview = preview_of(demo_client, proposal["id"])
    edited = proposal["proposal"]
    edited["entities"][0]["attributes"].append({"name": "phone", "type_hint": "varchar(20)", "key": None,
                                                "nullable": True, "confidence": 1.0, "references": None})
    assert demo_client.put(f"/proposals/{proposal['id']}", json={"proposal": edited}).status_code == 200
    after_edit = approve(demo_client, proposal["id"], preview)            # hash of the old preview
    assert after_edit.status_code == 409 and after_edit.json()["error"]["code"] == "STALE_PREVIEW"
    assert not sandbox_table_exists(f"student_{tag}")


def test_failed_ddl_rolls_back_everything_and_reports_truthfully(demo_client, mock_provider, tag, monkeypatch):
    from psycopg import sql as pgsql

    import app.api.v1.proposals as proposals_module

    proposal = new_proposal(demo_client, tag)
    pid = proposal["id"]
    preview = preview_of(demo_client, pid)
    real_grants = proposals_module._grant_statements
    # All five DDL statements succeed, then a later statement of the same transaction fails for real.
    monkeypatch.setattr(proposals_module, "_grant_statements", lambda tables: [
        pgsql.SQL("GRANT SELECT ON {} TO {}").format(pgsql.Identifier("sandbox", f"student_{tag}"),
                                                     pgsql.Identifier("role_that_does_not_exist"))])
    response = approve(demo_client, pid, preview)
    assert response.status_code == 400, response.text
    error = response.json()["error"]
    assert error["code"] == "DDL_EXECUTION_FAILED" and "rolled back; no table was created" in error["message"]
    assert error["details"]["rolled_back"] is True and error["details"]["pg_code"] == "42704"
    assert "role_that_does_not_exist" in error["details"]["db_message"]
    assert not any(sandbox_table_exists(t) for t in preview["tables"])    # nothing survived the rollback

    stored = demo_client.get(f"/proposals/{pid}").json()
    assert stored["review_state"] == "draft" and stored["decided_by"] is None
    assert stored["execution"]["status"] == "failed" and stored["execution"]["rolled_back"] is True
    assert stored["execution"]["created_tables"] == [] and stored["execution"]["statements_executed"] == 0
    assert stored["execution"]["error"]["code"] == "DDL_EXECUTION_FAILED"
    run = demo_client.get(f"/history/{error['details']['run_id']}").json()
    assert run["run_type"] == "ddl" and run["status"] == "rolled_back" and run["error_code"] == "DDL_EXECUTION_FAILED"
    failed = next(e for e in audit_events(demo_client, event_type="ddl.failed") if e["target_id"] == pid)
    assert failed["outcome"] == "error" and failed["metadata"]["rolled_back"] is True

    # The proposal stays a draft, so the user can retry once the cause is fixed.
    monkeypatch.setattr(proposals_module, "_grant_statements", real_grants)
    retry = approve(demo_client, pid, preview_of(demo_client, pid))
    assert retry.status_code == 200 and retry.json()["execution"]["status"] == "succeeded"
    assert all(sandbox_table_exists(t) for t in preview["tables"])


def test_editor_can_edit_and_reject_but_not_approve(demo_client, mock_provider, make_user, client, tag):
    editor = make_user("editor", demo_client.context["workspace_id"])
    proposal = new_proposal(demo_client, tag)
    pid = proposal["id"]
    url = f"/api/v1/proposals/{pid}"
    assert client.put(url, json={"proposal": proposal["proposal"]}, headers=editor["headers"]).status_code == 200
    preview = client.post(f"{url}/ddl-preview", json={}, headers=editor["headers"]).json()
    denied = client.post(f"{url}/approve", headers=editor["headers"], json={
        "confirmation_text": preview["confirmation_phrase"], "ddl_hash": preview["ddl_hash"]})
    assert denied.status_code == 403 and denied.json()["error"]["details"] == {"required": "admin",
                                                                              "actual": "editor"}
    assert not sandbox_table_exists(f"student_{tag}")
    assert client.post(f"{url}/reject", json={"reason": "no"}, headers=editor["headers"]).status_code == 422
    rejected = client.post(f"{url}/reject", json={"reason": "Diagram is for a different project."},
                           headers=editor["headers"])
    assert rejected.status_code == 200 and rejected.json()["review_state"] == "rejected"
    assert rejected.json()["decision_reason"] == "Diagram is for a different project."
    assert rejected.json()["decided_by"]["id"] == editor["user"]["id"]
    assert approve(demo_client, pid, preview).status_code == 409           # rejected proposals never run
    assert not sandbox_table_exists(f"student_{tag}")
    assert audit_events(demo_client, event_type="proposal.rejected")[0]["target_id"] == pid


def test_viewer_cannot_reject(demo_client, viewer_client, mock_provider):
    proposal = new_proposal(demo_client)
    assert viewer_client.post(f"/proposals/{proposal['id']}/reject",
                              json={"reason": "I do not like it"}).status_code == 403

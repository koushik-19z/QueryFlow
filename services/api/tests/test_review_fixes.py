"""Regression tests for the findings of the pre-release review.

Each test names the finding it pins down: the audit chain order, the approval
row-count guard, reg* casts, oversized generators, typo reporting, sandbox
isolation between workspaces, CHECK pre-validation and the signing-key
placeholder."""

from __future__ import annotations

import datetime as dt

import pytest
from sql_helpers import (
    commit_body,
    drop_sandbox_table,
    execute,
    import_table,
    preview_mutation,
    refresh_schema,
    request_approval,
    rows_of,
    unique,
    upload,
)


def validate(client, sql: str, mode: str = "read_only") -> dict:
    response = client.post("/sql/validate", json={
        "connection_id": client.context["connection_id"], "sql": sql, "mode": mode})
    assert response.status_code == 200, response.text
    return response.json()


def codes(policy: dict) -> list[str]:
    return [v["code"] for v in policy["violations"]]


@pytest.fixture()
def sandbox_table(demo_client):
    """sandbox.<name>(id, label, amount) with 30 rows, owned by the demo workspace."""
    name = import_table(demo_client, rows=30)
    yield name
    drop_sandbox_table(name)
    refresh_schema(demo_client)


# --------------------------------------------------------------------------- #
# Audit hash chain: strict order even when timestamps tie
# --------------------------------------------------------------------------- #

def test_audit_chain_verifies_for_back_to_back_events(db, make_user):
    from app.services.audit import record_event, verify_chain

    workspace_id = make_user()["workspace_id"]
    for index in range(60):
        record_event(db, workspace_id=workspace_id, actor_id=None, event_type="test.burst", summary=f"event {index}")
    result = verify_chain(db, workspace_id)
    assert result["ok"] is True and result["broken_at"] is None and result["checked"] >= 60


def test_audit_chain_verifies_when_every_timestamp_is_identical(db, make_user, monkeypatch):
    from sqlalchemy import select

    from app.models import AuditEvent
    from app.services import audit

    workspace_id = make_user()["workspace_id"]
    frozen = dt.datetime(2030, 1, 1, 12, 0, 0, tzinfo=dt.UTC)
    monkeypatch.setattr(audit, "utcnow", lambda: frozen)
    for index in range(25):
        audit.record_event(db, workspace_id=workspace_id, actor_id=None, event_type="test.tied",
                           summary=f"tied {index}", commit=index % 5 == 0)
    db.commit()
    events = db.execute(
        select(AuditEvent).where(AuditEvent.workspace_id == workspace_id, AuditEvent.event_type == "test.tied")
        .order_by(AuditEvent.seq)
    ).scalars().all()
    assert len(events) == 25 and len({e.created_at for e in events}) == 1
    assert [e.summary for e in events] == [f"tied {i}" for i in range(25)]
    assert all(later.prev_hash == earlier.event_hash for earlier, later in zip(events, events[1:], strict=False))
    assert audit.verify_chain(db, workspace_id)["ok"] is True


# --------------------------------------------------------------------------- #
# Approval row-count guard and volatile predicates
# --------------------------------------------------------------------------- #

def test_volatile_predicate_is_high_risk_and_needs_typed_confirmation(demo_client, sandbox_table):
    table = f"sandbox.{sandbox_table}"
    preview = preview_mutation(demo_client, {
        "kind": "sql", "sql": f"DELETE FROM {table} WHERE (SELECT random()) < 0.5"}).json()
    assert preview["risk"] == "high" and preview["requires_typed_confirmation"] is True
    assert "random()" in preview["risk_reasons"][0]
    assert any("random()" in w and "rolled back" in w for w in preview["warnings"])

    # A volatile value that is only stored does not change which rows are affected.
    stored = preview_mutation(demo_client, {
        "kind": "sql", "sql": f"UPDATE {table} SET amount = floor(random() * 10) WHERE id = 1"}).json()
    assert stored["risk"] == "medium" and stored["requires_typed_confirmation"] is False


def test_medium_risk_change_is_rolled_back_when_it_touches_more_rows_than_previewed(demo_client, sandbox_table,
                                                                                    monkeypatch):
    """The reported bypass: the preview count said 0 rows (medium risk, no typed
    confirmation), the write then matched rows. The statement must be held to the
    previewed number and rolled back."""
    from app.services import mutations

    table = f"sandbox.{sandbox_table}"
    approval = request_approval(demo_client, {"kind": "sql", "sql": f"DELETE FROM {table} WHERE id <= 12"})
    real_preview = mutations.preview_dict

    def preview_that_counted_zero(ctx, built):
        preview = real_preview(ctx, built)
        return {**preview, "affected_rows_estimate": 0, "risk": "medium", "requires_typed_confirmation": False,
                "confirmation_phrase": None}

    monkeypatch.setattr(mutations, "preview_dict", preview_that_counted_zero)
    response = demo_client.post(f"/approvals/{approval['id']}/approve", json={})
    assert response.status_code == 409, response.text
    error = response.json()["error"]
    assert error["code"] == "AFFECTED_ROWS_CHANGED"
    assert error["details"]["expected"] == 0 and error["details"]["actual"] == 12
    assert error["details"]["rolled_back"] is True
    monkeypatch.undo()
    assert rows_of(demo_client, table)["total_rows"] == 30          # nothing was deleted
    assert demo_client.get(f"/approvals/{approval['id']}").json()["status"] == "pending"


def test_guard_covers_every_update_and_delete_not_only_typed_ones():
    from types import SimpleNamespace

    from app.services.mutations import guarded_row_count

    preview = {"affected_rows_estimate": 3, "requires_typed_confirmation": False}
    assert guarded_row_count(SimpleNamespace(statement_type="delete"), preview, None) == 3
    assert guarded_row_count(SimpleNamespace(statement_type="update"), preview, None) == 3
    assert guarded_row_count(SimpleNamespace(statement_type="insert"), preview, None) is None
    assert guarded_row_count(SimpleNamespace(statement_type="insert"),
                             {**preview, "requires_typed_confirmation": True}, None) == 3
    assert guarded_row_count(SimpleNamespace(statement_type="delete"), preview, 7) == 7


def test_matching_row_count_still_executes(demo_client, sandbox_table):
    table = f"sandbox.{sandbox_table}"
    approval = request_approval(demo_client, {"kind": "sql", "sql": f"UPDATE {table} SET amount = 0 WHERE id <= 2"})
    assert approval["risk"] == "medium" and approval["requires_typed_confirmation"] is False
    response = demo_client.post(f"/approvals/{approval['id']}/approve", json={})
    assert response.status_code == 200, response.text
    assert response.json()["execution"]["status"] == "succeeded"
    assert response.json()["execution"]["affected_rows"] == 2


# --------------------------------------------------------------------------- #
# Policy gate: reg* casts, oversized generators, typos
# --------------------------------------------------------------------------- #

@pytest.mark.parametrize("sql", [
    "SELECT array_agg(g::regrole::text) FROM generate_series(1, 20000) g WHERE g::regrole::text <> g::text",
    "SELECT 'queryflow_writer'::regrole::oid",
    "SELECT 11::regnamespace",
    "SELECT CAST('pg_class' AS regclass)",
    "SELECT regclass 'pg_authid'",
    "SELECT 1::pg_catalog.regtype",
    'SELECT 1::"regproc"',
    "SELECT name FROM students WHERE student_id::regclass::text = 'x'",
    "SELECT 'english'::regconfig",
])
def test_reg_casts_are_denied(demo_client, sql):
    policy = validate(demo_client, sql)
    assert policy["status"] == "denied", sql
    assert "DANGEROUS_FUNCTION" in codes(policy), (sql, codes(policy))
    assert execute(demo_client, sql).status_code == 403


def test_ordinary_casts_still_work(demo_client):
    response = execute(demo_client, "SELECT student_id::text, cgpa::numeric(4,1), 1::oid IS NOT NULL AS ok "
                                    "FROM students ORDER BY student_id LIMIT 2")
    assert response.status_code == 200, response.text
    assert len(response.json()["rows"]) == 2


@pytest.mark.parametrize("sql,allowed", [
    ("SELECT * FROM generate_series(1, 100000000000) g", False),
    ("SELECT generate_series(1, 5000000)", False),
    ("SELECT repeat('x', 1000000000)", False),
    ("SELECT count(*) FROM generate_series(1, 1000) g", True),
    ("SELECT generate_series(1, 5000000, 1000)", True),
    ("SELECT repeat('ab', 3)", True),
])
def test_literal_size_caps(demo_client, sql, allowed):
    policy = validate(demo_client, sql)
    assert (policy["status"] == "allowed") is allowed, (sql, policy["violations"])
    if not allowed:
        assert "DANGEROUS_FUNCTION" in codes(policy)


@pytest.mark.parametrize("sql", ["SELEC * FRM students", "students", "1 + 1"])
def test_text_that_is_not_a_statement_is_a_parse_error(demo_client, sql):
    policy = validate(demo_client, sql)
    assert policy["status"] == "denied" and policy["statement_type"] == "unknown"
    assert codes(policy) == ["PARSE_ERROR"]
    detail = policy["violations"][0]["detail"]
    assert detail["line"] == 1 and detail["column"] == 1
    parse_check = next(c for c in policy["checks"] if c["name"] == "parse")
    assert parse_check["passed"] is False


def test_misspelled_keyword_is_a_parse_error(demo_client):
    policy = validate(demo_client, "selct name from students")
    assert policy["statement_type"] == "unknown" and codes(policy) == ["PARSE_ERROR"]


@pytest.mark.parametrize("sql", ["CHECKPOINT", "CLUSTER students", "VALUES (1)", "VACUUM students"])
def test_real_but_forbidden_commands_are_still_statement_not_allowed(demo_client, sql):
    policy = validate(demo_client, sql)
    assert policy["status"] == "denied" and "STATEMENT_NOT_ALLOWED" in codes(policy), (sql, codes(policy))


# --------------------------------------------------------------------------- #
# Sandbox tables are private to the workspace that created them
# --------------------------------------------------------------------------- #

def test_sandbox_table_of_one_workspace_is_unreachable_from_another(demo_client, other_workspace_client,
                                                                    sandbox_table):
    qualified = f"sandbox.{sandbox_table}"
    assert execute(demo_client, f"SELECT count(*) FROM {qualified}").json()["rows"] == [[30]]

    other = other_workspace_client
    snapshot = refresh_schema(other)["snapshot"]
    sandbox = next(s for s in snapshot["schemas"] if s["name"] == "sandbox")
    assert sandbox_table not in [t["name"] for t in sandbox["tables"]]

    for sql in (f"SELECT * FROM {qualified}", f"SELECT * FROM {sandbox_table}",
                f"SELECT count(*) FROM students s JOIN {qualified} x ON x.id = s.student_id"):
        denied = execute(other, sql)
        assert denied.status_code == 403, denied.text
        assert "UNKNOWN_TABLE" in codes(denied.json()["error"]["details"]["policy"])
    browse = other.get(f"/tables/{qualified}/rows", params={"connection_id": other.context["connection_id"]})
    assert browse.status_code == 404
    change = preview_mutation(other, {"kind": "sql", "sql": f"DELETE FROM {qualified} WHERE id = 1"})
    assert change.status_code in (403, 404), change.text
    assert rows_of(demo_client, qualified)["total_rows"] == 30


def test_sandbox_table_names_are_unique_per_target_across_workspaces(demo_client, other_workspace_client,
                                                                    sandbox_table):
    other = other_workspace_client
    preview = upload(other, "label,amount\na,1\n", f"{sandbox_table}.csv")
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert body["suggested_table_name"] != sandbox_table          # the name is taken on this target
    taken = other.post("/imports/csv/commit", json=commit_body(other, body, sandbox_table))
    assert taken.status_code == 409 and taken.json()["error"]["code"] == "TABLE_ALREADY_EXISTS"

    own = unique("iso")
    done = other.post("/imports/csv/commit", json=commit_body(other, body, own))
    assert done.status_code == 201, done.text
    try:
        assert execute(other, f"SELECT count(*) FROM sandbox.{own}").json()["rows"] == [[1]]
        denied = execute(demo_client, f"SELECT * FROM sandbox.{own}")
        assert denied.status_code == 403
        demo_names = [t["name"] for s in refresh_schema(demo_client)["snapshot"]["schemas"] for t in s["tables"]]
        assert own not in demo_names and sandbox_table in demo_names
    finally:
        drop_sandbox_table(own)
        refresh_schema(other)


# --------------------------------------------------------------------------- #
# Guided edits: CHECK constraints are evaluated in the preview
# --------------------------------------------------------------------------- #

def test_row_update_preview_warns_about_a_check_constraint(demo_client):
    bad = preview_mutation(demo_client, {"kind": "row_update", "table": "public.students",
                                         "primary_key": {"student_id": 3}, "changes": {"cgpa": 9.99}})
    assert bad.status_code == 200, bad.text
    body = bad.json()
    assert any("students_cgpa_check" in w and "reject" in w for w in body["warnings"]), body["warnings"]
    assert body["risk"] == "medium" and "check constraint" in body["risk_reasons"][0]

    good = preview_mutation(demo_client, {"kind": "row_update", "table": "public.students",
                                          "primary_key": {"student_id": 3}, "changes": {"cgpa": 3.5}}).json()
    assert good["risk"] == "low" and not any("check constraint" in w for w in good["warnings"])


def test_row_insert_preview_warns_about_a_check_constraint(demo_client):
    response = preview_mutation(demo_client, {
        "kind": "row_insert", "table": "public.courses",
        "values": {"course_code": unique("c")[:12], "course_name": "Check Probe", "credits": 0}})
    assert response.status_code == 200, response.text
    body = response.json()
    assert any("courses_credits_check" in w for w in body["warnings"]), body["warnings"]
    assert body["risk"] == "medium"
    fine = preview_mutation(demo_client, {
        "kind": "row_insert", "table": "public.courses",
        "values": {"course_code": unique("c")[:12], "course_name": "Check Probe", "credits": 3}}).json()
    assert fine["risk"] == "low" and not any("check constraint" in w for w in fine["warnings"])


# --------------------------------------------------------------------------- #
# Signing key placeholders and settings
# --------------------------------------------------------------------------- #

def test_published_placeholder_keys_are_never_used_as_is(tmp_path):
    from app.core.config import DEFAULT_SECRET_KEY, PLACEHOLDER_SECRET_KEYS
    from app.db.bootstrap import _generated_app_secret

    assert DEFAULT_SECRET_KEY in PLACEHOLDER_SECRET_KEYS
    assert "local-compose-only-secret-key-change-me" in PLACEHOLDER_SECRET_KEYS and "" in PLACEHOLDER_SECRET_KEYS
    first = _generated_app_secret(tmp_path)
    assert len(first) >= 48 and first not in PLACEHOLDER_SECRET_KEYS
    assert _generated_app_secret(tmp_path) == first               # stable across restarts
    assert (tmp_path / "app_secret.key").read_text(encoding="utf-8") == first


def test_settings_name_the_fallback_model_and_gif_uploads(demo_client):
    body = demo_client.get("/settings").json()
    assert "fallback_model" in body["model"]
    assert body["limits"]["upload_allowed_types"] == ["image/png", "image/jpeg", "image/webp", "image/gif"]

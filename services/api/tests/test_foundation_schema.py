from __future__ import annotations

import uuid

import pytest
from sqlalchemy import text

API = "/api/v1"
UNIVERSITY_TABLES = ["courses", "departments", "enrollments", "students"]


@pytest.fixture()
def snapshot(demo_client, demo) -> dict:
    r = demo_client.get(f"/connections/{demo['connection_id']}/schema")
    assert r.status_code == 200, r.text
    return r.json()


def _table(snapshot: dict, name: str, schema: str = "public") -> dict:
    ns = next(s for s in snapshot["schemas"] if s["name"] == schema)
    return next(t for t in ns["tables"] if t["name"] == name)


def test_snapshot_has_exactly_the_four_university_tables_in_public(snapshot, demo):
    assert snapshot["connection_id"] == demo["connection_id"]
    assert snapshot["dialect"] == "postgres"
    assert snapshot["version"] >= 1
    assert snapshot["hash"].startswith("sha256:")
    assert snapshot["captured_at"].endswith("Z")
    assert [s["name"] for s in snapshot["schemas"]] == ["public", "sandbox"]
    public = snapshot["schemas"][0]
    assert [t["name"] for t in public["tables"]] == UNIVERSITY_TABLES
    assert all(t["schema"] == "public" and t["kind"] == "table" for t in public["tables"])
    assert [t["qualified_name"] for t in public["tables"]] == [f"public.{n}" for n in UNIVERSITY_TABLES]
    all_tables = [t for s in snapshot["schemas"] for t in s["tables"]]
    assert snapshot["table_count"] == len(all_tables)
    assert snapshot["column_count"] == sum(len(t["columns"]) for t in all_tables)
    # No system catalogs or other schemas leak into the snapshot.
    assert not any(t["name"].startswith("pg_") for t in all_tables)


def test_students_table_matches_appendix_a(snapshot):
    students = _table(snapshot, "students")
    cols = {c["name"]: c for c in students["columns"]}
    assert list(cols) == ["student_id", "student_name", "email", "department_id", "cgpa", "created_at"]
    assert [c["ordinal"] for c in students["columns"]] == [1, 2, 3, 4, 5, 6]
    assert cols["student_id"]["type"] == "integer"
    assert cols["student_id"]["is_primary_key"] and cols["student_id"]["is_identity"] and cols["student_id"]["is_unique"]
    assert cols["student_id"]["nullable"] is False
    assert cols["student_name"]["type"] == "character varying(120)" and cols["student_name"]["nullable"] is False
    assert cols["email"]["type"] == "character varying(160)" and cols["email"]["is_unique"] and cols["email"]["nullable"]
    assert cols["department_id"]["is_foreign_key"] and not cols["department_id"]["is_primary_key"]
    assert cols["cgpa"]["type"] == "numeric(3,2)"
    assert cols["created_at"]["type"] == "timestamp with time zone"
    assert cols["created_at"]["default"] == "now()" and cols["created_at"]["nullable"] is False

    assert students["primary_key"] == ["student_id"]
    assert students["foreign_keys"] == [{
        "name": "students_department_id_fkey", "columns": ["department_id"], "ref_schema": "public",
        "ref_table": "departments", "ref_columns": ["department_id"], "on_update": "NO ACTION", "on_delete": "NO ACTION",
    }]
    assert students["unique_constraints"] == [{"name": "students_email_key", "columns": ["email"]}]
    assert [c["name"] for c in students["check_constraints"]] == ["students_cgpa_check"]
    assert "cgpa" in students["check_constraints"][0]["definition"]

    indexes = {i["name"]: i for i in students["indexes"]}
    assert indexes["students_pkey"]["primary"] and indexes["students_pkey"]["unique"]
    assert indexes["students_pkey"]["columns"] == ["student_id"]
    assert indexes["idx_students_department_cgpa"]["columns"] == ["department_id", "cgpa"]
    assert indexes["idx_students_department_cgpa"]["unique"] is False
    assert "USING btree" in indexes["idx_students_department_cgpa"]["definition"]


def test_relationships_and_row_estimates(snapshot):
    enrollments = _table(snapshot, "enrollments")
    fks = {fk["name"]: fk for fk in enrollments["foreign_keys"]}
    assert fks["enrollments_student_id_fkey"]["ref_table"] == "students"
    assert fks["enrollments_course_id_fkey"]["ref_table"] == "courses"
    assert enrollments["unique_constraints"] == [
        {"name": "enrollments_student_id_course_id_semester_key", "columns": ["student_id", "course_id", "semester"]}
    ]
    assert {"idx_enrollments_student", "idx_enrollments_course"} <= {i["name"] for i in enrollments["indexes"]}

    counts = {t: _table(snapshot, t)["row_estimate"] for t in UNIVERSITY_TABLES}
    assert counts["departments"] == 3
    assert counts["students"] >= 40
    assert counts["courses"] >= 8
    assert counts["enrollments"] >= 80


def test_seed_keeps_the_appendix_a_rows(client):
    from app.db.targets import get_target_engine

    with get_target_engine("university", "reader").connect() as conn:
        named = conn.execute(text(
            "SELECT student_id, student_name, email, department_id, cgpa::text FROM students "
            "WHERE student_id <= 5 ORDER BY student_id"
        )).all()
        assert [tuple(r) for r in named] == [
            (1, "Rahim Ahmed", "rahim@example.test", 1, "3.92"),
            (2, "Karim Hasan", "karim@example.test", 1, "3.85"),
            (3, "Samira Akter", "samira@example.test", 1, "3.76"),
            (4, "Nadia Islam", "nadia@example.test", 2, "3.88"),
            (5, "Arif Hossain", "arif@example.test", 3, "3.61"),
        ]
        depts = conn.execute(text("SELECT department_name FROM departments ORDER BY department_id")).scalars().all()
        assert depts == ["CSE", "EEE", "BBA"]
        per_dept = dict(conn.execute(text(
            "SELECT d.department_name, count(*) FROM students s JOIN departments d USING (department_id) GROUP BY 1"
        )).all())
        assert set(per_dept) == {"CSE", "EEE", "BBA"} and min(per_dept.values()) >= 5
        courses = conn.execute(text("SELECT course_code FROM courses WHERE course_id <= 3 ORDER BY course_id")).scalars().all()
        assert courses == ["CSE201", "CSE202", "MAT101"]


def test_refresh_without_change_keeps_version_and_is_audited(demo_client, demo, db):
    from sqlalchemy import select

    from app.models import AuditEvent

    conn_id = demo["connection_id"]
    before = demo_client.get(f"/connections/{conn_id}/schema").json()
    r = demo_client.post(f"/connections/{conn_id}/schema/refresh")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["changed"] is False
    assert body["previous_version"] == before["version"]
    assert body["snapshot"]["version"] == before["version"]
    assert body["snapshot"]["hash"] == before["hash"]
    assert body["snapshot"]["id"] == before["id"]

    event = db.execute(
        select(AuditEvent)
        .where(AuditEvent.workspace_id == demo["workspace_id"], AuditEvent.event_type == "schema.refreshed")
        .order_by(AuditEvent.created_at.desc()).limit(1)
    ).scalar_one()
    assert event.target_id == conn_id and event.metadata_json["changed"] is False

    listed = demo_client.get("/connections", params={"workspace_id": demo["workspace_id"]}).json()["items"]
    mine = next(c for c in listed if c["id"] == conn_id)
    assert mine["schema_version"] == before["version"] and mine["last_schema_sync_at"] is not None


def test_viewer_may_refresh_schema(viewer_client, demo):
    assert viewer_client.post(f"/connections/{demo['connection_id']}/schema/refresh").status_code == 200


def test_sandbox_ddl_creates_a_new_version_and_only_public_and_sandbox_are_visible(demo_client, make_user):
    """Uses a private workspace so version numbers of the shared demo connection stay stable."""
    from app.db.targets import get_target_engine

    me = make_user()
    headers, conn_id = me["headers"], me["connection_id"]
    first = demo_client.client.get(f"{API}/connections/{conn_id}/schema", headers=headers).json()
    assert first["version"] == 1

    table = f"t_{uuid.uuid4().hex[:10]}"
    hidden_schema = f"hidden_{uuid.uuid4().hex[:8]}"
    owner = get_target_engine("university", "owner")
    with owner.begin() as conn:
        conn.exec_driver_sql(f'CREATE TABLE sandbox."{table}" (id integer PRIMARY KEY, label text NOT NULL)')
        conn.exec_driver_sql(f'COMMENT ON TABLE sandbox."{table}" IS \'temp test table\'')
    try:
        # A sandbox table no workspace owns is invisible: the snapshot does not change.
        unowned = demo_client.client.post(f"{API}/connections/{conn_id}/schema/refresh", headers=headers).json()
        assert unowned["changed"] is False and unowned["snapshot"]["version"] == 1
        # Record this workspace as its owner (what an approved proposal or an import does).
        from app.db.session import session_scope
        from app.models import SandboxTable

        with session_scope() as session:
            session.add(SandboxTable(workspace_id=me["workspace_id"], target_key="university", table_name=table,
                                     source="import", created_by=me["user"]["id"]))
        refreshed = demo_client.client.post(f"{API}/connections/{conn_id}/schema/refresh", headers=headers).json()
        assert refreshed["changed"] is True
        assert refreshed["previous_version"] == 1
        snap = refreshed["snapshot"]
        assert snap["version"] == 2 and snap["hash"] != first["hash"]
        sandbox = next(s for s in snap["schemas"] if s["name"] == "sandbox")
        created = next(t for t in sandbox["tables"] if t["name"] == table)
        assert created["qualified_name"] == f"sandbox.{table}"
        assert created["comment"] == "temp test table"
        assert created["primary_key"] == ["id"] and created["row_estimate"] == 0
        assert [t["name"] for t in snap["schemas"][0]["tables"]] == UNIVERSITY_TABLES

        # The reader got SELECT through default privileges; it still cannot write.
        with get_target_engine("university", "reader").connect() as conn:
            assert conn.execute(text(f'SELECT count(*) FROM sandbox."{table}"')).scalar_one() == 0
    finally:
        with owner.begin() as conn:
            conn.exec_driver_sql(f'DROP TABLE IF EXISTS sandbox."{table}"')
        from sqlalchemy import delete

        from app.db.session import session_scope
        from app.models import SandboxTable

        with session_scope() as session:
            session.execute(delete(SandboxTable).where(SandboxTable.table_name == table))
    again = demo_client.client.post(f"{API}/connections/{conn_id}/schema/refresh", headers=headers).json()
    assert again["changed"] is True and again["snapshot"]["version"] == 3
    assert again["snapshot"]["hash"] == first["hash"]
    del hidden_schema


def test_snapshot_model_helpers(demo, db):
    from app.models import DbConnection
    from app.services.schema import get_snapshot

    snap = get_snapshot(db, db.get(DbConnection, demo["connection_id"]))
    assert snap.schema_names() == ["public", "sandbox"]
    assert set(UNIVERSITY_TABLES) <= {t.name for t in snap.tables()}
    assert "public.students" in snap.table_names()
    for name in ("students", "public.students", "STUDENTS", 'public."students"'):
        assert snap.find_table(name).qualified_name == "public.students"
    assert snap.find_table("students", "public").name == "students"
    assert snap.find_table("students", "sandbox") is None
    assert snap.find_table("nope") is None and snap.find_table("pg_catalog.pg_class") is None
    students = snap.find_table("students")
    assert students.column("CGPA").type == "numeric(3,2)"
    assert students.column("missing") is None
    assert students.column_names()[0] == "student_id"
    dumped = snap.model_dump(mode="json", by_alias=True)
    assert dumped["schemas"][0]["tables"][0]["schema"] == "public"
    assert "schema_name" not in dumped["schemas"][0]["tables"][0]


# --------------------------------------------------------------------------- #
# Database-level enforcement of the three roles
# --------------------------------------------------------------------------- #

def test_reader_role_cannot_write_or_create(client):
    from sqlalchemy.exc import DBAPIError

    from app.db.targets import get_target_engine

    reader = get_target_engine("university", "reader")
    statements = [
        "UPDATE students SET cgpa = 4.00 WHERE student_id = 1",
        "DELETE FROM enrollments WHERE enrollment_id = 1",
        "INSERT INTO departments (department_name) VALUES ('HACK')",
        "CREATE TABLE sandbox.reader_made (id int)",
        "CREATE TABLE public.reader_made (id int)",
        "CREATE TEMP TABLE reader_tmp (id int)",
        "DROP TABLE students",
        "TRUNCATE enrollments",
    ]
    for sql in statements:
        with reader.connect() as conn:
            with pytest.raises(DBAPIError):
                conn.exec_driver_sql(sql)
            conn.rollback()
    # Even after trying to switch the session to read-write, privileges still block writes.
    with reader.connect() as conn:
        conn.exec_driver_sql("SET default_transaction_read_only = off")
        conn.commit()
        with pytest.raises(DBAPIError) as info:
            conn.exec_driver_sql("UPDATE students SET cgpa = 4.00 WHERE student_id = 1")
        assert getattr(info.value.orig, "sqlstate", None) == "42501"
        conn.rollback()
        conn.exec_driver_sql("RESET default_transaction_read_only")
        conn.commit()
    with reader.connect() as conn:
        assert conn.execute(text("SELECT cgpa::text FROM students WHERE student_id = 1")).scalar_one() == "3.92"


def test_writer_role_can_change_rows_but_not_schema(client):
    from sqlalchemy.exc import DBAPIError

    from app.db.targets import get_target_engine

    writer = get_target_engine("university", "writer")
    with writer.connect() as conn:
        tx = conn.begin()
        updated = conn.exec_driver_sql("UPDATE students SET cgpa = cgpa WHERE student_id = 1").rowcount
        assert updated == 1
        tx.rollback()
    for sql in ("CREATE TABLE sandbox.writer_made (id int)", "DROP TABLE enrollments", "TRUNCATE enrollments",
                "ALTER TABLE students ADD COLUMN hacked int", "CREATE TABLE public.writer_made (id int)"):
        with writer.connect() as conn:
            with pytest.raises(DBAPIError):
                conn.exec_driver_sql(sql)
            conn.rollback()


def test_target_roles_cannot_reach_the_platform_database(client):
    import psycopg
    from sqlalchemy.engine import make_url

    from app.core.config import get_settings

    settings = get_settings()
    for attr in ("target_reader_url", "target_writer_url", "target_owner_url"):
        url = make_url(getattr(settings, attr).replace("+psycopg", ""))
        with pytest.raises(psycopg.OperationalError):
            psycopg.connect(
                host=url.host, port=url.port, user=url.username, password=url.password,
                dbname="queryflow", connect_timeout=5,
            ).close()


def test_apply_read_limits_makes_the_transaction_read_only_with_timeouts(demo, db):
    from sqlalchemy.exc import DBAPIError

    from app.db.targets import apply_read_limits, apply_write_limits, target_connection
    from app.models import DbConnection

    connection = db.get(DbConnection, demo["connection_id"])
    with target_connection(connection, "reader") as conn:
        assert not conn.in_transaction()
        with conn.begin():
            apply_read_limits(conn, statement_timeout_ms=1234)
            assert conn.exec_driver_sql("SHOW statement_timeout").scalar_one() == "1234ms"
            assert conn.exec_driver_sql("SHOW lock_timeout").scalar_one() == "2s"
            assert conn.exec_driver_sql("SHOW transaction_read_only").scalar_one() == "on"
    with target_connection(connection, "reader") as conn:
        with conn.begin():
            apply_read_limits(conn, statement_timeout_ms=200)
            with pytest.raises(DBAPIError) as info:
                conn.exec_driver_sql("SELECT pg_sleep(2)")
            assert getattr(info.value.orig, "sqlstate", None) == "57014"  # query_canceled
    with target_connection(connection, "writer") as conn:
        with conn.begin() as tx:
            apply_write_limits(conn)
            assert conn.exec_driver_sql("SHOW statement_timeout").scalar_one() == "5s"
            assert conn.exec_driver_sql("SHOW transaction_read_only").scalar_one() == "off"
            tx.rollback()


def test_unknown_target_key_is_refused_by_the_engine_manager():
    from app.core.errors import ForbiddenError
    from app.db.targets import get_target_engine

    with pytest.raises(ForbiddenError) as info:
        get_target_engine("some-other-host", "reader")
    assert info.value.code == "ARBITRARY_HOST_NOT_ALLOWED"

"""Managed single-instance mode (QF_ADMIN_DATABASE_URL) and embedded URL handling.

The provisioning test uses its OWN throwaway PostgreSQL cluster (pgserver in a
temp directory), never the session's embedded cluster: roles are cluster-global
and the target database name is fixed, so sharing would disturb other tests.
The admin role is deliberately NOT a superuser (CREATEDB + CREATEROLE only),
which is what managed providers hand out."""

from __future__ import annotations

import psycopg
import pytest
from sqlalchemy.engine import make_url

from app.core.config import DEFAULT_SECRET_KEY, get_settings
from app.db import bootstrap

SECRET = "managed-mode-test-secret-key"


def _conninfo(url: str) -> str:
    return make_url(url).set(drivername="postgresql").render_as_string(hide_password=False)


def _settings(admin_url: str, secret: str = SECRET):
    return get_settings().model_copy(update={"qf_admin_database_url": admin_url, "app_secret_key": secret})


# ------------------------------------------------------------------ pure helpers

def test_embedded_uri_parsing_tcp_and_unix_socket():
    tcp = bootstrap._superuser_parts("postgresql://postgres:@127.0.0.1:54321/postgres")
    assert (tcp["host"], tcp["port"], tcp["user"]) == ("127.0.0.1", 54321, "postgres")

    sock = bootstrap._superuser_parts("postgresql://postgres:@/postgres?host=/tmp/qf data/pg")
    assert (sock["host"], sock["port"]) == ("/tmp/qf data/pg", 5432)


def test_embedded_url_for_unix_socket_reaches_libpq_as_host_parameter():
    from sqlalchemy.dialects.postgresql.psycopg import PGDialect_psycopg

    url = bootstrap._url({"host": "/tmp/qf data/pg", "port": 5432}, "queryflow_reader", "p@ss/word", "university")
    parsed = make_url(url)
    assert parsed.database == "university"
    assert parsed.username == "queryflow_reader"
    assert parsed.password == "p@ss/word"
    _, kwargs = PGDialect_psycopg().create_connect_args(parsed)
    assert kwargs["host"] == "/tmp/qf data/pg"
    assert str(kwargs["port"]) == "5432"
    assert kwargs["dbname"] == "university"

    tcp = make_url(bootstrap._url({"host": "127.0.0.1", "port": 5999}, "u", "p", "queryflow"))
    assert (tcp.host, tcp.port, tcp.database) == ("127.0.0.1", 5999, "queryflow")


def test_derived_role_passwords_are_stable_and_distinct():
    reader = bootstrap.derived_role_password(SECRET, bootstrap.READER_ROLE)
    writer = bootstrap.derived_role_password(SECRET, bootstrap.WRITER_ROLE)
    assert reader == bootstrap.derived_role_password(SECRET, bootstrap.READER_ROLE)
    assert reader != writer
    assert reader != bootstrap.derived_role_password(SECRET + "x", bootstrap.READER_ROLE)
    assert len(reader) >= 40 and SECRET not in reader


def test_managed_mode_refuses_default_secret_and_bad_urls():
    with pytest.raises(RuntimeError, match="APP_SECRET_KEY"):
        bootstrap.provision_managed(_settings("postgresql://a:b@127.0.0.1:1/platform", DEFAULT_SECRET_KEY))
    with pytest.raises(RuntimeError, match="user, a host and a database"):
        bootstrap.provision_managed(_settings("postgresql://127.0.0.1:1/"))
    with pytest.raises(RuntimeError, match="platform database"):
        bootstrap.provision_managed(_settings("postgresql://a:b@127.0.0.1:1/university"))


def test_managed_mode_reports_unreachable_server_without_leaking_the_password():
    with pytest.raises(RuntimeError) as excinfo:
        bootstrap.provision_managed(_settings("postgresql://admin:very-secret-pw@127.0.0.1:1/platform"))
    assert "very-secret-pw" not in str(excinfo.value)
    assert "provisioning failed" in str(excinfo.value)


def test_embedded_start_retry_drops_the_half_started_cached_instance(tmp_path, monkeypatch):
    """pgserver caches an instance by path before its 10 s start timeout fires. The retry
    must evict it, or the next get_server() returns a handle with no postmaster info."""
    import subprocess
    import types

    pg_dir = tmp_path / "pg"
    instances: dict = {}
    calls: list[int] = []

    def get_server(path):
        calls.append(1)
        if path in instances:
            return instances[path]
        handle = object()
        instances[path] = handle
        if len(calls) == 1:
            raise subprocess.TimeoutExpired("pg_ctl", 10)
        return handle

    fake = types.SimpleNamespace(get_server=get_server, PostgresServer=types.SimpleNamespace(_instances=instances))
    monkeypatch.setattr("time.sleep", lambda _s: None)
    first_stale = None

    def spy(path):
        nonlocal first_stale
        if calls and first_stale is None:
            first_stale = instances.get(path)
        return get_server(path)

    fake.get_server = spy
    server = bootstrap._get_server_with_recovery(fake, pg_dir, attempts=3, delay_s=0)
    assert len(calls) == 2
    assert first_stale is None, "the half-started instance was still cached on retry"
    assert server is instances[pg_dir]


# ------------------------------------------------------------- real provisioning

@pytest.fixture(scope="module")
def cluster(tmp_path_factory):
    import os
    import shutil
    import uuid
    from pathlib import Path

    import pgserver

    # Python 3.12+ on Windows creates pytest's temp folders owner-only (mode 0o700 becomes an
    # ACL), and initdb then fails with "could not create directory ...: File exists". Use the
    # suite's data directory when one is set (CI and conftest set QF_DATA_DIR).
    data_dir = os.environ.get("QF_DATA_DIR")
    if data_dir:
        root = Path(data_dir) / f"managed-pg-{uuid.uuid4().hex[:8]}"
        root.mkdir(parents=True, exist_ok=True)
    else:
        root = tmp_path_factory.mktemp("managed-pg")
    server = pgserver.get_server(root / "pg", cleanup_mode="delete")
    base = bootstrap._superuser_parts(server.get_uri())
    with bootstrap._connect(base, "postgres") as su:
        su.execute("CREATE ROLE qf_admin LOGIN NOSUPERUSER CREATEDB CREATEROLE PASSWORD 'admin-pw'")
        su.execute("CREATE ROLE qf_limited LOGIN NOSUPERUSER CREATEDB NOCREATEROLE PASSWORD 'limited-pw'")
        su.execute("CREATE DATABASE qf_platform OWNER qf_admin")
        su.execute("CREATE DATABASE qf_limited_platform OWNER qf_limited")
    try:
        yield base
    finally:
        server.cleanup()
        if data_dir:
            shutil.rmtree(root, ignore_errors=True)


def test_managed_provisioning_with_a_non_superuser_admin(cluster):
    base = cluster
    if str(base["host"]).startswith("/"):
        # On Linux/macOS pgserver listens on a unix socket only. Managed mode takes a
        # TCP URL (QF_ADMIN_DATABASE_URL), so this end-to-end check needs a TCP cluster.
        pytest.skip("embedded PostgreSQL is socket-only on this platform; managed mode needs a TCP host")

    # 1. An admin role without CREATEROLE gets an actionable error (roles do not exist yet).
    limited_url = bootstrap._url(base, "qf_limited", "limited-pw", "qf_limited_platform")
    with pytest.raises(RuntimeError, match="CREATEROLE"):
        bootstrap.provision_managed(_settings(limited_url))

    # 2. CREATEDB + CREATEROLE is enough.
    admin_url = bootstrap._url(base, "qf_admin", "admin-pw", "qf_platform")
    urls = bootstrap.provision_managed(_settings(admin_url))
    assert set(urls) == {"PLATFORM_DATABASE_URL", "TARGET_OWNER_URL", "TARGET_READER_URL", "TARGET_WRITER_URL"}
    assert make_url(urls["PLATFORM_DATABASE_URL"]).database == "qf_platform"
    for key in ("TARGET_OWNER_URL", "TARGET_READER_URL", "TARGET_WRITER_URL"):
        assert make_url(urls[key]).database == "university"
    assert make_url(urls["TARGET_READER_URL"]).username == "queryflow_reader"
    assert make_url(urls["TARGET_WRITER_URL"]).username == "queryflow_writer"
    assert make_url(urls["TARGET_OWNER_URL"]).username == "qf_admin"
    assert make_url(urls["TARGET_READER_URL"]).password == bootstrap.derived_role_password(SECRET, "queryflow_reader")

    # 3. Idempotent.
    assert bootstrap.provision_managed(_settings(admin_url)) == urls

    # 3b. Query parameters of the admin URL (sslmode, channel_binding, ... on hosted providers)
    #     are kept in every derived URL, and provisioning connects with them.
    with_params = bootstrap.provision_managed(_settings(admin_url + "?sslmode=prefer&application_name=qf-test"))
    for key, value in with_params.items():
        assert make_url(value).query == {"sslmode": "prefer", "application_name": "qf-test"}, key
        assert make_url(value).set(query={}) == make_url(urls[key]), key
    with psycopg.connect(_conninfo(with_params["TARGET_READER_URL"]), autocommit=True) as reader:
        assert reader.execute("SELECT current_setting('application_name')").fetchone()[0] == "qf-test"

    # 4. Target content and role attributes.
    with psycopg.connect(_conninfo(urls["TARGET_OWNER_URL"]), autocommit=True) as owner:
        assert owner.execute("SELECT rolsuper FROM pg_roles WHERE rolname = current_user").fetchone()[0] is False
        tables = {r[0] for r in owner.execute("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")}
        assert tables == {"departments", "students", "courses", "enrollments"}
        assert owner.execute("SELECT 1 FROM pg_namespace WHERE nspname = 'sandbox'").fetchone()
        flags = owner.execute(
            "SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolinherit FROM pg_roles "
            "WHERE rolname IN ('queryflow_reader', 'queryflow_writer') ORDER BY rolname"
        ).fetchall()
        assert flags == [("queryflow_reader", False, False, False, False),
                         ("queryflow_writer", False, False, False, False)]
        # Approved DDL path: the owner creates a sandbox table; default privileges cover it.
        owner.execute("CREATE TABLE sandbox.managed_probe (id integer PRIMARY KEY, label text)")

    # 5. Reader: SELECT only.
    with psycopg.connect(_conninfo(urls["TARGET_READER_URL"]), autocommit=True) as reader:
        assert reader.execute("SELECT count(*) FROM students").fetchone()[0] >= 40
        assert reader.execute("SELECT count(*) FROM sandbox.managed_probe").fetchone()[0] == 0
        assert reader.execute("SHOW default_transaction_read_only").fetchone()[0] == "on"
        with pytest.raises(psycopg.Error):
            reader.execute("UPDATE students SET cgpa = 0 WHERE student_id = 1")
        reader.execute("SET default_transaction_read_only = off")
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            reader.execute("UPDATE students SET cgpa = 0 WHERE student_id = 1")
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            reader.execute("CREATE TABLE sandbox.nope (id integer)")

    # 6. Writer: row changes, no DDL.
    with psycopg.connect(_conninfo(urls["TARGET_WRITER_URL"]), autocommit=True) as writer:
        writer.execute("INSERT INTO sandbox.managed_probe (id, label) VALUES (1, 'x')")
        writer.execute("DELETE FROM sandbox.managed_probe WHERE id = 1")
        for ddl in ("CREATE TABLE sandbox.nope (id integer)", "CREATE TABLE public.nope (id integer)",
                    "DROP TABLE students", "TRUNCATE enrollments"):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                writer.execute(ddl)

    # 7. Neither target role can reach the platform database.
    for key in ("TARGET_READER_URL", "TARGET_WRITER_URL"):
        platform_as_role = make_url(urls[key]).set(database="qf_platform")
        with pytest.raises(psycopg.OperationalError):
            psycopg.connect(_conninfo(platform_as_role.render_as_string(hide_password=False)), connect_timeout=5).close()

    with psycopg.connect(_conninfo(urls["TARGET_OWNER_URL"]), autocommit=True) as owner:
        owner.execute("DROP TABLE sandbox.managed_probe")

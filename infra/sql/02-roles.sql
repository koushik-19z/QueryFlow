-- QueryFlow target roles and privileges (plan Appendix A.3, extended).
--
-- Run connected to the target database ("university") as a superuser, after
-- 01-university.sql. Idempotent. Works as a docker-entrypoint-initdb.d script
-- and is applied through psycopg by the embedded bootstrap.
--
--   queryflow_reader  SELECT only, default_transaction_read_only = on.
--                     Used for EVERY read QueryFlow performs.
--   queryflow_writer  SELECT/INSERT/UPDATE/DELETE, no DDL.
--                     Used ONLY for mutations a workspace admin approved.
--   <owner>           The role that owns the Appendix A tables. Used for schema
--                     introspection and approved DDL, which is confined to the
--                     dedicated schema "sandbox".
--
-- The passwords below are LOCAL PLACEHOLDERS (same convention as the plan).
-- Change them before exposing the database:
--   ALTER ROLE queryflow_reader PASSWORD '...';
--   ALTER ROLE queryflow_writer PASSWORD '...';
-- and put the same values in TARGET_READER_URL / TARGET_WRITER_URL.
-- The embedded bootstrap replaces them with locally generated passwords.

DO $create_roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'queryflow_reader') THEN
    CREATE ROLE queryflow_reader
      LOGIN PASSWORD 'replace-this-local-reader-password'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'queryflow_writer') THEN
    CREATE ROLE queryflow_writer
      LOGIN PASSWORD 'replace-this-local-writer-password'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
END
$create_roles$;

DO $privileges$
DECLARE
  v_db    name := current_database();
  v_owner name;
BEGIN
  -- The schema owner is whoever owns the Appendix A tables.
  SELECT tableowner INTO v_owner
    FROM pg_catalog.pg_tables
   WHERE schemaname = 'public' AND tablename = 'students';
  IF v_owner IS NULL THEN
    v_owner := current_user;
  END IF;

  -- Dedicated schema for approved DDL (image proposals, CSV imports).
  EXECUTE format('CREATE SCHEMA IF NOT EXISTS sandbox AUTHORIZATION %I', v_owner);
  EXECUTE format('ALTER SCHEMA sandbox OWNER TO %I', v_owner);

  -- Nobody but the owner may create objects; nothing is implicit for PUBLIC.
  REVOKE CREATE ON SCHEMA public FROM PUBLIC;
  REVOKE ALL ON SCHEMA sandbox FROM PUBLIC;
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', v_db);
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM queryflow_reader, queryflow_writer', v_db);
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO queryflow_reader, queryflow_writer', v_db);
  EXECUTE format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO %I', v_db, v_owner);
  EXECUTE format('GRANT USAGE, CREATE ON SCHEMA public TO %I', v_owner);

  REVOKE ALL ON SCHEMA public, sandbox FROM queryflow_reader, queryflow_writer;
  GRANT USAGE ON SCHEMA public, sandbox TO queryflow_reader, queryflow_writer;

  -- Reader: SELECT only.
  REVOKE ALL ON ALL TABLES IN SCHEMA public, sandbox FROM queryflow_reader;
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA public, sandbox FROM queryflow_reader;
  GRANT SELECT ON ALL TABLES IN SCHEMA public, sandbox TO queryflow_reader;

  -- Writer: row changes only (SELECT is needed to evaluate WHERE clauses). No DDL, no TRUNCATE.
  REVOKE ALL ON ALL TABLES IN SCHEMA public, sandbox FROM queryflow_writer;
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public, sandbox TO queryflow_writer;
  GRANT USAGE ON ALL SEQUENCES IN SCHEMA public, sandbox TO queryflow_writer;

  -- Future tables created by the owner (approved sandbox DDL) get the same grants.
  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public, sandbox GRANT SELECT ON TABLES TO queryflow_reader',
    v_owner);
  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public, sandbox GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO queryflow_writer',
    v_owner);
  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public, sandbox GRANT USAGE ON SEQUENCES TO queryflow_writer',
    v_owner);
END
$privileges$;

-- Role-level session defaults. The application additionally opens READ ONLY
-- transactions and sets tighter per-transaction timeouts.
ALTER ROLE queryflow_reader SET default_transaction_read_only = on;
ALTER ROLE queryflow_reader SET statement_timeout = '30s';
ALTER ROLE queryflow_reader SET lock_timeout = '5s';
ALTER ROLE queryflow_reader SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE queryflow_reader SET search_path = public, sandbox;

ALTER ROLE queryflow_writer SET statement_timeout = '60s';
ALTER ROLE queryflow_writer SET lock_timeout = '5s';
ALTER ROLE queryflow_writer SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE queryflow_writer SET search_path = public, sandbox;

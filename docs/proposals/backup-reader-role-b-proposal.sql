-- Proposal (design B): a narrow, read-only login for the nightly backup.
-- PRODUCTION project only. Supersedes backup-reader-role-proposal.sql
-- (design A, pg_read_all_data), which would also have let the backup login
-- read auth.refresh_tokens / auth.sessions (usable to sign in as any user)
-- and pg_authid (every database login's password verifier).
--
-- What backup_reader can do:
--   - read every table and sequence in public and drizzle (now and future
--     ones created by postgres, through default privileges), see the
--     functions in private (for pg_dump's structure copy), and read
--     auth.users / auth.identities ONLY through two postgres-owned views in
--     backup_export (postgres can't grant USAGE on the auth schema itself)
--   - BYPASSRLS: pg_dump refuses to run on tables with row-level security
--     without it; it only affects what the role can READ
-- What it can't do: write anything, create or change objects, read other
--   auth tables, pg_authid, Vault or Storage, become another role, create
--   roles or databases. Sessions start read-only; at most 2 connections.
--
-- The password: never written here. scram-verifier.mjs (in the local
-- workpilot-backup-tools folder) fills in the PASSWORD placeholder with a SCRAM-SHA-256
-- verifier made locally from the password, so Supabase only ever sees the
-- verifier. Rehearse first: scripts/db/check-backup-reader.mjs --rehearse.
-- Rollback: backup-reader-role-b-rollback.sql.

BEGIN;

CREATE ROLE backup_reader
  WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS
  CONNECTION LIMIT 2
  PASSWORD '<SCRAM-VERIFIER>';
ALTER ROLE backup_reader SET default_transaction_read_only = on;

-- App schemas: read only
GRANT USAGE ON SCHEMA public, private, drizzle TO backup_reader;
GRANT SELECT ON ALL TABLES    IN SCHEMA public, drizzle TO backup_reader;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public, drizzle TO backup_reader;
-- Tables added by future migrations are readable automatically
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public  GRANT SELECT ON TABLES    TO backup_reader;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public  GRANT SELECT ON SEQUENCES TO backup_reader;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA drizzle GRANT SELECT ON TABLES    TO backup_reader;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA drizzle GRANT SELECT ON SEQUENCES TO backup_reader;

-- Accounts: exactly two tables, through postgres-owned views
CREATE SCHEMA backup_export AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA backup_export FROM PUBLIC;
CREATE VIEW backup_export.auth_users      AS SELECT * FROM auth.users;
CREATE VIEW backup_export.auth_identities AS SELECT * FROM auth.identities;
REVOKE ALL ON ALL TABLES IN SCHEMA backup_export FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE  ON SCHEMA backup_export TO backup_reader;
GRANT SELECT ON backup_export.auth_users, backup_export.auth_identities TO backup_reader;

COMMIT;

-- SUPERSEDED (2026-12-01) by backup-reader-role-b-proposal.sql (design B):
-- pg_read_all_data also reads auth.refresh_tokens / auth.sessions and
-- pg_authid. Kept for the record; do not run.
--
-- Proposal: a read-only login role for automated backups (PRODUCTION project only).
-- Status: PROPOSED, not applied. Needs the owner's approval, and runs only on
-- the new production project (the development database stays unchanged).
--
-- Why: the backup job needs to read every row (RLS would otherwise hide
-- data). Giving it the main `postgres` password would also let it change or
-- delete anything. This role can only read.
--
-- What it can do:  read all tables (pg_read_all_data), bypassing RLS.
-- What it can't:   insert/update/delete, change schema, create roles, log in
--                  as anyone else. Connection limit 2.
-- Risks:
--   * Anyone with its password can read ALL data, including personal data.
--     The password lives only in GitHub Actions secrets; rotate it if exposed.
--   * pg_read_all_data includes Supabase-internal schemas (auth, storage).
--     Needed for auth.users / auth.identities in the dump.
-- Rollback: backup-reader-role-rollback (below).
--
-- Run as `postgres` in the production project's SQL editor, replacing the
-- password with a long random value (never commit it):

CREATE ROLE backup_reader LOGIN BYPASSRLS CONNECTION LIMIT 2 PASSWORD '<long-random-password>';
GRANT pg_read_all_data TO backup_reader;
ALTER ROLE backup_reader SET default_transaction_read_only = on;

-- Rollback:
--   DROP ROLE backup_reader;

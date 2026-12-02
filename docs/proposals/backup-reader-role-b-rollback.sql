-- Rollback for backup-reader-role-b-proposal.sql (PRODUCTION).
-- Removes the views, the role, its grants and its default privileges.
-- Touches nothing else: backup_reader owns no objects.

BEGIN;
DROP SCHEMA IF EXISTS backup_export CASCADE;
DROP OWNED BY backup_reader;   -- revokes its grants and default privileges
DROP ROLE backup_reader;
COMMIT;

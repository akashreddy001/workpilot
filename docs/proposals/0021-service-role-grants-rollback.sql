-- Rollback for proposed migration 0021 (PRODUCTION ONLY). Restores exactly the
-- service_role privileges production had before 0021, as recorded by the
-- read-only comparison of 2026-12-02. Do NOT run on development: it never had
-- these grants, so this would widen its privileges.
-- Run in ONE transaction, then remove 0021's row from
-- drizzle.__drizzle_migrations.

-- 1. Existing objects (the 18 app tables, 2 sequences, 2 functions).
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.activity_log, public.admin_audit_log, public.departments, public.labels,
  public.notifications, public.platform_admins, public.project_access, public.projects,
  public.task_attachments, public.task_checklist_items, public.task_comments,
  public.task_labels, public.task_reviews, public.tasks, public.users,
  public.workspace_invites, public.workspace_members, public.workspaces
  TO service_role;
GRANT SELECT, UPDATE, USAGE ON SEQUENCE public.activity_log_id_seq, public.admin_audit_log_id_seq TO service_role;
GRANT EXECUTE ON FUNCTION public.handle_new_auth_user() TO service_role;
GRANT EXECUTE ON FUNCTION public.handle_auth_user_email_change() TO service_role;

-- 2. Default privileges for objects postgres creates in public.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT SELECT, UPDATE, USAGE ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO service_role;

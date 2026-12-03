-- PROPOSAL (not applied anywhere): migration 0021, least-privilege grants for
-- service_role in the public schema. Review only. See
-- docs/proposals/production-migration-0021-plan.md for the rehearsal plan and
-- risk assessment, and 0021-service-role-grants-rollback.sql for the rollback.
--
-- WHY: migration 0003 removed Supabase's default table grants for anon and
-- authenticated (and their default privileges for future tables), but never
-- touched service_role. On production (an older Supabase default), service_role
-- therefore holds SELECT/INSERT/UPDATE/DELETE on every app table, USAGE/SELECT/
-- UPDATE on the two identity sequences and EXECUTE on the two auth trigger
-- functions, and gets the same on every new table. Development doesn't (newer
-- Supabase default), and every test (RLS 414, integration, browser) ran there.
-- service_role bypasses RLS, so these grants mean full read/write of all app
-- data for anyone using the project's secret key, should the Data API ever be
-- switched on. WorkPilot never uses service_role: the app connects as postgres
-- and switches to authenticated per request.
--
-- RESULT: service_role privileges in public become exactly development's:
--   tables      TRUNCATE, REFERENCES, TRIGGER, MAINTAIN only (left as they are)
--   sequences   none
--   functions   none on WorkPilot's functions
--   defaults    for objects postgres creates in public: as above
-- On development every statement is a no-op (it already has this state).
--
-- NOT TOUCHED: anon, authenticated, backup_reader and PUBLIC grants; the
-- storage, auth, private and drizzle schemas; Supabase's own
-- public.rls_auto_enable() (event-trigger function, can't be called directly,
-- managed by Supabase); default privileges of supabase_admin (only Supabase can
-- change those, and WorkPilot creates nothing as supabase_admin).
--
-- Trigger functions don't need EXECUTE for the role that fires the trigger
-- (Postgres checks it when the trigger is created), so sign-up and email
-- change keep working, as they do on development today.

-- 1. Existing objects.
REVOKE SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public FROM service_role;
--> statement-breakpoint
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM service_role;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.handle_new_auth_user() FROM service_role;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.handle_auth_user_email_change() FROM service_role;
--> statement-breakpoint
-- 2. Future objects created by postgres (i.e. by later migrations) in public.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM service_role;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM service_role;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM service_role;

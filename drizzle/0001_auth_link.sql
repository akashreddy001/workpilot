ALTER TABLE "users" ALTER COLUMN "id" DROP DEFAULT;--> statement-breakpoint
-- Hand-written below: not tracked in the Drizzle snapshot.
-- 1. public.users.id must be a Supabase Auth user; deleting the auth user deletes the profile.
ALTER TABLE "public"."users" ADD CONSTRAINT "users_id_auth_users_id_fk" FOREIGN KEY ("id") REFERENCES "auth"."users"("id") ON DELETE cascade;--> statement-breakpoint
-- 2. Create the profile row when someone signs up.
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.users (id, email, name)
  VALUES (NEW.id, NEW.email, NULLIF(NEW.raw_user_meta_data ->> 'name', ''))
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();--> statement-breakpoint
-- 3. Keep the profile email in sync when a user changes it.
CREATE OR REPLACE FUNCTION public.handle_auth_user_email_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.users SET email = NEW.email, updated_at = now() WHERE id = NEW.id;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER on_auth_user_email_changed
  AFTER UPDATE OF email ON auth.users
  FOR EACH ROW WHEN (OLD.email IS DISTINCT FROM NEW.email)
  EXECUTE FUNCTION public.handle_auth_user_email_change();--> statement-breakpoint
-- Trigger functions are not meant to be called through the API.
REVOKE EXECUTE ON FUNCTION public.handle_new_auth_user() FROM PUBLIC, anon, authenticated;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.handle_auth_user_email_change() FROM PUBLIC, anon, authenticated;--> statement-breakpoint
-- 4. Backfill profiles for any auth users that already exist.
INSERT INTO public.users (id, email, name)
SELECT id, email, NULLIF(raw_user_meta_data ->> 'name', '') FROM auth.users WHERE email IS NOT NULL
ON CONFLICT (id) DO NOTHING;--> statement-breakpoint
-- 5. RLS does not apply to TRUNCATE, so the API roles must not hold it.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM anon, authenticated;

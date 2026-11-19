-- =============================================================================
-- APPROVED AND APPLIED as drizzle/0008_attachments.sql (kept for review history).
-- Migration 0008 (Phase 3, stage 3): task attachments.
--
-- Limits (decision D4, proposed defaults; easy to change before applying):
--   - max 10 MB per file, max 20 files per task
--   - allowed types: PNG, JPEG, GIF, WebP images; PDF; plain text; CSV;
--     Word, Excel and PowerPoint (.docx, .xlsx, .pptx)
--   - NOT allowed: SVG and HTML (can carry scripts), executables, archives
--     (.zip can hide anything), legacy Office files with macros
--   - Supabase free tier storage is 1 GB in total (about 100 files at the
--     maximum size; typical screenshots and PDFs are far smaller)
--
-- How files flow (no service-role key; every Storage call uses the signed-in
-- user's own session, so the storage policies below always apply):
--   1. Start: the server checks the user may attach to the task, validates
--      name/type/size, and inserts a PENDING task_attachments row (RLS). It
--      then asks Storage for a signed upload URL for exactly that row's path.
--      Storage only signs it if the INSERT policy below passes (a pending row
--      by this user for this exact path).
--   2. Upload: the browser sends the file straight to Storage with that URL
--      (no large request bodies through our server). Storage itself enforces
--      the bucket's size limit and allowed types.
--   3. Finish: private.finish_attachment(id) checks the stored object really
--      exists, reads its ACTUAL size and type from Storage's own record, checks
--      them against the limits, and marks the row uploaded. Only then does the
--      file appear on the task.
--   4. Download: the server issues a 60-second signed URL (SELECT policy),
--      always as a download ("attachment"), never shown inline.
--   5. Delete: the server deletes the row and the file in one step (the row
--      delete is rolled back if Storage refuses).
--
-- Object path: <workspace_id>/<task_id>/<attachment_id>. The original file
-- name is stored only in the table (no user text in storage paths), and is
-- used as the download name.
--
-- Who can do what (same as comments):
--   - see/download: any active member of the workspace (all members see all
--     tasks today)
--   - attach: any active member, as themselves
--   - delete: the uploader, or admins and owners
--   - nobody can rename, replace or overwrite a file (no UPDATE)
--
-- Everything runs in Drizzle's single migration transaction.
-- Dry-run (rolled back):
--   npm run db:test-rls -- --dry-run docs/proposals/0008-attachments-proposal.sql
-- Rollback: docs/proposals/0008-attachments-rollback.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- PART A: table and indexes (what Drizzle will generate from schema.ts)
-- ---------------------------------------------------------------------------

CREATE TABLE "task_attachments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "task_id" uuid NOT NULL,
  -- Set by the database from the task (trigger), used by policies and paths.
  "workspace_id" uuid NOT NULL,
  "uploaded_by" uuid,
  -- <workspace_id>/<task_id>/<id>, set by the database (trigger).
  "object_path" text NOT NULL,
  "file_name" text NOT NULL,
  "content_type" text NOT NULL,
  "size_bytes" bigint NOT NULL,
  -- NULL while the upload is in progress; set by private.finish_attachment.
  "uploaded_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "task_attachments_object_path_unique" UNIQUE ("object_path"),
  CONSTRAINT "task_attachments_file_name_length" CHECK (char_length("file_name") BETWEEN 1 AND 255),
  CONSTRAINT "task_attachments_size" CHECK ("size_bytes" BETWEEN 1 AND 10485760),
  CONSTRAINT "task_attachments_content_type" CHECK ("content_type" IN (
    'image/png', 'image/jpeg', 'image/gif', 'image/webp',
    'application/pdf', 'text/plain', 'text/csv',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'))
);
--> statement-breakpoint
ALTER TABLE "task_attachments" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "task_attachments" ADD CONSTRAINT "task_attachments_task_id_tasks_id_fk"
  FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE "task_attachments" ADD CONSTRAINT "task_attachments_workspace_id_workspaces_id_fk"
  FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE "task_attachments" ADD CONSTRAINT "task_attachments_uploaded_by_users_id_fk"
  FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null;
--> statement-breakpoint
CREATE INDEX "task_attachments_task_idx" ON "task_attachments" ("task_id", "created_at");
--> statement-breakpoint
CREATE INDEX "task_attachments_workspace_idx" ON "task_attachments" ("workspace_id");
--> statement-breakpoint
-- Finds stale pending uploads for clean-up.
CREATE INDEX "task_attachments_pending_idx" ON "task_attachments" ("created_at") WHERE "uploaded_at" IS NULL;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- PART B: helpers, triggers, grants, RLS (hand-written)
-- ---------------------------------------------------------------------------

-- B1. Text -> uuid without raising on bad input (storage paths are user-facing
--     strings; a malformed path must simply match nothing).
CREATE FUNCTION private.try_uuid(s text)
RETURNS uuid
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT CASE WHEN s ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN s::uuid END
$$;
--> statement-breakpoint

-- B2. On insert the database decides everything except task, name, type and
--     claimed size: workspace (from the task), uploader (the caller), path,
--     pending state, timestamps. Also caps files per task. Invoker rights: if
--     the caller can't see the task, the lookup finds nothing and the insert
--     fails. Same pattern as the 0005 triggers.
CREATE FUNCTION private.prepare_attachment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  uid uuid := (SELECT auth.uid());
BEGIN
  SELECT p.workspace_id INTO NEW.workspace_id
  FROM public.tasks t JOIN public.projects p ON p.id = t.project_id
  WHERE t.id = NEW.task_id;
  IF NEW.workspace_id IS NULL THEN
    RAISE EXCEPTION 'Task not found' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF uid IS NOT NULL THEN
    NEW.uploaded_by := uid;
  END IF;
  NEW.object_path := NEW.workspace_id::text || '/' || NEW.task_id::text || '/' || NEW.id::text;
  NEW.uploaded_at := NULL;
  NEW.created_at := now();
  -- Serialise concurrent uploads to the same task so the cap can't be raced.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.task_id::text, 8));
  IF (SELECT count(*) FROM public.task_attachments a WHERE a.task_id = NEW.task_id) >= 20 THEN
    RAISE EXCEPTION 'A task can have at most 20 attachments' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER task_attachments_prepare BEFORE INSERT ON public.task_attachments
  FOR EACH ROW EXECUTE FUNCTION private.prepare_attachment();
--> statement-breakpoint

-- B3. Finish an upload. SECURITY DEFINER because it reads Storage's own record
--     of the object (storage.objects), which API callers can't read directly.
--     Why it's safe:
--       - acts only on a PENDING row uploaded by the caller (auth.uid())
--       - takes the size and type from Storage's record, never from the client,
--         and rejects anything outside the limits
--       - returns only true/false; reveals nothing about other files
--       - search_path = '' and fully qualified names; no dynamic SQL
--       - EXECUTE for authenticated only; lives in private (not exposed)
--     A rejected upload's row stays pending (invisible) and is cleaned up.
CREATE FUNCTION private.finish_attachment(attachment uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  a public.task_attachments%ROWTYPE;
  real_size bigint;
  real_type text;
BEGIN
  SELECT * INTO a FROM public.task_attachments
  WHERE id = attachment AND uploaded_by = (SELECT auth.uid()) AND uploaded_at IS NULL
  FOR UPDATE;
  IF NOT FOUND OR NOT private.has_role(a.workspace_id, 'member') THEN
    RETURN false;
  END IF;
  SELECT (o.metadata->>'size')::bigint, lower(split_part(o.metadata->>'mimetype', ';', 1))
    INTO real_size, real_type
  FROM storage.objects o
  WHERE o.bucket_id = 'task-attachments' AND o.name = a.object_path;
  IF real_size IS NULL OR real_size < 1 OR real_size > 10485760 OR real_type IS DISTINCT FROM a.content_type THEN
    RETURN false;
  END IF;
  UPDATE public.task_attachments SET uploaded_at = now(), size_bytes = real_size WHERE id = a.id;
  RETURN true;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.try_uuid(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION private.try_uuid(text) TO authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.prepare_attachment() FROM PUBLIC, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.finish_attachment(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION private.finish_attachment(uuid) TO authenticated;
--> statement-breakpoint

-- B4. Grants. INSERT on all columns because Drizzle lists every column (see
--     the 0005 amendment); the trigger overrides the ones clients don't
--     control. No UPDATE at all: finishing goes through B3.
GRANT SELECT, DELETE ON public.task_attachments TO authenticated;
--> statement-breakpoint
GRANT INSERT ON public.task_attachments TO authenticated;
--> statement-breakpoint

-- B5. Table policies.
CREATE POLICY attachments_select ON public.task_attachments FOR SELECT TO authenticated
  USING (private.has_role(workspace_id, 'member'));
--> statement-breakpoint
CREATE POLICY attachments_insert ON public.task_attachments FOR INSERT TO authenticated
  WITH CHECK (private.has_task_role(task_id, 'member') AND uploaded_by = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY attachments_delete ON public.task_attachments FOR DELETE TO authenticated
  USING (
    (uploaded_by = (SELECT auth.uid()) AND private.has_role(workspace_id, 'member'))
    OR private.has_role(workspace_id, 'admin'));
--> statement-breakpoint

-- B6. The private bucket. Storage enforces the size limit and type list on
--     every upload, independently of our code.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('task-attachments', 'task-attachments', false, 10485760, ARRAY[
  'image/png', 'image/jpeg', 'image/gif', 'image/webp',
  'application/pdf', 'text/plain', 'text/csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation']);
--> statement-breakpoint

-- B7. Storage policies (storage.objects, this bucket only; other buckets stay
--     fully denied as today). The anon role gets nothing.
--     Read: an attachment row exists for this exact path, the caller can see
--     it (task_attachments RLS = active member), and it is either UPLOADED or
--     the caller's own pending upload (Storage reads the new object back
--     during the upload itself; found by the dry run). Admins and owners can
--     also read any object under their workspace folder, so they can clean up
--     files whose row is gone.
CREATE POLICY task_attachments_read ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'task-attachments'
    AND (
      EXISTS (SELECT 1 FROM public.task_attachments a
              WHERE a.object_path = storage.objects.name
                AND (a.uploaded_at IS NOT NULL OR a.uploaded_by = (SELECT auth.uid())))
      OR private.has_role(private.try_uuid((storage.foldername(name))[1]), 'admin')));
--> statement-breakpoint
--     Upload: only to the exact path of the caller's own PENDING row.
CREATE POLICY task_attachments_upload ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'task-attachments'
    AND EXISTS (SELECT 1 FROM public.task_attachments a
                WHERE a.object_path = storage.objects.name
                  AND a.uploaded_by = (SELECT auth.uid())
                  AND a.uploaded_at IS NULL));
--> statement-breakpoint
--     Delete: the uploader (row still exists), or admins/owners of the
--     workspace in the path. No UPDATE policy: files can't be overwritten.
CREATE POLICY task_attachments_delete ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'task-attachments'
    AND (
      EXISTS (SELECT 1 FROM public.task_attachments a
              WHERE a.object_path = storage.objects.name AND a.uploaded_by = (SELECT auth.uid()))
      OR private.has_role(private.try_uuid((storage.foldername(name))[1]), 'admin')));

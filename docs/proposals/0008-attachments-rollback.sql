-- Rollback for migration 0008 (attachments). Run as the database owner.
-- 1. FIRST empty the bucket through the Storage API or dashboard (Storage ->
--    task-attachments -> select all -> delete). Supabase blocks deleting
--    files with SQL, and deleting the bucket row requires it to be empty.
-- 2. Then, in one transaction:
BEGIN;
DROP POLICY IF EXISTS task_attachments_read ON storage.objects;
DROP POLICY IF EXISTS task_attachments_upload ON storage.objects;
DROP POLICY IF EXISTS task_attachments_delete ON storage.objects;
DELETE FROM storage.buckets WHERE id = 'task-attachments';
DROP TABLE IF EXISTS public.task_attachments;
DROP FUNCTION IF EXISTS private.finish_attachment(uuid);
DROP FUNCTION IF EXISTS private.prepare_attachment();
DROP FUNCTION IF EXISTS private.try_uuid(text);
COMMIT;

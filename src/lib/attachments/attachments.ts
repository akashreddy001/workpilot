import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";

import { db } from "@/db";
import type { RlsTx } from "@/db/rls";
import { projects, taskAttachments, tasks, users } from "@/db/schema";
import { PermissionError, isSubmissionLocked, type Actor } from "@/lib/auth/permissions";
import { UserFacingError } from "@/lib/people/mutations";
import { enforceRateLimit } from "@/lib/security/rate-limit";

import { BUCKET, MAX_PER_TASK, PENDING_TTL_HOURS, canAttach, canDeleteAttachment, checkFile } from "./rules";

// Every Storage call takes the SIGNED-IN USER's Supabase client (their own
// session), so the storage.objects policies from migration 0008 always apply.
// There is no service-role key in this app.

const LOCKED_MESSAGE = "This task is being reviewed, so its files are locked until a reviewer responds.";

export type AttachmentView = {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  uploadedBy: string | null;
  uploaderName: string | null;
  uploadedAt: Date;
};

/** Finished attachments on a task, oldest first. Runs under RLS. */
export async function listAttachments(tx: RlsTx, workspaceId: string, taskId: string): Promise<AttachmentView[]> {
  const rows = await tx
    .select({
      id: taskAttachments.id,
      fileName: taskAttachments.fileName,
      contentType: taskAttachments.contentType,
      sizeBytes: taskAttachments.sizeBytes,
      uploadedBy: taskAttachments.uploadedBy,
      uploaderName: sql<string | null>`coalesce(nullif(btrim(${users.name}), ''), 'Unnamed member')`,
      uploadedAt: taskAttachments.uploadedAt,
    })
    .from(taskAttachments)
    .leftJoin(users, eq(users.id, taskAttachments.uploadedBy))
    .where(
      and(
        eq(taskAttachments.workspaceId, workspaceId),
        eq(taskAttachments.taskId, taskId),
        isNotNull(taskAttachments.uploadedAt),
      ),
    )
    .orderBy(asc(taskAttachments.uploadedAt));
  return rows.map((r) => ({ ...r, uploadedAt: r.uploadedAt! }));
}

async function loadAttachment(tx: RlsTx, workspaceId: string, id: string) {
  const [row] = await tx
    .select({
      id: taskAttachments.id,
      taskId: taskAttachments.taskId,
      objectPath: taskAttachments.objectPath,
      fileName: taskAttachments.fileName,
      uploadedBy: taskAttachments.uploadedBy,
      uploadedAt: taskAttachments.uploadedAt,
      status: tasks.status,
    })
    .from(taskAttachments)
    .innerJoin(tasks, eq(tasks.id, taskAttachments.taskId))
    .where(and(eq(taskAttachments.workspaceId, workspaceId), eq(taskAttachments.id, id)))
    .limit(1);
  return row ?? null;
}

/**
 * Step 1 of an upload: create the pending row (the database sets workspace,
 * uploader and path). After this transaction commits, signUpload() asks
 * Storage for a one-time upload URL for exactly that path; Storage runs on
 * its own connection, so it only sees the row once committed, and only signs
 * if the upload policy passes.
 */
export async function startUpload(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  taskId: string,
  file: { name: string; size: number },
): Promise<{ id: string; path: string; contentType: string }> {
  const checked = checkFile(file);
  if (!checked.ok) throw new UserFacingError(checked.error);

  const [task] = await tx
    .select({ id: tasks.id, assigneeId: tasks.assigneeId, status: tasks.status })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(eq(projects.workspaceId, workspaceId), eq(tasks.id, taskId)))
    .limit(1);
  if (!task) throw new UserFacingError("That task doesn't exist or you can't see it.");
  if (isSubmissionLocked(actor, task)) throw new PermissionError(LOCKED_MESSAGE);
  if (!canAttach(actor, task)) throw new PermissionError("Only the person assigned to this task, or an owner or admin, can add files to it.");
  await enforceRateLimit(tx, "upload", actor.userId);

  let row: { id: string; objectPath: string };
  try {
    [row] = await tx
      .insert(taskAttachments)
      .values({ taskId, fileName: checked.name, contentType: checked.contentType, sizeBytes: file.size, uploadedBy: actor.userId })
      .returning({ id: taskAttachments.id, objectPath: taskAttachments.objectPath });
  } catch (e) {
    if (String((e as { cause?: { message?: string } }).cause?.message ?? e).includes(`at most ${MAX_PER_TASK}`)) {
      throw new UserFacingError(`A task can have at most ${MAX_PER_TASK} attachments.`);
    }
    throw e;
  }

  return { id: row.id, path: row.objectPath, contentType: checked.contentType };
}

/** Signs the upload URL. Call AFTER the transaction that created the pending row has committed. */
export async function signUpload(supabase: SupabaseClient, path: string): Promise<string> {
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) {
    console.error("sign upload failed", error?.message);
    throw new UserFacingError("Couldn't start the upload. Please try again.");
  }
  return data.token;
}

/** Step 3: confirm the file landed (size and type from Storage's own record). */
export async function finishUpload(tx: RlsTx, id: string): Promise<boolean> {
  const rows = await tx.execute<{ ok: boolean }>(sql`select private.finish_attachment(${id}::uuid) as ok`);
  return rows[0]?.ok === true;
}

/** A 60-second download link, always served as a download under the original name. */
export async function downloadUrl(
  tx: RlsTx,
  supabase: SupabaseClient,
  workspaceId: string,
  id: string,
): Promise<string | null> {
  const a = await loadAttachment(tx, workspaceId, id);
  if (!a || !a.uploadedAt) return null;
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(a.objectPath, 60, { download: a.fileName });
  if (error || !data) {
    console.error("sign download failed", error?.message);
    return null;
  }
  return data.signedUrl;
}

/**
 * Delete an attachment: the row (RLS) and the file (Storage policy). The row
 * delete is rolled back if Storage refuses, so we never lose track of a file.
 * Storage runs on its own connection and still sees the row until we commit,
 * which its delete policy needs.
 */
export async function deleteAttachment(
  tx: RlsTx,
  supabase: SupabaseClient,
  actor: Actor,
  workspaceId: string,
  id: string,
): Promise<{ taskId: string }> {
  const a = await loadAttachment(tx, workspaceId, id);
  if (!a) throw new UserFacingError("That attachment doesn't exist.");
  if (isSubmissionLocked(actor, a)) throw new PermissionError(LOCKED_MESSAGE);
  if (!canDeleteAttachment(actor, a, a)) throw new PermissionError("Only the person who added a file, or an admin, can delete it.");
  const deleted = await tx.delete(taskAttachments).where(eq(taskAttachments.id, id)).returning({ id: taskAttachments.id });
  if (deleted.length !== 1) throw new PermissionError();
  // Storage reports a policy refusal as "nothing deleted", not as an error,
  // so check what it actually removed. (A file that never finished uploading
  // may have no object at all; that's fine.)
  const { data, error } = await supabase.storage.from(BUCKET).remove([a.objectPath]);
  if (error || (a.uploadedAt && (data?.length ?? 0) !== 1)) {
    console.error("storage remove failed", error?.message ?? "nothing removed");
    throw new UserFacingError("Couldn't delete the file. Please try again.");
  }
  return { taskId: a.taskId };
}

/** Storage paths of every file (finished or pending) on a task, for deleting the task. */
export async function taskObjectPaths(tx: RlsTx, workspaceId: string, taskId: string): Promise<string[]> {
  const rows = await tx
    .select({ path: taskAttachments.objectPath })
    .from(taskAttachments)
    .where(and(eq(taskAttachments.workspaceId, workspaceId), eq(taskAttachments.taskId, taskId)));
  return rows.map((r) => r.path);
}

/**
 * Remove files nobody can reach any more in one workspace: objects whose row
 * is gone (task, project or attachment deleted) and uploads never finished
 * within PENDING_TTL_HOURS. Discovery reads storage.objects on the server's
 * privileged connection (read only, this workspace's folder only); removal
 * goes through Storage with the caller's own session, so only admins and
 * owners can actually delete (storage delete policy). Best effort: logs and
 * returns the number removed.
 */
export async function sweepWorkspaceFiles(supabase: SupabaseClient, workspaceId: string, conn: typeof db = db): Promise<number> {
  const rows = await conn.execute<{ name: string }>(sql`
    select o.name
    from storage.objects o
    left join public.task_attachments a on a.object_path = o.name
    where o.bucket_id = ${BUCKET}
      and o.name like ${`${workspaceId}/%`}
      and (a.id is null
           or (a.uploaded_at is null and a.created_at < now() - make_interval(hours => ${PENDING_TTL_HOURS})))
    limit 1000`);
  const paths = rows.map((r) => r.name);
  let removed = 0;
  if (paths.length > 0) {
    const { data, error } = await supabase.storage.from(BUCKET).remove(paths);
    removed = data?.length ?? 0;
    if (error || removed < paths.length) {
      // Not an admin, or Storage failed: leave rows alone so nothing is lost track of.
      if (error) console.error("attachment sweep failed", error.message);
      return removed;
    }
  }
  // Stale pending rows (with or without an object) go too.
  await conn.execute(sql`
    delete from public.task_attachments
    where workspace_id = ${workspaceId}::uuid and uploaded_at is null
      and created_at < now() - make_interval(hours => ${PENDING_TTL_HOURS})`);
  return removed;
}

/** Every file in a workspace, for deleting the workspace (owner only; Storage policy decides). */
export async function removeAllWorkspaceFiles(supabase: SupabaseClient, workspaceId: string, conn: typeof db = db): Promise<void> {
  for (;;) {
    const rows = await conn.execute<{ name: string }>(sql`
      select name from storage.objects
      where bucket_id = ${BUCKET} and name like ${`${workspaceId}/%`}
      limit 1000`);
    if (rows.length === 0) return;
    const { data, error } = await supabase.storage.from(BUCKET).remove(rows.map((r) => r.name));
    if (error || (data?.length ?? 0) < rows.length) {
      throw new UserFacingError("Couldn't delete the workspace's files. Please try again.");
    }
    if (rows.length < 1000) return;
  }
}

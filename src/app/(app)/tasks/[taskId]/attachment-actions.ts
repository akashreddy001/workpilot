"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { withRls } from "@/db/rls";
import { deleteAttachment, finishUpload, signUpload, startUpload } from "@/lib/attachments/attachments";
import { PermissionError } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { UserFacingError } from "@/lib/people/mutations";
import { createClient } from "@/lib/supabase/server";

const uuid = z.uuid();
const fileInfo = z.object({ name: z.string().max(1000), size: z.number().int() });

export type StartUploadResult =
  | { ok: true; id: string; path: string; token: string; contentType: string }
  | { ok: false; error: string };

function message(error: unknown, fallback: string) {
  if (error instanceof UserFacingError || error instanceof PermissionError) return error.message;
  console.error(fallback, error);
  return fallback;
}

/** Step 1: pending row (committed), then a one-time upload URL for its path. */
export async function startUploadAction(taskId: string, file: { name: string; size: number }): Promise<StartUploadResult> {
  const parsed = fileInfo.safeParse(file);
  if (!uuid.safeParse(taskId).success || !parsed.success) return { ok: false, error: "Invalid request." };
  const { user, actor, workspace } = await requireActiveWorkspace();
  try {
    const started = await withRls(user, (tx) => startUpload(tx, actor, workspace.id, taskId, parsed.data));
    const token = await signUpload(await createClient(), started.path);
    return { ok: true, id: started.id, path: started.path, token, contentType: started.contentType };
  } catch (error) {
    return { ok: false, error: message(error, "Couldn't start the upload. Please try again.") };
  }
}

/** Step 3: confirm the file landed; it then shows on the task. */
export async function finishUploadAction(id: string): Promise<{ ok: boolean; error?: string }> {
  if (!uuid.safeParse(id).success) return { ok: false, error: "Invalid request." };
  const { user } = await requireActiveWorkspace();
  const ok = await withRls(user, (tx) => finishUpload(tx, id));
  if (!ok) return { ok: false, error: "The upload didn't complete. Please try again." };
  refresh();
  return { ok: true };
}

export async function deleteAttachmentAction(
  _prev: { ok?: boolean; error?: string } | undefined,
  fd: FormData,
): Promise<{ ok?: boolean; error?: string }> {
  const id = String(fd.get("attachmentId") ?? "");
  if (!uuid.safeParse(id).success) return { error: "Invalid request." };
  const { user, actor, workspace } = await requireActiveWorkspace();
  const supabase = await createClient();
  try {
    await withRls(user, (tx) => deleteAttachment(tx, supabase, actor, workspace.id, id));
  } catch (error) {
    return { error: message(error, "Couldn't delete the file. Please try again.") };
  }
  refresh();
  return { ok: true };
}

"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { withRls } from "@/db/rls";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { markAssignmentSeen, markRead } from "@/lib/notifications/queries";

const ids = z.array(z.uuid()).max(100);

/** Mark the given notifications (or all, when no ids) as read. Only ever touches the caller's own rows (RLS). */
export async function markReadAction(notificationIds?: string[]): Promise<{ ok: boolean }> {
  const parsed = notificationIds === undefined ? undefined : ids.safeParse(notificationIds);
  if (parsed && !parsed.success) return { ok: false };
  const { user, workspace } = await requireActiveWorkspace();
  await withRls(user, (tx) => markRead(tx, user.id, workspace.id, parsed?.data));
  refresh();
  return { ok: true };
}

/** The task was opened: clears its "new" mark. Only ever touches the caller's own rows (RLS). */
export async function markTaskSeenAction(taskId: string): Promise<void> {
  if (!z.uuid().safeParse(taskId).success) return;
  const { user, workspace } = await requireActiveWorkspace();
  await withRls(user, (tx) => markAssignmentSeen(tx, user.id, workspace.id, taskId));
  refresh();
}

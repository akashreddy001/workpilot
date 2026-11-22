import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { withRls } from "@/db/rls";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { listNotificationTarget, markRead } from "@/lib/notifications/queries";

// Opening a notification: marks it read, then goes to its task. Works without
// JavaScript. Marking your own notification read is the only side effect, and
// RLS limits it to the caller's own rows.
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) redirect("/notifications");
  const { user, workspace } = await requireActiveWorkspace();
  const taskId = await withRls(user, async (tx) => {
    const target = await listNotificationTarget(tx, user.id, workspace.id, id);
    if (target) await markRead(tx, user.id, workspace.id, [id]);
    return target;
  });
  // A task you can no longer see: back to the list, which explains why.
  redirect(taskId ? `/tasks/${taskId}` : "/notifications?gone=1");
}

"use server";

import { z } from "zod";

import { withRls } from "@/db/rls";
import { listActivity, type ActivityPage } from "@/lib/activity/queries";
import { isManager } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";

const scopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("task"), taskId: z.uuid() }),
  z.object({ kind: z.literal("project"), projectId: z.uuid() }),
  z.object({ kind: z.literal("workspace") }),
]);

/** Older entries for a timeline ("Show earlier activity"). Read-only. */
export async function loadActivityAction(scope: unknown, before: string): Promise<ActivityPage> {
  const parsed = scopeSchema.safeParse(scope);
  if (!parsed.success || typeof before !== "string" || before.length > 100) return { items: [], next: null };
  const { user, actor, workspace } = await requireActiveWorkspace();
  // The workspace-wide feed is for managers and above (a page rule; RLS already
  // limits every entry to members of this workspace).
  if (parsed.data.kind === "workspace" && !isManager(actor)) return { items: [], next: null };
  return withRls(user, (tx) => listActivity(tx, workspace.id, parsed.data, { before }));
}

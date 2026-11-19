import "server-only";

import { and, desc, eq, sql, type SQL } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { activityLog } from "@/db/schema";
import { namesFor } from "@/lib/notifications/queries";

import { decodeCursor, describeActivity, encodeCursor, referencedUserIds, type ActivityAction, type ActivityContext } from "./format";

export const TIMELINE_PAGE = 20;
export const FEED_PAGE = 50;

export type ActivityItem = {
  id: number;
  action: ActivityAction;
  actorId: string | null;
  actorName: string;
  text: string;
  createdAt: string; // ISO
  taskId: string | null;
  projectId: string;
};

export type ActivityPage = { items: ActivityItem[]; next: string | null };

export type ActivityScope =
  | { kind: "task"; taskId: string }
  | { kind: "project"; projectId: string }
  | { kind: "workspace" };

/**
 * One page of history, NEWEST first, with a keyset cursor for the next
 * (older) page. Runs under RLS: activity_select only returns entries from
 * workspaces where the caller is an active member, and every query is also
 * filtered by the caller's workspace. Keyset paging on (created_at, id) uses
 * the indexes from 0009, so page 100 costs the same as page 1.
 */
export async function listActivity(
  tx: RlsTx,
  workspaceId: string,
  scope: ActivityScope,
  opts: { before?: string | null; limit?: number } = {},
): Promise<ActivityPage> {
  const limit = Math.min(Math.max(opts.limit ?? TIMELINE_PAGE, 1), 100);
  const cursor = decodeCursor(opts.before);
  const filters: (SQL | undefined)[] = [eq(activityLog.workspaceId, workspaceId)];
  if (scope.kind === "task") filters.push(eq(activityLog.taskId, scope.taskId));
  if (scope.kind === "project") filters.push(eq(activityLog.projectId, scope.projectId));
  if (cursor) filters.push(sql`(${activityLog.createdAt}, ${activityLog.id}) < (${cursor.at}::timestamptz, ${cursor.id})`);

  const rows = await tx
    .select({
      id: activityLog.id,
      action: activityLog.action,
      actorId: activityLog.actorId,
      label: activityLog.label,
      details: activityLog.details,
      taskId: activityLog.taskId,
      projectId: activityLog.projectId,
      createdAt: activityLog.createdAt,
      createdAtText: sql<string>`${activityLog.createdAt}::text`,
    })
    .from(activityLog)
    .where(and(...filters))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const ids = new Set<string>();
  for (const r of page) {
    if (r.actorId) ids.add(r.actorId);
    for (const id of referencedUserIds(r)) ids.add(id);
  }
  const names = await namesFor(tx, [...ids]);
  const context: ActivityContext = scope.kind;
  const items = page.map((r) => ({
    id: r.id,
    action: r.action,
    actorId: r.actorId,
    // No actor: a server-side or Super Admin change.
    actorName: r.actorId ? (names.get(r.actorId) ?? "A former member") : "WorkPilot",
    text: describeActivity(r, names, context),
    createdAt: r.createdAt.toISOString(),
    taskId: r.taskId,
    projectId: r.projectId,
  }));
  const last = page.at(-1);
  return { items, next: rows.length > limit && last ? encodeCursor(last.createdAtText, last.id) : null };
}

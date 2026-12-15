import "server-only";

import { and, asc, desc, eq, ilike, or, sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { projects, tasks } from "@/db/schema";
import { escapeLike } from "@/lib/people/schemas";

export type SearchResults = { tasks: { id: string; title: string; key: string }[]; projects: { id: string; name: string }[] };

export const SEARCH_MAX = 100;

/**
 * Tasks and projects by name or key. Runs under RLS, so it finds only what
 * the person can open. Without a search term: what was worked on last.
 */
export async function search(tx: RlsTx, workspaceId: string, q: string): Promise<SearchResults> {
  const text = q.trim().slice(0, SEARCH_MAX);
  const term = text ? `%${escapeLike(text)}%` : null;
  const key = sql<string>`${projects.key} || '-' || ${tasks.number}`;
  const [found, inProjects] = await Promise.all([
    tx
      .select({ id: tasks.id, title: tasks.title, key })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(and(eq(projects.workspaceId, workspaceId), term ? or(ilike(tasks.title, term), sql`${key} ilike ${term}`) : undefined))
      .orderBy(sql`${tasks.status} in ('done', 'cancelled')`, desc(tasks.updatedAt), asc(tasks.id))
      .limit(6),
    tx
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), term ? or(ilike(projects.name, term), ilike(projects.key, term)) : undefined))
      .orderBy(sql`case ${projects.status} when 'active' then 0 when 'on_hold' then 1 else 2 end`, asc(sql`lower(${projects.name})`))
      .limit(6),
  ]);
  return { tasks: found, projects: inProjects };
}

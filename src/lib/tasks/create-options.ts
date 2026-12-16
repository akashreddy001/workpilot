import "server-only";

import { and, asc, eq, inArray, sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { projects } from "@/db/schema";
import { hasRole, isAdmin, type Actor } from "@/lib/auth/permissions";
import { listAssignees, type AssigneeOption } from "@/lib/projects/queries";

export type CreateOptions = { me: string; projects: { id: string; name: string }[]; people: AssigneeOption[] };

const mayAddTo = (actor: Actor) => (isAdmin(actor) ? undefined : sql`private.manages_project(${projects.id})`);

/** Whether to offer "New task": owners and admins, and managers whose department has a project (0025). */
export async function canCreateAnyTask(tx: RlsTx, actor: Actor, workspaceId: string): Promise<boolean> {
  if (isAdmin(actor)) return true;
  if (!hasRole(actor, "manager")) return false;
  const [row] = await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.workspaceId, workspaceId), mayAddTo(actor))).limit(1);
  return Boolean(row);
}

/**
 * Open projects this person may add tasks to, and who the work can go to. The
 * people are the same for every project listed: everyone for owners and
 * admins, their own department for managers.
 */
export async function listCreateOptions(tx: RlsTx, actor: Actor, workspaceId: string): Promise<CreateOptions> {
  if (!hasRole(actor, "manager")) return { me: actor.userId, projects: [], people: [] };
  const list = await tx
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), inArray(projects.status, ["active", "on_hold"]), mayAddTo(actor)))
    .orderBy(asc(sql`lower(${projects.name})`));
  return { me: actor.userId, projects: list, people: list[0] ? await listAssignees(tx, workspaceId, list[0].id, isAdmin(actor)) : [] };
}

// WorkPilot permission rules. Pure functions with no framework or database
// imports, so they can be unit tested and shared by pages, Server Actions and
// (later) mirrored in RLS policies.
//
// Roles (workspace_members.role):
//   owner  - full control, including deleting the workspace
//   admin  - manages members, projects, tasks and comments
//   member - "employee": works on tasks and comments within the workspace

export type Role = "owner" | "admin" | "member";

export type Actor = {
  userId: string;
  role: Role;
};

// A rule that only depends on the actor's role.
type Check = (actor: Actor) => boolean;

const RANK: Record<Role, number> = { member: 1, admin: 2, owner: 3 };

export function hasRole(actor: Actor, minimum: Role): boolean {
  return RANK[actor.role] >= RANK[minimum];
}

export const isAdmin = (actor: Actor) => hasRole(actor, "admin");
export const isOwner = (actor: Actor) => actor.role === "owner";

// ---------- Workspace ----------

export const canViewWorkspace: Check = () => true;
export const canUpdateWorkspace = isAdmin;
export const canDeleteWorkspace = isOwner;

// ---------- Members ----------

export const canViewMembers: Check = () => true;
export const canInviteMembers = isAdmin;

/**
 * Change someone's role. Admins manage employees and other admins; only the
 * owner can grant or take away ownership, or change another owner.
 * Nobody changes their own role here (prevents locking yourself out).
 */
export function canChangeMemberRole(
  actor: Actor,
  target: { userId: string; role: Role },
  newRole: Role,
): boolean {
  if (actor.userId === target.userId) return false;
  if (!isAdmin(actor)) return false;
  if (target.role === "owner" || newRole === "owner") return isOwner(actor);
  return true;
}

/**
 * Remove someone from the workspace. Admins can remove employees and admins,
 * only the owner can remove another owner, and anyone can leave unless they
 * are an owner (an owner must hand over ownership first).
 */
export function canRemoveMember(
  actor: Actor,
  target: { userId: string; role: Role },
): boolean {
  if (actor.userId === target.userId) return target.role !== "owner";
  if (!isAdmin(actor)) return false;
  if (target.role === "owner") return isOwner(actor);
  return true;
}

// ---------- Projects ----------

export const canViewProjects: Check = () => true;
export const canCreateProject = isAdmin;
export const canUpdateProject = isAdmin;
export const canDeleteProject = isAdmin;

// ---------- Tasks ----------

export type TaskRef = {
  assigneeId: string | null;
  reporterId: string | null;
};

export const canViewTasks: Check = () => true;
export const canCreateTask: Check = () => true;

/** Employees can update tasks assigned to them or that they reported. */
export function canUpdateTask(actor: Actor, task: TaskRef): boolean {
  if (isAdmin(actor)) return true;
  return task.assigneeId === actor.userId || task.reporterId === actor.userId;
}

/** Reassigning work is an admin decision; employees can only take unassigned tasks. */
export function canAssignTask(
  actor: Actor,
  task: TaskRef,
  newAssigneeId: string | null,
): boolean {
  if (isAdmin(actor)) return true;
  return task.assigneeId === null && newAssigneeId === actor.userId;
}

export const canDeleteTask: (actor: Actor, task?: TaskRef) => boolean = (actor) =>
  isAdmin(actor);

// ---------- Comments ----------

export type CommentRef = { authorId: string | null };

export const canViewComments: Check = () => true;
export const canCreateComment: Check = () => true;

/** Only the author edits their comment. */
export function canUpdateComment(actor: Actor, comment: CommentRef): boolean {
  return comment.authorId === actor.userId;
}

/** Authors delete their own comments; admins can delete any (moderation). */
export function canDeleteComment(actor: Actor, comment: CommentRef): boolean {
  return comment.authorId === actor.userId || isAdmin(actor);
}

// ---------- Errors ----------

export class PermissionError extends Error {
  constructor(message = "You don’t have permission to do that.") {
    super(message);
    this.name = "PermissionError";
  }
}

/** Throw PermissionError unless `allowed` is true. */
export function assertAllowed(
  allowed: boolean,
  message?: string,
): asserts allowed {
  if (!allowed) throw new PermissionError(message);
}

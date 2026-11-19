// WorkPilot permission rules. Pure functions with no framework or database
// imports, so they can be unit tested and shared by pages and Server Actions.
// They must match docs/roles-and-permissions.md and the RLS policies in
// drizzle/0003_authz_rls.sql (checked by `npm run db:test-rls`).
//
// Workspace roles (workspace_members.role), highest first:
//   owner   - full control, including deleting the workspace
//   admin   - manages members, workspace settings, projects, tasks, comments
//   manager - creates and edits projects, edits and assigns any task
//   member  - "employee": works on their tasks and comments
// Super Admin is a platform role (platform_admins), not handled here.

export type Role = "owner" | "admin" | "manager" | "member";

export type Actor = {
  userId: string;
  role: Role;
};

// A rule that only depends on the actor's role.
type Check = (actor: Actor) => boolean;

const RANK: Record<Role, number> = { member: 1, manager: 2, admin: 3, owner: 4 };

export function hasRole(actor: Actor, minimum: Role): boolean {
  return RANK[actor.role] >= RANK[minimum];
}

export const isManager = (actor: Actor) => hasRole(actor, "manager");
export const isAdmin = (actor: Actor) => hasRole(actor, "admin");

/** Reports (/reports): managers, admins and owners. */
export const canViewReports = isManager;
/** Report CSV downloads: admins and owners, like the other CSV exports. */
export const canExportReports = isAdmin;
export const isOwner = (actor: Actor) => actor.role === "owner";

// ---------- Workspace ----------

export const canViewWorkspace: Check = () => true;
export const canUpdateWorkspace = isAdmin;
export const canDeleteWorkspace = isOwner;

// ---------- Members ----------

export const canViewMembers: Check = () => true;
export const canInviteMembers = isAdmin;

/**
 * Change someone's role. Admins manage employees, managers and other admins;
 * managers and employees can't change roles. Only the owner can grant or take
 * away ownership, or change another owner.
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

/**
 * Leave the workspace yourself. Anyone but an owner may (an owner hands over
 * ownership first, so the workspace always keeps an owner). Same rule as
 * canRemoveMember for yourself, named for the Account page.
 */
export const canLeaveWorkspace = (actor: Actor): boolean => canRemoveMember(actor, actor);

/**
 * Step down from owner to admin (migration 0010). Only an owner, and only
 * while another active owner exists. The database function
 * private.step_down_as_owner enforces the same rule again, under a lock.
 */
export const canStepDown = (actor: Actor, otherActiveOwners: number): boolean =>
  actor.role === "owner" && otherActiveOwners > 0;

/**
 * Suspend or reactivate someone. Same target rules as changing a role:
 * admins manage employees, managers and admins; only an owner can suspend an
 * owner; nobody suspends themselves (they'd lock themselves out).
 */
export function canSetMemberStatus(
  actor: Actor,
  target: { userId: string; role: Role },
): boolean {
  if (actor.userId === target.userId) return false;
  if (!isAdmin(actor)) return false;
  if (target.role === "owner") return isOwner(actor);
  return true;
}

/** Department and job title are set by admins (also for themselves). */
export const canEditMemberProfile = isAdmin;

/** Create, rename and delete departments. */
export const canManageDepartments = isAdmin;

/** Roles an actor may grant when changing someone's role (UI choices). */
export function assignableRoles(actor: Actor): Role[] {
  if (isOwner(actor)) return ["owner", "admin", "manager", "member"];
  if (isAdmin(actor)) return ["admin", "manager", "member"];
  return [];
}

// ---------- Projects ----------

export const canViewProjects: Check = () => true;
export const canCreateProject = isManager;
export const canUpdateProject = isManager;
export const canDeleteProject = isAdmin;

// ---------- Tasks ----------

export type TaskRef = {
  assigneeId: string | null;
  reporterId: string | null;
};

export const canViewTasks: Check = () => true;
export const canCreateTask: Check = () => true;

/** Managers+ update any task; employees only tasks assigned to or reported by them. */
export function canUpdateTask(actor: Actor, task: TaskRef): boolean {
  if (isManager(actor)) return true;
  return task.assigneeId === actor.userId || task.reporterId === actor.userId;
}

/** Managers+ assign freely; employees can only take an unassigned task for themselves. */
export function canAssignTask(
  actor: Actor,
  task: TaskRef,
  newAssigneeId: string | null,
): boolean {
  if (isManager(actor)) return true;
  return task.assigneeId === null && newAssigneeId === actor.userId;
}

export const canDeleteTask: (actor: Actor, task?: TaskRef) => boolean = (actor) =>
  isAdmin(actor);

/**
 * Checklist items and a task's labels (migration 0011) follow the task's edit
 * rule: managers+, or the task's assignee or reporter. No exception for
 * unassigned tasks: take the task first. private.can_edit_task enforces the
 * same rule in the database.
 */
export const canEditChecklist = (actor: Actor, task: TaskRef): boolean => canUpdateTask(actor, task);
export const canLabelTask = canEditChecklist;
/** Create, rename, recolour and delete the workspace's labels: managers, admins and owners. */
export const canManageLabels = (actor: Actor): boolean => isManager(actor);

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

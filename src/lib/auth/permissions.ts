// WorkPilot permission rules. Pure functions with no framework or database
// imports, so they can be unit tested and shared by pages and Server Actions.
// They must match docs/roles-and-permissions.md and the RLS policies in
// drizzle/0003_authz_rls.sql (checked by `npm run db:test-rls`).
//
// Workspace roles (workspace_members.role), highest first. Permission model
// v2 (migration 0013): owners and admins control every operational change;
// managers and employees carry out the work assigned to them.
//   owner   - full control, including the Admin role and deleting the workspace
//   admin   - granted by an owner: projects, tasks, assignments, completion,
//             labels, managers and employees, workspace settings
//   manager - works on assigned tasks and submits them for review; oversight
//             (reports, activity); no editing of definitions
//   member  - "employee": works on assigned tasks and submits them for review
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

/**
 * The People directory (phase 3, migration 0018): owners/admins see everyone,
 * managers their department and the owners/admins; employees have no
 * directory (only their own profile). The database returns the same rows.
 */
export const canViewMembers: Check = (actor) => hasRole(actor, "manager");
/** Emails: owners/admins (and everyone for themselves). private.visible_email decides. */
export const canSeeMemberEmails: Check = (actor) => isAdmin(actor);
/** Set a project's department; give or revoke cross-department access (managers only): owners/admins. */
export const canSetProjectDepartment: Check = (actor) => isAdmin(actor);
export const canManageProjectAccess: Check = (actor) => isAdmin(actor);
export const canInviteMembers = isAdmin;

/** Roles an admin may manage (change between, suspend, remove, invite). The
 *  Admin and Owner roles are the owner's alone (migration 0013). */
const ADMIN_MANAGED: readonly Role[] = ["manager", "member"];
const adminManages = (role: Role) => ADMIN_MANAGED.includes(role);

/**
 * Change someone's role. Owners change any role (including granting or
 * removing Admin and Owner); admins only move people between Manager and
 * Employee. Nobody changes their own role (prevents locking yourself out).
 */
export function canChangeMemberRole(
  actor: Actor,
  target: { userId: string; role: Role },
  newRole: Role,
): boolean {
  if (actor.userId === target.userId) return false;
  if (isOwner(actor)) return true;
  if (!isAdmin(actor)) return false;
  return adminManages(target.role) && adminManages(newRole);
}

/**
 * Remove someone from the workspace. Owners remove anyone else; admins only
 * managers and employees. Anyone can leave unless they're an owner (an owner
 * hands over ownership first).
 */
export function canRemoveMember(
  actor: Actor,
  target: { userId: string; role: Role },
): boolean {
  if (actor.userId === target.userId) return target.role !== "owner";
  if (isOwner(actor)) return true;
  return isAdmin(actor) && adminManages(target.role);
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
 * Suspend or reactivate someone. Owners: anyone else; admins: managers and
 * employees only. Nobody suspends themselves (they'd lock themselves out).
 */
export function canSetMemberStatus(
  actor: Actor,
  target: { userId: string; role: Role },
): boolean {
  if (actor.userId === target.userId) return false;
  if (isOwner(actor)) return true;
  return isAdmin(actor) && adminManages(target.role);
}

/**
 * Department and job title. Owners set anyone else's; admins set managers'
 * and employees'. Nobody edits their own membership row (the database's
 * members_update rule), so an owner's or admin's own is set by an owner.
 */
export function canEditMemberProfile(actor: Actor, target: { userId: string; role: Role }): boolean {
  if (actor.userId === target.userId) return false;
  if (isOwner(actor)) return true;
  return isAdmin(actor) && adminManages(target.role);
}

/** Create, rename and delete departments. */
export const canManageDepartments = isAdmin;

/** Roles an actor may grant when changing someone's role (UI choices). */
export function assignableRoles(actor: Actor): Role[] {
  if (isOwner(actor)) return ["owner", "admin", "manager", "member"];
  if (isAdmin(actor)) return ["manager", "member"];
  return [];
}

/** Roles an actor may invite people as (nobody is invited as an owner). */
export function invitableRoles(actor: Actor): Exclude<Role, "owner">[] {
  if (isOwner(actor)) return ["admin", "manager", "member"];
  if (isAdmin(actor)) return ["manager", "member"];
  return [];
}

// ---------- Projects ----------

export const canViewProjects: Check = () => true;
/** Projects are created and edited by owners and admins (migration 0013). */
export const canCreateProject = isAdmin;
export const canUpdateProject = isAdmin;
export const canDeleteProject = isAdmin;

// ---------- Tasks ----------

export type TaskRef = {
  assigneeId: string | null;
  reporterId: string | null;
};

export const canViewTasks: Check = () => true;
/**
 * Create tasks in a project: owners and admins, and (0025) the managers of
 * the project's own department. `managesDepartment` is the database's answer
 * (private.manages_project): access granted to another department's project
 * doesn't count.
 */
export const canCreateTask = (actor: Actor, project?: { managesDepartment?: boolean }): boolean =>
  isAdmin(actor) || (actor.role === "manager" && project?.managesDepartment === true);

/**
 * Edit a task's definition: title, description, priority, due date, project.
 * Owners and admins only; for everyone else the database refuses every
 * change except the work steps (private.enforce_task_work_rules).
 */
export function canUpdateTask(actor: Actor, task?: TaskRef): boolean {
  void task;
  return isAdmin(actor);
}

/** Work on a task (status steps, ticking its checklist, evidence): owners, admins and its assignee. */
export function canWorkOnTask(actor: Actor, task: TaskRef): boolean {
  return isAdmin(actor) || (task.assigneeId !== null && task.assigneeId === actor.userId);
}

export type TaskStatusValue = "todo" | "in_progress" | "in_review" | "done" | "cancelled";

/**
 * The work steps an assignee may take: start, submit for review, and back to
 * To do. Submitted work is locked until a reviewer responds (migration 0024).
 */
export const WORK_STEPS: Readonly<Record<TaskStatusValue, readonly TaskStatusValue[]>> = {
  todo: ["in_progress"],
  in_progress: ["in_review", "todo"],
  in_review: [],
  done: [],
  cancelled: [],
};

/**
 * Change a task's status directly (the status control, the board, bulk edit).
 * Review workflow (migration 0015): nobody sets Done directly, nobody moves a
 * task out of Done directly, and submitted work is sent back only with
 * feedback; those happen through a review (canReviewTask, canReopenTask).
 * Owners and admins: every other change (start, submit, cancel, restore),
 * plus withdrawing their own submission. The assignee: the work steps.
 * Everyone else: nothing. The database trigger enforces the same rule.
 */
export function canChangeTaskStatus(actor: Actor, task: TaskRef, from: TaskStatusValue, to: TaskStatusValue): boolean {
  if (from === to) return true;
  if (to === "done" || from === "done") return false;
  const assignee = task.assigneeId !== null && task.assigneeId === actor.userId;
  if (isAdmin(actor)) {
    if (from === "in_review" && (to === "in_progress" || to === "todo")) return assignee;
    return true;
  }
  return assignee && WORK_STEPS[from].includes(to);
}

/**
 * Approve or send back submitted work: owners and admins, and (0024) managers
 * on work of their own department, unless it's assigned to an owner or admin
 * (0026). Never on a task assigned to themselves,
 * only while it's In review and assigned (private.prepare_task_review).
 * `departmentReviewer` is the database's answer for this person and task
 * (private.reviews_task_department): access granted to another department's
 * project doesn't count. Bulk approval is deliberately not offered.
 */
export function canReviewTask(actor: Actor, task: TaskRef & { status: TaskStatusValue; departmentReviewer?: boolean }): boolean {
  const reviewer = isAdmin(actor) || (actor.role === "manager" && task.departmentReviewer === true);
  return reviewer && task.status === "in_review" && task.assigneeId !== null && task.assigneeId !== actor.userId;
}

/**
 * Submitted work is locked for everyone but owners and admins until a
 * reviewer sends it back: its checklist and files can't be changed (0024).
 */
export function isSubmissionLocked(actor: Actor, task: { status: TaskStatusValue }): boolean {
  return task.status === "in_review" && !isAdmin(actor);
}

/** Reopen a completed task (back to In progress): owners and admins. */
export function canReopenTask(actor: Actor, task: { status: TaskStatusValue }): boolean {
  return isAdmin(actor) && task.status === "done";
}

/** Shortest and longest feedback when sending work back (task_reviews constraints). */
export const REVIEW_FEEDBACK_MIN = 3;
export const REVIEW_NOTE_MAX = 2000;

/** The statuses this person may move a task to from `from` (for the UI). */
export function allowedStatuses(actor: Actor, task: TaskRef, from: TaskStatusValue): TaskStatusValue[] {
  return (["todo", "in_progress", "in_review", "done", "cancelled"] as const).filter(
    (to) => to !== from && canChangeTaskStatus(actor, task, from, to),
  );
}

/**
 * Assign, reassign or unassign: owners and admins, and (0025) the managers of
 * the task's department while it's To do or In progress. Managers choose only
 * people of that department; private.manager_can_assign decides who that is.
 */
export function canAssignTask(actor: Actor, task?: TaskRef & { status?: TaskStatusValue; managesDepartment?: boolean }): boolean {
  if (isAdmin(actor)) return true;
  return actor.role === "manager" && task?.managesDepartment === true && (task.status === "todo" || task.status === "in_progress");
}

export const canDeleteTask: (actor: Actor, task?: TaskRef) => boolean = (actor) =>
  isAdmin(actor);

/**
 * A task's checklist structure (add, rename, reorder, delete items) and its
 * labels: owners and admins (private.can_edit_task in the database).
 */
export const canEditChecklist = (actor: Actor, task?: TaskRef): boolean => canUpdateTask(actor, task);
export const canLabelTask = canEditChecklist;
/** Tick or untick checklist items: owners, admins and the task's assignee (not while it's submitted). */
export const canTickChecklist = (actor: Actor, task: TaskRef & { status: TaskStatusValue }): boolean =>
  canWorkOnTask(actor, task) && !isSubmissionLocked(actor, task);
/** Create, rename, recolour and delete the workspace's labels: owners and admins. */
export const canManageLabels = (actor: Actor): boolean => isAdmin(actor);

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

import { describe, expect, it } from "vitest";

import {
  PermissionError,
  assertAllowed,
  WORK_STEPS,
  allowedStatuses,
  assignableRoles,
  canAssignTask,
  canChangeTaskStatus,
  canChangeMemberRole,
  canReopenTask,
  canReviewTask,
  canCreateComment,
  canCreateProject,
  canCreateTask,
  canDeleteComment,
  canDeleteProject,
  canDeleteTask,
  canDeleteWorkspace,
  canEditChecklist,
  canExportReports,
  canEditMemberProfile,
  canInviteMembers,
  canLeaveWorkspace,
  canManageLabels,
  canManageDepartments,
  canRemoveMember,
  canSetMemberStatus,
  canStepDown,
  canTickChecklist,
  isSubmissionLocked,
  canUpdateComment,
  canUpdateProject,
  canUpdateTask,
  canUpdateWorkspace,
  canViewMembers,
  canSeeMemberEmails,
  canManageProjectAccess,
  canSetProjectDepartment,
  canViewProjects,
  canViewReports,
  canViewTasks,
  canWorkOnTask,
  hasRole,
  invitableRoles,
  type Actor,
} from "./permissions";

const owner: Actor = { userId: "owner-1", role: "owner" };
const admin: Actor = { userId: "admin-1", role: "admin" };
const employee: Actor = { userId: "emp-1", role: "member" };
const otherEmployee = { userId: "emp-2", role: "member" as const };

describe("role ranking", () => {
  it("orders owner > admin > member", () => {
    expect(hasRole(owner, "admin")).toBe(true);
    expect(hasRole(admin, "admin")).toBe(true);
    expect(hasRole(employee, "admin")).toBe(false);
    expect(hasRole(admin, "owner")).toBe(false);
    expect(hasRole(employee, "member")).toBe(true);
  });
});

describe("workspace", () => {
  it.each([
    [owner, true, true],
    [admin, true, false],
    [employee, false, false],
  ])("%o update=%s delete=%s", (actor, update, del) => {
    expect(canUpdateWorkspace(actor)).toBe(update);
    expect(canDeleteWorkspace(actor)).toBe(del);
  });
});

describe("members", () => {
  it("the directory is for owners, admins and managers; employees have none (phase 3)", () => {
    for (const a of [owner, admin, { userId: "m", role: "manager" as const }]) expect(canViewMembers(a)).toBe(true);
    expect(canViewMembers(employee)).toBe(false);
    expect(canSeeMemberEmails(admin)).toBe(true);
    expect(canSeeMemberEmails({ userId: "m", role: "manager" })).toBe(false);
    expect(canSeeMemberEmails(employee)).toBe(false);
    expect(canManageProjectAccess(admin)).toBe(true);
    expect(canManageProjectAccess({ userId: "m", role: "manager" })).toBe(false);
    expect(canSetProjectDepartment(owner)).toBe(true);
    expect(canSetProjectDepartment(employee)).toBe(false);
  });

  it("only admins and owners invite", () => {
    expect(canInviteMembers(owner)).toBe(true);
    expect(canInviteMembers(admin)).toBe(true);
    expect(canInviteMembers(employee)).toBe(false);
  });

  it("admins move people between Manager and Employee only (0013)", () => {
    expect(canChangeMemberRole(admin, otherEmployee, "manager")).toBe(true);
    expect(canChangeMemberRole(admin, { userId: "mgr-2", role: "manager" }, "member")).toBe(true);
    // The Admin role is the owner's to grant or remove.
    expect(canChangeMemberRole(admin, otherEmployee, "admin")).toBe(false);
    expect(canChangeMemberRole(admin, { userId: "admin-2", role: "admin" }, "member")).toBe(false);
    expect(canChangeMemberRole(admin, otherEmployee, "owner")).toBe(false);
    expect(canChangeMemberRole(admin, owner, "member")).toBe(false);
  });

  it("owners grant and remove the Admin role", () => {
    expect(canChangeMemberRole(owner, otherEmployee, "admin")).toBe(true);
    expect(canChangeMemberRole(owner, admin, "member")).toBe(true);
  });

  it("admins invite managers and employees; owners also admins", () => {
    expect(invitableRoles(owner)).toEqual(["admin", "manager", "member"]);
    expect(invitableRoles(admin)).toEqual(["manager", "member"]);
    expect(invitableRoles(employee)).toEqual([]);
  });

  it("owner can grant and change ownership", () => {
    expect(canChangeMemberRole(owner, admin, "owner")).toBe(true);
    expect(canChangeMemberRole(owner, { userId: "owner-2", role: "owner" }, "admin")).toBe(true);
  });

  it("employees can't change roles; nobody changes their own", () => {
    expect(canChangeMemberRole(employee, otherEmployee, "admin")).toBe(false);
    expect(canChangeMemberRole(owner, owner, "member")).toBe(false);
    expect(canChangeMemberRole(admin, admin, "owner")).toBe(false);
  });

  it("removal rules", () => {
    expect(canRemoveMember(admin, otherEmployee)).toBe(true);
    expect(canRemoveMember(admin, { userId: "mgr-2", role: "manager" })).toBe(true);
    expect(canRemoveMember(admin, { userId: "admin-2", role: "admin" })).toBe(false);
    expect(canRemoveMember(owner, { userId: "admin-2", role: "admin" })).toBe(true);
    expect(canRemoveMember(admin, owner)).toBe(false);
    expect(canRemoveMember(owner, { userId: "owner-2", role: "owner" })).toBe(true);
    expect(canRemoveMember(employee, otherEmployee)).toBe(false);
  });

  it("anyone but an owner can leave", () => {
    expect(canRemoveMember(employee, employee)).toBe(true);
    expect(canRemoveMember(admin, admin)).toBe(true);
    expect(canRemoveMember(owner, owner)).toBe(false);
  });
});

describe("leaving the workspace", () => {
  it("anyone but an owner can leave", () => {
    expect(canLeaveWorkspace(employee)).toBe(true);
    expect(canLeaveWorkspace(admin)).toBe(true);
    expect(canLeaveWorkspace({ userId: "mgr-1", role: "manager" })).toBe(true);
  });
  it("an owner can't leave (hands over ownership first)", () => {
    expect(canLeaveWorkspace(owner)).toBe(false);
  });
  it("owners can't change their own role through the role form", () => {
    expect(canChangeMemberRole(owner, owner, "admin")).toBe(false);
  });
  it("owners step down only while another active owner exists (0010)", () => {
    expect(canStepDown(owner, 1)).toBe(true);
    expect(canStepDown(owner, 0)).toBe(false);
    expect(canStepDown(admin, 1)).toBe(false);
    expect(canStepDown(employee, 3)).toBe(false);
  });
});

describe("checklists and labels (0011)", () => {
  const manager: Actor = { userId: "m", role: "manager" };
  it("only owners and admins shape a checklist (0013)", () => {
    expect(canEditChecklist(employee, { assigneeId: employee.userId, reporterId: null })).toBe(false);
    expect(canEditChecklist(manager, { assigneeId: "someone", reporterId: "else" })).toBe(false);
    expect(canEditChecklist(admin, { assigneeId: "someone", reporterId: "else" })).toBe(true);
    expect(canEditChecklist(owner, { assigneeId: null, reporterId: null })).toBe(true);
  });
  it("the assignee (and owners and admins) tick checklist items", () => {
    expect(canTickChecklist(employee, { assigneeId: employee.userId, reporterId: null, status: "in_progress" })).toBe(true);
    expect(canTickChecklist(employee, { assigneeId: null, reporterId: employee.userId, status: "in_progress" })).toBe(false);
    expect(canTickChecklist(employee, { assigneeId: "someone", reporterId: null, status: "in_progress" })).toBe(false);
    expect(canTickChecklist(manager, { assigneeId: "someone", reporterId: null, status: "in_progress" })).toBe(false);
    expect(canTickChecklist(admin, { assigneeId: "someone", reporterId: null, status: "in_progress" })).toBe(true);
  });
  it("labels are managed by owners and admins (0013)", () => {
    expect(canManageLabels(employee)).toBe(false);
    expect(canManageLabels(manager)).toBe(false);
    expect(canManageLabels(admin)).toBe(true);
    expect(canManageLabels(owner)).toBe(true);
  });
});

describe("reports", () => {
  it("managers and up see reports; only admins and owners download the CSV", () => {
    const manager: Actor = { userId: "m", role: "manager" };
    expect(canViewReports(employee)).toBe(false);
    expect(canViewReports(manager)).toBe(true);
    expect(canViewReports(admin)).toBe(true);
    expect(canExportReports(manager)).toBe(false);
    expect(canExportReports(admin)).toBe(true);
    expect(canExportReports(owner)).toBe(true);
  });
});

describe("projects", () => {
  it("everyone views; only admins create, update, delete", () => {
    for (const a of [owner, admin, employee]) expect(canViewProjects(a)).toBe(true);
    for (const fn of [canCreateProject, canUpdateProject, canDeleteProject]) {
      expect(fn(owner)).toBe(true);
      expect(fn(admin)).toBe(true);
      expect(fn(employee)).toBe(false);
    }
  });
});

describe("tasks", () => {
  const mine = { assigneeId: employee.userId, reporterId: "admin-1" };
  const reportedByMe = { assigneeId: "emp-2", reporterId: employee.userId };
  const someoneElses = { assigneeId: "emp-2", reporterId: "admin-1" };
  const unassigned = { assigneeId: null, reporterId: "admin-1" };

  it("everyone views; only owners and admins create (0013)", () => {
    for (const a of [owner, admin, employee]) expect(canViewTasks(a)).toBe(true);
    expect(canCreateTask(owner)).toBe(true);
    expect(canCreateTask(admin)).toBe(true);
    expect(canCreateTask(employee)).toBe(false);
  });

  it("employees can't edit a task's definition, even their own (0013)", () => {
    expect(canUpdateTask(employee, mine)).toBe(false);
    expect(canUpdateTask(employee, reportedByMe)).toBe(false);
    expect(canUpdateTask(employee, someoneElses)).toBe(false);
  });

  it("the assignee works on their task; nobody else below admin does", () => {
    expect(canWorkOnTask(employee, mine)).toBe(true);
    expect(canWorkOnTask(employee, reportedByMe)).toBe(false);
    expect(canWorkOnTask(employee, unassigned)).toBe(false);
    expect(canWorkOnTask(admin, someoneElses)).toBe(true);
  });

  it("the assignee follows the work steps and never completes their own task", () => {
    expect(canChangeTaskStatus(employee, mine, "todo", "in_progress")).toBe(true);
    expect(canChangeTaskStatus(employee, mine, "in_progress", "in_review")).toBe(true);
    expect(canChangeTaskStatus(employee, mine, "in_review", "in_progress")).toBe(false); // locked until a reviewer responds (0024)
    expect(canChangeTaskStatus(employee, mine, "in_progress", "todo")).toBe(true);
    expect(canChangeTaskStatus(employee, mine, "in_review", "done")).toBe(false);
    expect(canChangeTaskStatus(employee, mine, "todo", "in_review")).toBe(false);
    expect(canChangeTaskStatus(employee, mine, "todo", "cancelled")).toBe(false);
    expect(canChangeTaskStatus(employee, mine, "done", "todo")).toBe(false);
    expect(canChangeTaskStatus(employee, someoneElses, "todo", "in_progress")).toBe(false);
    expect(canChangeTaskStatus(employee, reportedByMe, "todo", "in_progress")).toBe(false);
    expect(allowedStatuses(employee, mine, "in_progress")).toEqual(["todo", "in_review"]);
    expect(allowedStatuses(employee, mine, "in_review")).toEqual([]);
    expect(WORK_STEPS.done).toEqual([]);
  });

  it("nobody sets Done or leaves Done directly: that's a review (0015)", () => {
    expect(canChangeTaskStatus(admin, mine, "in_review", "done")).toBe(false);
    expect(canChangeTaskStatus(owner, mine, "in_review", "done")).toBe(false);
    expect(canChangeTaskStatus(admin, unassigned, "todo", "done")).toBe(false);
    expect(canChangeTaskStatus(employee, mine, "in_review", "done")).toBe(false);
    expect(canChangeTaskStatus(admin, someoneElses, "done", "todo")).toBe(false);
    expect(canChangeTaskStatus(admin, someoneElses, "done", "cancelled")).toBe(false);
    expect(allowedStatuses(admin, someoneElses, "done")).toEqual([]);
  });

  it("owners and admins send submitted work back only with feedback, but can cancel it", () => {
    expect(canChangeTaskStatus(admin, mine, "in_review", "in_progress")).toBe(false);
    expect(canChangeTaskStatus(admin, mine, "in_review", "todo")).toBe(false);
    expect(allowedStatuses(admin, mine, "in_review")).toEqual(["cancelled"]);
    // Their own submission they may withdraw, like any assignee.
    expect(allowedStatuses(admin, { assigneeId: admin.userId, reporterId: null }, "in_review")).toEqual(["todo", "in_progress", "cancelled"]);
    // Everything else stays: start, submit someone's work (D1), cancel, restore.
    expect(canChangeTaskStatus(admin, mine, "in_progress", "in_review")).toBe(true);
    expect(canChangeTaskStatus(admin, someoneElses, "todo", "cancelled")).toBe(true);
    expect(canChangeTaskStatus(admin, someoneElses, "cancelled", "todo")).toBe(true);
  });

  it("reviews: managers for their own department's work only, never their own task (0024)", () => {
    const manager: Actor = { userId: "mgr-1", role: "manager" };
    const submitted = (assigneeId: string | null, departmentReviewer: boolean) => ({ assigneeId, reporterId: null, status: "in_review" as const, departmentReviewer });
    expect(canReviewTask(manager, submitted(employee.userId, true))).toBe(true);
    expect(canReviewTask(manager, submitted(employee.userId, false))).toBe(false);
    expect(canReviewTask(manager, submitted(manager.userId, true))).toBe(false);
    expect(canReviewTask(manager, submitted(null, true))).toBe(false);
    expect(canReviewTask(manager, { ...submitted(employee.userId, true), status: "in_progress" })).toBe(false);
    // The flag means nothing for an employee, and owners and admins don't need it.
    expect(canReviewTask(employee, submitted("someone", true))).toBe(false);
    expect(canReviewTask(admin, submitted(employee.userId, false))).toBe(true);
    // Reviewing gives a manager no other control over the task.
    expect(allowedStatuses(manager, someoneElses, "in_review")).toEqual([]);
  });

  it("submitted work is locked, except for owners and admins (0024)", () => {
    const manager: Actor = { userId: "mgr-1", role: "manager" };
    for (const [who, locked] of [[employee, true], [manager, true], [admin, false], [owner, false]] as const) {
      expect(isSubmissionLocked(who, { status: "in_review" })).toBe(locked);
      expect(isSubmissionLocked(who, { status: "in_progress" })).toBe(false);
      expect(canTickChecklist(who, { assigneeId: who.userId, reporterId: null, status: "in_review" })).toBe(!locked);
      expect(canTickChecklist(who, { assigneeId: who.userId, reporterId: null, status: "todo" })).toBe(true);
    }
  });

  it("reviews: owners and admins, never their own task, only In review and assigned", () => {
    const manager: Actor = { userId: "mgr-1", role: "manager" };
    const submitted = (assigneeId: string | null) => ({ assigneeId, reporterId: null, status: "in_review" as const });
    expect(canReviewTask(admin, submitted(employee.userId))).toBe(true);
    expect(canReviewTask(owner, submitted(admin.userId))).toBe(true);
    expect(canReviewTask(admin, submitted(admin.userId))).toBe(false);
    expect(canReviewTask(owner, submitted(owner.userId))).toBe(false);
    expect(canReviewTask(manager, submitted(employee.userId))).toBe(false);
    expect(canReviewTask(employee, submitted(employee.userId))).toBe(false);
    expect(canReviewTask(admin, submitted(null))).toBe(false);
    expect(canReviewTask(admin, { ...submitted(employee.userId), status: "in_progress" })).toBe(false);
    expect(canReopenTask(admin, { status: "done" })).toBe(true);
    expect(canReopenTask(owner, { status: "done" })).toBe(true);
    expect(canReopenTask(admin, { status: "in_review" })).toBe(false);
    expect(canReopenTask(manager, { status: "done" })).toBe(false);
    expect(canReopenTask(employee, { status: "done" })).toBe(false);
  });

  it("admins and owners update any task", () => {
    expect(canUpdateTask(admin, someoneElses)).toBe(true);
    expect(canUpdateTask(owner, someoneElses)).toBe(true);
  });

  it("only owners and admins assign; employees can't take tasks themselves (0013)", () => {
    expect(canAssignTask(employee, unassigned)).toBe(false);
    expect(canAssignTask(employee, mine)).toBe(false);
    expect(canAssignTask(admin, mine)).toBe(true);
    expect(canAssignTask(owner, unassigned)).toBe(true);
  });

  it("only admins and owners delete tasks", () => {
    expect(canDeleteTask(owner, mine)).toBe(true);
    expect(canDeleteTask(admin, mine)).toBe(true);
    expect(canDeleteTask(employee, mine)).toBe(false);
  });
});

describe("comments", () => {
  const myComment = { authorId: employee.userId };
  const theirComment = { authorId: "emp-2" };
  const orphaned = { authorId: null };

  it("everyone comments", () => {
    for (const a of [owner, admin, employee]) expect(canCreateComment(a)).toBe(true);
  });

  it("only the author edits", () => {
    expect(canUpdateComment(employee, myComment)).toBe(true);
    expect(canUpdateComment(employee, theirComment)).toBe(false);
    expect(canUpdateComment(admin, theirComment)).toBe(false);
    expect(canUpdateComment(owner, orphaned)).toBe(false);
  });

  it("authors delete their own; admins delete any", () => {
    expect(canDeleteComment(employee, myComment)).toBe(true);
    expect(canDeleteComment(employee, theirComment)).toBe(false);
    expect(canDeleteComment(admin, theirComment)).toBe(true);
    expect(canDeleteComment(owner, orphaned)).toBe(true);
  });
});

describe("manager", () => {
  const manager: Actor = { userId: "mgr-1", role: "manager" };
  const someoneElses = { assigneeId: "emp-2", reporterId: "admin-1" };

  it("ranks between admin and employee", () => {
    expect(hasRole(manager, "manager")).toBe(true);
    expect(hasRole(manager, "member")).toBe(true);
    expect(hasRole(manager, "admin")).toBe(false);
    expect(hasRole(employee, "manager")).toBe(false);
  });

  it("can't create, edit or delete projects (0013)", () => {
    expect(canCreateProject(manager)).toBe(false);
    expect(canUpdateProject(manager)).toBe(false);
    expect(canDeleteProject(manager)).toBe(false);
  });

  it("can't edit, assign, create or delete tasks; works only on their own (0013)", () => {
    expect(canUpdateTask(manager, someoneElses)).toBe(false);
    expect(canAssignTask(manager, someoneElses)).toBe(false);
    expect(canCreateTask(manager)).toBe(false);
    expect(canDeleteTask(manager, someoneElses)).toBe(false);
    expect(canChangeTaskStatus(manager, someoneElses, "todo", "in_progress")).toBe(false);
    expect(canChangeTaskStatus(manager, { assigneeId: manager.userId, reporterId: null }, "in_progress", "in_review")).toBe(true);
    expect(canChangeTaskStatus(manager, { assigneeId: manager.userId, reporterId: null }, "in_review", "done")).toBe(false);
  });

  it("can't touch workspace settings, members or roles", () => {
    expect(canUpdateWorkspace(manager)).toBe(false);
    expect(canDeleteWorkspace(manager)).toBe(false);
    expect(canInviteMembers(manager)).toBe(false);
    expect(canChangeMemberRole(manager, otherEmployee, "manager")).toBe(false);
    expect(canChangeMemberRole(manager, manager, "admin")).toBe(false);
    expect(canRemoveMember(manager, otherEmployee)).toBe(false);
  });

  it("moderates only their own comments", () => {
    expect(canDeleteComment(manager, { authorId: "emp-2" })).toBe(false);
    expect(canDeleteComment(manager, { authorId: "mgr-1" })).toBe(true);
  });

  it("admins can promote to manager and demote managers", () => {
    expect(canChangeMemberRole(admin, otherEmployee, "manager")).toBe(true);
    expect(canChangeMemberRole(admin, { userId: "mgr-1", role: "manager" }, "member")).toBe(true);
  });
});

describe("member management", () => {
  const manager: Actor = { userId: "mgr-1", role: "manager" };
  const otherOwner = { userId: "owner-2", role: "owner" as const };

  it("canSetMemberStatus follows the role-change target rules", () => {
    expect(canSetMemberStatus(admin, otherEmployee)).toBe(true);
    expect(canSetMemberStatus(admin, { userId: "admin-2", role: "admin" })).toBe(false);
    expect(canSetMemberStatus(owner, { userId: "admin-2", role: "admin" })).toBe(true);
    expect(canSetMemberStatus(admin, otherOwner)).toBe(false);
    expect(canSetMemberStatus(owner, otherOwner)).toBe(true);
    expect(canSetMemberStatus(manager, otherEmployee)).toBe(false);
    expect(canSetMemberStatus(employee, otherEmployee)).toBe(false);
  });

  it("nobody suspends themselves", () => {
    expect(canSetMemberStatus(owner, owner)).toBe(false);
    expect(canSetMemberStatus(admin, admin)).toBe(false);
  });

  it("profile fields: owners for anyone else, admins for managers and employees", () => {
    expect(canEditMemberProfile(owner, otherEmployee)).toBe(true);
    expect(canEditMemberProfile(owner, { userId: "admin-2", role: "admin" })).toBe(true);
    expect(canEditMemberProfile(admin, otherEmployee)).toBe(true);
    expect(canEditMemberProfile(admin, { userId: "admin-2", role: "admin" })).toBe(false);
    expect(canEditMemberProfile(admin, admin)).toBe(false);
    expect(canEditMemberProfile(manager, otherEmployee)).toBe(false);
    expect(canEditMemberProfile(employee, otherEmployee)).toBe(false);
    expect(canManageDepartments(admin)).toBe(true);
    expect(canManageDepartments(manager)).toBe(false);
  });

  it("assignableRoles: owners grant any role, admins only manager and employee", () => {
    expect(assignableRoles(owner)).toEqual(["owner", "admin", "manager", "member"]);
    expect(assignableRoles(admin)).toEqual(["manager", "member"]);
    expect(assignableRoles(manager)).toEqual([]);
    expect(assignableRoles(employee)).toEqual([]);
  });

  it("every assignable role passes canChangeMemberRole for a non-owner target", () => {
    for (const actor of [owner, admin]) {
      for (const role of assignableRoles(actor)) {
        expect(canChangeMemberRole(actor, otherEmployee, role)).toBe(true);
      }
    }
  });
});

describe("assertAllowed", () => {
  it("throws PermissionError when not allowed", () => {
    expect(() => assertAllowed(false)).toThrow(PermissionError);
    expect(() => assertAllowed(false, "nope")).toThrow("nope");
    expect(() => assertAllowed(true)).not.toThrow();
  });
});

describe("managers create and assign in their own department (0025)", () => {
  const manager: Actor = { userId: "m", role: "manager" };
  const employee: Actor = { userId: "e", role: "member" };
  const task = { assigneeId: "e", reporterId: "o" };

  it("only where the database says they run the department", () => {
    expect(canCreateTask(manager)).toBe(false);
    expect(canCreateTask(manager, { managesDepartment: false })).toBe(false);
    expect(canCreateTask(manager, { managesDepartment: true })).toBe(true);
    expect(canCreateTask(employee, { managesDepartment: true })).toBe(false);
  });

  it("assign only work that is To do or In progress, and change nothing else", () => {
    for (const status of ["todo", "in_progress", "in_review", "done", "cancelled"] as const) {
      const ref = { ...task, status, managesDepartment: true };
      expect(canAssignTask(manager, ref), status).toBe(status === "todo" || status === "in_progress");
      expect(canAssignTask(manager, { ...ref, managesDepartment: false }), status).toBe(false);
      expect(canAssignTask(employee, ref), status).toBe(false);
      expect(canUpdateTask(manager, ref), status).toBe(false);
    }
  });
});

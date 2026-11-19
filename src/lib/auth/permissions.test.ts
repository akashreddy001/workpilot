import { describe, expect, it } from "vitest";

import {
  PermissionError,
  assertAllowed,
  assignableRoles,
  canAssignTask,
  canChangeMemberRole,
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
  canUpdateComment,
  canUpdateProject,
  canUpdateTask,
  canUpdateWorkspace,
  canViewMembers,
  canViewProjects,
  canViewReports,
  canViewTasks,
  hasRole,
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
  it("everyone can view the member list", () => {
    for (const a of [owner, admin, employee]) expect(canViewMembers(a)).toBe(true);
  });

  it("only admins and owners invite", () => {
    expect(canInviteMembers(owner)).toBe(true);
    expect(canInviteMembers(admin)).toBe(true);
    expect(canInviteMembers(employee)).toBe(false);
  });

  it("admins change employee and admin roles but not ownership", () => {
    expect(canChangeMemberRole(admin, otherEmployee, "admin")).toBe(true);
    expect(canChangeMemberRole(admin, { userId: "admin-2", role: "admin" }, "member")).toBe(true);
    expect(canChangeMemberRole(admin, otherEmployee, "owner")).toBe(false);
    expect(canChangeMemberRole(admin, owner, "member")).toBe(false);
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
    expect(canRemoveMember(admin, { userId: "admin-2", role: "admin" })).toBe(true);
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
  it("checklists follow the task's edit rule, with no unassigned-task exception", () => {
    expect(canEditChecklist(employee, { assigneeId: employee.userId, reporterId: null })).toBe(true);
    expect(canEditChecklist(employee, { assigneeId: null, reporterId: employee.userId })).toBe(true);
    expect(canEditChecklist(employee, { assigneeId: "someone", reporterId: "else" })).toBe(false);
    expect(canEditChecklist(employee, { assigneeId: null, reporterId: "else" })).toBe(false);
    expect(canEditChecklist(manager, { assigneeId: "someone", reporterId: "else" })).toBe(true);
  });
  it("labels are managed by managers, admins and owners", () => {
    expect(canManageLabels(employee)).toBe(false);
    expect(canManageLabels(manager)).toBe(true);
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

  it("everyone views and creates", () => {
    for (const a of [owner, admin, employee]) {
      expect(canViewTasks(a)).toBe(true);
      expect(canCreateTask(a)).toBe(true);
    }
  });

  it("employees update tasks assigned to or reported by them only", () => {
    expect(canUpdateTask(employee, mine)).toBe(true);
    expect(canUpdateTask(employee, reportedByMe)).toBe(true);
    expect(canUpdateTask(employee, someoneElses)).toBe(false);
    expect(canUpdateTask(employee, unassigned)).toBe(false);
  });

  it("admins and owners update any task", () => {
    expect(canUpdateTask(admin, someoneElses)).toBe(true);
    expect(canUpdateTask(owner, someoneElses)).toBe(true);
  });

  it("employees may only take unassigned tasks for themselves", () => {
    expect(canAssignTask(employee, unassigned, employee.userId)).toBe(true);
    expect(canAssignTask(employee, unassigned, "emp-2")).toBe(false);
    expect(canAssignTask(employee, mine, "emp-2")).toBe(false);
    expect(canAssignTask(admin, mine, "emp-2")).toBe(true);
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

  it("creates and edits projects but can't delete them", () => {
    expect(canCreateProject(manager)).toBe(true);
    expect(canUpdateProject(manager)).toBe(true);
    expect(canDeleteProject(manager)).toBe(false);
  });

  it("edits and assigns any task but can't delete tasks", () => {
    expect(canUpdateTask(manager, someoneElses)).toBe(true);
    expect(canAssignTask(manager, someoneElses, "emp-1")).toBe(true);
    expect(canDeleteTask(manager, someoneElses)).toBe(false);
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
    expect(canSetMemberStatus(admin, { userId: "admin-2", role: "admin" })).toBe(true);
    expect(canSetMemberStatus(admin, otherOwner)).toBe(false);
    expect(canSetMemberStatus(owner, otherOwner)).toBe(true);
    expect(canSetMemberStatus(manager, otherEmployee)).toBe(false);
    expect(canSetMemberStatus(employee, otherEmployee)).toBe(false);
  });

  it("nobody suspends themselves", () => {
    expect(canSetMemberStatus(owner, owner)).toBe(false);
    expect(canSetMemberStatus(admin, admin)).toBe(false);
  });

  it("profile fields and departments are admin-managed", () => {
    expect(canEditMemberProfile(owner)).toBe(true);
    expect(canEditMemberProfile(admin)).toBe(true);
    expect(canEditMemberProfile(manager)).toBe(false);
    expect(canEditMemberProfile(employee)).toBe(false);
    expect(canManageDepartments(admin)).toBe(true);
    expect(canManageDepartments(manager)).toBe(false);
  });

  it("assignableRoles: owners can grant owner, admins up to admin, others nothing", () => {
    expect(assignableRoles(owner)).toEqual(["owner", "admin", "manager", "member"]);
    expect(assignableRoles(admin)).toEqual(["admin", "manager", "member"]);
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

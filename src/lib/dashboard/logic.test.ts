import { describe, expect, it } from "vitest";

import {
  daysUntil,
  dashboardVariant,
  dueLabel,
  dueState,
  firstName,
  setupSteps,
  showSetupChecklist,
  isOpen,
  progressPercent,
  timeAgo,
  todayIso,
} from "./logic";

describe("dashboardVariant", () => {
  it("owners and admins get the workspace dashboard", () => {
    expect(dashboardVariant("owner")).toBe("admin");
    expect(dashboardVariant("admin")).toBe("admin");
  });
  it("managers and employees get their own", () => {
    expect(dashboardVariant("manager")).toBe("manager");
    expect(dashboardVariant("member")).toBe("employee");
  });
});

describe("dates", () => {
  const today = "2026-11-18";
  it("todayIso uses UTC", () => {
    expect(todayIso(new Date("2026-11-18T23:30:00Z"))).toBe("2026-11-18");
  });
  it("daysUntil", () => {
    expect(daysUntil("2026-11-18", today)).toBe(0);
    expect(daysUntil("2026-11-25", today)).toBe(7);
    expect(daysUntil("2026-11-15", today)).toBe(-3);
    expect(daysUntil("2026-12-01", "2026-11-30")).toBe(1); // across months
  });
  it("dueState", () => {
    expect(dueState(null, today)).toBe("none");
    expect(dueState("2026-11-17", today)).toBe("overdue");
    expect(dueState("2026-11-18", today)).toBe("today");
    expect(dueState("2026-11-25", today)).toBe("soon");
    expect(dueState("2026-11-26", today)).toBe("later");
  });
  it("finished work is never overdue", () => {
    expect(dueState("2026-01-01", today, false)).toBe("none");
  });
  it("dueLabel", () => {
    expect(dueLabel(null, today)).toBe("No due date");
    expect(dueLabel("2026-11-18", today)).toBe("Due today");
    expect(dueLabel("2026-11-19", today)).toBe("Due tomorrow");
    expect(dueLabel("2026-11-17", today)).toBe("1 day overdue");
    expect(dueLabel("2026-11-10", today)).toBe("8 days overdue");
    expect(dueLabel("2026-11-21", today)).toBe("Due in 3 days");
    expect(dueLabel("2026-12-24", today)).toBe("Due Dec 24");
    // Finished or cancelled work isn't overdue: just the date.
    expect(dueLabel("2026-11-10", today, false)).toBe("Due Nov 10");
    expect(dueLabel("2026-11-18", today, false)).toBe("Due Nov 18");
    expect(dueLabel(null, today, false)).toBe("No due date");
  });
});

describe("progressPercent", () => {
  it("ignores cancelled tasks and handles empty projects", () => {
    expect(progressPercent(0, 0)).toBe(0);
    expect(progressPercent(1, 4)).toBe(25);
    expect(progressPercent(2, 5, 1)).toBe(50);
    expect(progressPercent(3, 3, 3)).toBe(0);
    expect(progressPercent(9, 4)).toBe(100); // never above 100
  });
});

describe("misc", () => {
  it("isOpen", () => {
    expect(isOpen("todo")).toBe(true);
    expect(isOpen("in_review")).toBe(true);
    expect(isOpen("done")).toBe(false);
    expect(isOpen("cancelled")).toBe(false);
  });
  it("timeAgo", () => {
    const now = new Date("2026-11-18T12:00:00Z");
    expect(timeAgo(new Date("2026-11-18T11:59:30Z"), now)).toBe("just now");
    expect(timeAgo(new Date("2026-11-18T11:55:00Z"), now)).toBe("5m ago");
    expect(timeAgo(new Date("2026-11-18T09:00:00Z"), now)).toBe("3h ago");
    expect(timeAgo(new Date("2026-11-16T12:00:00Z"), now)).toBe("2d ago");
    expect(timeAgo(new Date("2026-11-03T12:00:00Z"), now)).toBe("Nov 3");
    expect(timeAgo(new Date("2026-11-18T12:05:00Z"), now)).toBe("just now"); // clock skew
  });
  it("firstName", () => {
    expect(firstName("Ada Lovelace")).toBe("Ada");
    expect(firstName("  ", "grace@example.com")).toBe("grace");
    expect(firstName(null, null)).toBe("there");
  });
});

describe("first-run checklist", () => {
  const none = { invited: false, department: false, project: false, task: false };
  const all = { invited: true, department: true, project: true, task: true };

  it("lists the four steps in order, each with a link", () => {
    const steps = setupSteps(none);
    expect(steps.map((s) => s.key)).toEqual(["invited", "department", "project", "task"]);
    expect(steps.every((s) => s.href.startsWith("/") && !s.done)).toBe(true);
  });

  it("ticks off steps from the data", () => {
    const steps = setupSteps({ ...none, project: true });
    expect(steps.find((s) => s.key === "project")?.done).toBe(true);
    expect(steps.filter((s) => s.done)).toHaveLength(1);
  });

  it("shows until everything is done, or until dismissed", () => {
    expect(showSetupChecklist(none, false)).toBe(true);
    expect(showSetupChecklist({ ...all, task: false }, false)).toBe(true);
    expect(showSetupChecklist(all, false)).toBe(false);
    expect(showSetupChecklist(none, true)).toBe(false);
  });
});

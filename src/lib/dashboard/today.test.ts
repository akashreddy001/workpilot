import { describe, expect, it } from "vitest";

import { addDays, byUrgency, dayGroups, dueMark, isIsoDay, mondayOf, relativeDay, urgency, weekDays, weekRange, type TodayTask } from "./today";

const TODAY = "2026-12-15"; // a Tuesday
const t = (over: Partial<TodayTask>): TodayTask => ({
  id: "1", key: "A-1", title: "Task", description: null, status: "todo", priority: "medium", dueDate: null,
  projectId: "p", projectName: "Project", assigneeId: "u", assigneeName: "Una", items: 0, itemsDone: 0, comments: 0, sentBack: null, isNew: false, ...over,
});

describe("days and weeks", () => {
  it("only accepts real dates", () => {
    expect(isIsoDay("2026-12-15")).toBe(true);
    for (const bad of ["2026-02-30", "2026-13-01", "15-12-2026", "", null, undefined, "2026-12-15T00:00"]) expect(isIsoDay(bad)).toBe(false);
  });
  it("weeks run Monday to Sunday, across months and years", () => {
    expect(mondayOf(TODAY)).toBe("2026-12-14");
    expect(mondayOf("2026-12-20")).toBe("2026-12-14"); // a Sunday
    expect(mondayOf("2027-01-01")).toBe("2026-12-28");
    expect(weekDays("2026-12-28")[6]).toBe("2027-01-03");
    expect(weekRange("2026-12-14")).toBe("Dec 14 – 20");
    expect(weekRange("2026-12-28")).toBe("Dec 28 – Jan 3");
  });
  it("names the days around today", () => {
    expect([-1, 0, 1, 3].map((n) => relativeDay(addDays(TODAY, n), TODAY))).toEqual(["Yesterday", "Today", "Tomorrow", "Friday"]);
  });
});

describe("urgency", () => {
  const u = (over: Partial<TodayTask>) => urgency(t(over), TODAY);
  it("sorts work into the Today groups", () => {
    expect(u({ dueDate: "2026-12-14" })).toBe(0);
    expect(u({ dueDate: TODAY })).toBe(1);
    expect(u({ dueDate: "2026-12-18", priority: "urgent" })).toBe(2);
    expect(u({ dueDate: "2026-12-19", priority: "high" })).toBe(3);
    expect(u({ dueDate: "2026-12-21" })).toBe(3);
    expect(u({ dueDate: "2026-12-22" })).toBe(4);
    expect(u({})).toBe(4);
    expect(u({ dueDate: "2026-12-01", status: "in_review" })).toBe(5);
  });
  it("puts the most urgent first, then the earliest", () => {
    const list = [t({ id: "none" }), t({ id: "late2", dueDate: "2026-12-13" }), t({ id: "late5", dueDate: "2026-12-10" }), t({ id: "today", dueDate: TODAY })];
    expect(list.sort(byUrgency(TODAY)).map((x) => x.id)).toEqual(["late5", "late2", "today", "none"]);
  });
});

describe("due marks", () => {
  const text = (dueDate: string | null, status: TodayTask["status"] = "todo") => dueMark({ dueDate, status }, TODAY)?.text;
  it("says how late, or when", () => {
    expect(text("2026-12-12")).toBe("Overdue · 3d");
    expect(text("2026-12-01")).toBe("Overdue · 2w");
    expect(text("2026-09-01")).toBe("Overdue · 4mo");
    expect(text(TODAY)).toBe("Due today");
    expect(text("2026-12-16")).toBe("Tomorrow");
    expect(text("2026-12-20")).toBe("Sunday");
    expect(text("2026-12-24")).toBe("Dec 24");
    expect(text(null)).toBeUndefined();
  });
  it("never calls submitted, finished or cancelled work overdue", () => {
    expect(text("2026-12-01", "in_review")).toBe("Awaiting review");
    expect(text("2026-12-01", "done")).toBe("Done");
    expect(text("2026-12-01", "cancelled")).toBeUndefined();
  });
});

describe("a day of the calendar", () => {
  const tasks = [
    t({ id: "late", dueDate: "2026-12-10" }),
    t({ id: "today", dueDate: TODAY }),
    t({ id: "wed", dueDate: "2026-12-16" }),
    t({ id: "fri", dueDate: "2026-12-18" }),
    t({ id: "review", dueDate: "2026-12-16", status: "in_review" }),
    t({ id: "doneFri", dueDate: "2026-12-18", status: "done" }),
    t({ id: "doneWed", dueDate: "2026-12-16", status: "done" }),
    t({ id: "none" }),
  ];
  const groups = (day: string) => dayGroups(tasks, day, TODAY).map((g) => [g.label, g.tasks.map((x) => x.id)]);
  it("a coming day: everything to finish by then", () => {
    expect(groups("2026-12-18")).toEqual([
      ["Overdue", ["late"]],
      ["Due today", ["today"]],
      ["Due before then", ["wed"]],
      ["Due Fri, Dec 18", ["fri"]],
      ["In review", ["review"]],
      ["Completed", ["doneFri"]],
    ]);
  });
  it("today and past days", () => {
    expect(groups(TODAY)).toEqual([["Overdue", ["late"]], ["Due today", ["today"]]]);
    expect(groups("2026-12-11")).toEqual([["Overdue", ["late"]]]);
    expect(groups("2026-12-01")).toEqual([]);
  });
});

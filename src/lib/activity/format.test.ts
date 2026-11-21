import { describe, expect, it } from "vitest";

import { decodeCursor, describeActivity, encodeCursor, referencedUserIds, type ActivityInput } from "./format";

const A = "aaaaaaaa-1111-4111-8111-111111111111";
const B = "bbbbbbbb-2222-4222-8222-222222222222";
const names = new Map([[A, "Ann Lee"], [B, "Bo Kim"]]);
const e = (action: ActivityInput["action"], details: Record<string, unknown> = {}, label = "WEB-3 Homepage"): ActivityInput => ({ action, details, label });

describe("describeActivity", () => {
  it("omits the task name on its own timeline, names it elsewhere", () => {
    const s = e("task_status_changed", { from: "todo", to: "in_progress" });
    expect(describeActivity(s, names, "task")).toBe("changed the status from To do to In progress");
    expect(describeActivity(s, names, "project")).toBe("changed the status of WEB-3 Homepage from To do to In progress");
    expect(describeActivity(e("comment_added"), names, "workspace")).toBe("commented on WEB-3 Homepage");
  });

  it("describes submissions and review decisions, with the feedback (0015)", () => {
    expect(describeActivity(e("task_status_changed", { from: "in_progress", to: "in_review" }), names, "task")).toBe("submitted this task for review");
    expect(describeActivity(e("task_status_changed", { from: "in_progress", to: "in_review" }), names, "workspace")).toBe(
      "submitted WEB-3 Homepage for review",
    );
    expect(describeActivity(e("task_approved", { review: "r1" }), names, "task")).toBe("approved this task");
    expect(describeActivity(e("task_approved", { review: "r1", note: "Nice" }), names, "project")).toBe("approved WEB-3 Homepage: “Nice”");
    expect(describeActivity(e("task_rejected", { review: "r1", note: "Add  the\nlogo" }), names, "task")).toBe("requested changes: “Add the logo”");
    expect(describeActivity(e("task_rejected", { review: "r1", note: "Fix it" }), names, "workspace")).toBe("requested changes on WEB-3 Homepage: “Fix it”");
    expect(describeActivity(e("task_reopened", { review: "r1" }), names, "task")).toBe("reopened this task");
    expect(describeActivity(e("task_rejected", { note: "x".repeat(200) }), names, "task")).toHaveLength("requested changes: “”".length + 140);
  });

  it("names people, and handles former members and unassigning", () => {
    expect(describeActivity(e("task_assignee_changed", { from: A, to: B }), names, "task")).toBe("assigned this task to Bo Kim (was Ann Lee)");
    expect(describeActivity(e("task_assignee_changed", { from: null, to: A }), names, "task")).toBe("assigned this task to Ann Lee");
    expect(describeActivity(e("task_assignee_changed", { from: A, to: null }), names, "task")).toBe("unassigned this task (was Ann Lee)");
    expect(describeActivity(e("task_assignee_changed", { from: null, to: "cccccccc-3333-4333-8333-333333333333" }), names, "task")).toBe(
      "assigned this task to a former member",
    );
  });

  it("formats dates and priorities", () => {
    expect(describeActivity(e("task_due_date_changed", { from: null, to: "2027-03-01" }), names, "task")).toBe("set the due date to Mar 1, 2027");
    expect(describeActivity(e("task_due_date_changed", { from: "2027-03-01", to: null }), names, "project")).toBe("removed the due date from WEB-3 Homepage");
    expect(describeActivity(e("task_priority_changed", { from: "low", to: "urgent" }), names, "task")).toBe("changed the priority from Low to Urgent");
  });

  it("files, projects and deletions", () => {
    expect(describeActivity(e("attachment_added", { file_name: "spec.pdf" }), names, "task")).toBe("attached spec.pdf");
    expect(describeActivity(e("attachment_deleted", { file_name: "spec.pdf" }), names, "workspace")).toBe("removed the file spec.pdf from WEB-3 Homepage");
    expect(describeActivity(e("task_deleted"), names, "project")).toBe("deleted WEB-3 Homepage");
    expect(describeActivity(e("project_created", {}, "Website"), names, "project")).toBe("created this project");
    expect(describeActivity(e("project_created", {}, "Website"), names, "workspace")).toBe("created the project Website");
    expect(describeActivity(e("project_status_changed", { from: "active", to: "on_hold" }, "Website"), names, "project")).toBe(
      "changed the project status from Active to On hold",
    );
    expect(describeActivity(e("project_owner_changed", { from: null, to: A }, "Website"), names, "workspace")).toBe("made Ann Lee the owner of Website");
    expect(describeActivity(e("project_renamed", { from: "Site", to: "Website" }, "Website"), names, "project")).toBe("renamed the project from “Site” to “Website”");
  });

  it("never needs content it doesn't have", () => {
    expect(describeActivity(e("task_description_changed"), names, "task")).toBe("edited the description");
    expect(describeActivity(e("task_title_changed", { from: "A", to: "B" }), names, "task")).toBe("renamed this task from “A” to “B”");
  });
});

describe("referencedUserIds", () => {
  it("collects people from assignee/owner changes only", () => {
    expect(referencedUserIds(e("task_assignee_changed", { from: A, to: B }))).toEqual([A, B]);
    expect(referencedUserIds(e("task_created", { assignee: A }))).toEqual([A]);
    expect(referencedUserIds(e("task_status_changed", { from: "todo", to: "done" }))).toEqual([]);
  });
});

describe("cursor", () => {
  it("round-trips and rejects junk", () => {
    const c = encodeCursor("2026-11-19 10:15:03.123456+00", 42);
    expect(decodeCursor(c)).toEqual({ at: "2026-11-19 10:15:03.123456+00", id: 42 });
    expect(decodeCursor("")).toBeNull();
    expect(decodeCursor("nonsense")).toBeNull();
    expect(decodeCursor("2026-11-19 10:15:03+00~-1")).toBeNull();
    expect(decodeCursor("'); drop table x; --~5")).toBeNull();
  });
});

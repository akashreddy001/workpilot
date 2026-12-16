import { describe, expect, it } from "vitest";

import { inboxTag, type InboxTask } from "./inbox-logic";
import type { NotificationType } from "./queries";

const base: InboxTask = {
  id: "1", key: "A-1", title: "Task", description: null, status: "todo", priority: "medium", dueDate: null, projectId: "p", projectName: "P",
  assigneeId: "me", assigneeName: "Me", items: 0, itemsDone: 0, comments: 0, sentBack: null, isNew: false, reviewable: false, thread: [],
};
const said = (authorId: string | null) => ({ id: "c", authorId, author: "A", at: "2026-12-15T00:00:00.000Z", body: "Hi" });
const tag = (type: NotificationType, over: Partial<InboxTask> = {}) => inboxTag({ type }, { ...base, ...over }, "me")?.text ?? null;

describe("what the Inbox still expects of you", () => {
  it("assigned work: until it's started, or someone else's", () => {
    expect(tag("task_assigned")).toBe("To start");
    expect(tag("task_assigned", { status: "in_progress" })).toBeNull();
    expect(tag("task_assigned", { assigneeId: "other" })).toBeNull();
  });
  it("requested changes: until it's resubmitted", () => {
    const sentBack = { by: "Mona", note: "Fix it" };
    expect(tag("task_rejected", { status: "in_progress", sentBack })).toBe("Changes requested");
    expect(tag("task_rejected", { status: "in_review", sentBack: null })).toBeNull();
    expect(tag("task_rejected", { status: "done" })).toBeNull();
  });
  it("comments and mentions: until you have the last word, or the task is closed", () => {
    for (const type of ["mention", "task_comment"] as const) {
      expect(tag(type, { thread: [said("me"), said("other")] })).toBe("Reply needed");
      expect(tag(type, { thread: [said("other"), said("me")] })).toBeNull();
      expect(tag(type, { thread: [said("other")], status: "done" })).toBeNull();
    }
  });
  it("review requests: only while you may review", () => {
    expect(tag("task_submitted", { reviewable: true })).toBe("To review");
    expect(tag("task_submitted")).toBeNull();
  });
  it("reminders, approvals and reopened tasks ask for nothing", () => {
    for (const type of ["task_due_soon", "task_approved", "task_reopened"] as const) expect(tag(type, { thread: [said("other")] })).toBeNull();
  });
});

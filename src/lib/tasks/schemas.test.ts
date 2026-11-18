import { describe, expect, it } from "vitest";

import {
  commentBodySchema,
  completedAtFor,
  nextStatus,
  taskCreateSchema,
  taskDetailsSchema,
  taskListQuerySchema,
} from "./schemas";

const P = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";

describe("taskCreateSchema", () => {
  it("normalises empty optional fields to null", () => {
    expect(
      taskCreateSchema.parse({ projectId: P, title: "  Fix login ", description: "", priority: "high", assigneeId: "", dueDate: "" }),
    ).toEqual({ projectId: P, title: "Fix login", description: null, priority: "high", assigneeId: null, dueDate: null });
  });
  it("rejects bad input", () => {
    const ok = { projectId: P, title: "T", description: "", priority: "low", assigneeId: "", dueDate: "" };
    expect(taskCreateSchema.safeParse({ ...ok, title: " " }).success).toBe(false);
    expect(taskCreateSchema.safeParse({ ...ok, title: "x".repeat(201) }).success).toBe(false);
    expect(taskCreateSchema.safeParse({ ...ok, priority: "critical" }).success).toBe(false);
    expect(taskCreateSchema.safeParse({ ...ok, projectId: "nope" }).success).toBe(false);
    expect(taskCreateSchema.safeParse({ ...ok, assigneeId: "nope" }).success).toBe(false);
    expect(taskCreateSchema.safeParse({ ...ok, dueDate: "2026-02-31x" }).success).toBe(false);
  });
});

describe("taskDetailsSchema", () => {
  it("accepts a due date and long descriptions up to the limit", () => {
    expect(taskDetailsSchema.parse({ title: "T", description: "d".repeat(5000), priority: "medium", dueDate: "2026-12-01" }).dueDate).toBe("2026-12-01");
    expect(taskDetailsSchema.safeParse({ title: "T", description: "d".repeat(5001), priority: "medium", dueDate: "" }).success).toBe(false);
  });
});

describe("commentBodySchema", () => {
  it("trims and requires text", () => {
    expect(commentBodySchema.parse("  hi ")).toBe("hi");
    expect(commentBodySchema.safeParse("   ").success).toBe(false);
  });
});

describe("nextStatus", () => {
  it("walks the workflow and reopens finished tasks", () => {
    expect(nextStatus("todo")?.to).toBe("in_progress");
    expect(nextStatus("in_progress")?.to).toBe("in_review");
    expect(nextStatus("in_review")?.to).toBe("done");
    expect(nextStatus("done")?.to).toBe("todo");
    expect(nextStatus("cancelled")?.label).toBe("Reopen");
  });
});

describe("completedAtFor", () => {
  const now = new Date("2026-11-18T10:00:00Z");
  const earlier = new Date("2026-11-01T10:00:00Z");
  it("sets the time when a task becomes done", () => {
    expect(completedAtFor("done", { status: "in_review", completedAt: null }, now)).toEqual(now);
  });
  it("keeps the original time if it was already done", () => {
    expect(completedAtFor("done", { status: "done", completedAt: earlier }, now)).toEqual(earlier);
  });
  it("clears it when reopened or cancelled", () => {
    expect(completedAtFor("todo", { status: "done", completedAt: earlier }, now)).toBeNull();
    expect(completedAtFor("cancelled", { status: "done", completedAt: earlier }, now)).toBeNull();
  });
});

describe("taskListQuerySchema", () => {
  it("defaults to my open tasks", () => {
    expect(taskListQuerySchema.parse({})).toEqual({ view: "mine", status: "open", priority: undefined, q: "", page: 1 });
    expect(taskListQuerySchema.parse({ view: "evil", status: "?", priority: "x", page: "-3" })).toMatchObject({ view: "mine", status: "open", priority: undefined, page: 1 });
  });
});

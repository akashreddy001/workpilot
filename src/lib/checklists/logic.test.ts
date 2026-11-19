import { describe, expect, it } from "vitest";

import { CHECKLIST_MAX_ITEMS, checklistBadge, checklistBodySchema, checklistProgress, moveDirectionSchema } from "./logic";

describe("checklist items", () => {
  it("trims text and enforces 1-200 characters", () => {
    expect(checklistBodySchema.parse("  Draft copy  ")).toBe("Draft copy");
    expect(checklistBodySchema.safeParse("   ").success).toBe(false);
    expect(checklistBodySchema.safeParse("x".repeat(200)).success).toBe(true);
    expect(checklistBodySchema.safeParse("x".repeat(201)).success).toBe(false);
  });
  it("matches the database limit of 50 items per task", () => {
    expect(CHECKLIST_MAX_ITEMS).toBe(50);
  });
  it("progress: done, total and a whole percentage; none means 0%", () => {
    expect(checklistProgress(1, 3)).toEqual({ done: 1, total: 3, percent: 33 });
    expect(checklistProgress(0, 0)).toEqual({ done: 0, total: 0, percent: 0 });
  });
  it("badge shows done/total, nothing without a checklist", () => {
    expect(checklistBadge({ done: 3, total: 5 })).toBe("3/5");
    expect(checklistBadge({ done: 0, total: 0 })).toBeNull();
    expect(checklistBadge(undefined)).toBeNull();
  });
  it("only up or down moves", () => {
    expect(moveDirectionSchema.safeParse("up").success).toBe(true);
    expect(moveDirectionSchema.safeParse("sideways").success).toBe(false);
  });
});

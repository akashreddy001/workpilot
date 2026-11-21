import { describe, expect, it } from "vitest";

import { fieldErrors, projectInputSchema, projectListQuerySchema, suggestKey } from "./schemas";

const OWNER = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";
const base = {
  name: "Website relaunch",
  key: "web",
  description: "",
  status: "active",
  ownerId: "",
  startDate: "",
  dueDate: "",
};

describe("projectInputSchema", () => {
  it("normalises: uppercase key, empty strings to null", () => {
    expect(projectInputSchema.parse(base)).toEqual({
      name: "Website relaunch",
      key: "WEB",
      description: null,
      status: "active",
      ownerId: null,
      startDate: null,
      dueDate: null,
      departmentId: null,
    });
  });

  it("accepts an owner and a valid date range", () => {
    const p = projectInputSchema.parse({ ...base, ownerId: OWNER, startDate: "2026-11-01", dueDate: "2026-12-01" });
    expect(p).toMatchObject({ ownerId: OWNER, startDate: "2026-11-01", dueDate: "2026-12-01" });
  });

  it("rejects bad keys", () => {
    for (const key of ["W", "1WEB", "WE B", "WAYTOOLONGKEY", "WEB-1"]) {
      expect(projectInputSchema.safeParse({ ...base, key }).success, key).toBe(false);
    }
  });

  it("rejects a due date before the start date, on the dueDate field", () => {
    const r = projectInputSchema.safeParse({ ...base, startDate: "2026-12-01", dueDate: "2026-11-01" });
    expect(r.success).toBe(false);
    if (!r.success) expect(fieldErrors(r.error)).toEqual({ dueDate: "The due date can't be before the start date." });
  });

  it("rejects invalid dates, statuses and owners", () => {
    expect(projectInputSchema.safeParse({ ...base, dueDate: "2026-13-45" }).success).toBe(false);
    expect(projectInputSchema.safeParse({ ...base, status: "deleted" }).success).toBe(false);
    expect(projectInputSchema.safeParse({ ...base, ownerId: "nope" }).success).toBe(false);
    expect(projectInputSchema.safeParse({ ...base, name: "  " }).success).toBe(false);
  });
});

describe("projectListQuerySchema", () => {
  it("defaults to open projects and ignores junk", () => {
    expect(projectListQuerySchema.parse({ status: "nope", owner: "x", overdue: "yes" })).toEqual({
      q: "",
      status: "open",
      owner: undefined,
      overdue: false,
    });
  });
  it("accepts filters", () => {
    expect(projectListQuerySchema.parse({ status: "completed", owner: "me", overdue: "1", q: " web " })).toEqual({
      q: "web",
      status: "completed",
      owner: "me",
      overdue: true,
    });
  });
});

describe("suggestKey", () => {
  it("makes a short key from a name", () => {
    expect(suggestKey("Website relaunch")).toBe("WR");
    expect(suggestKey("Payments")).toBe("PAY");
    expect(suggestKey("Mobile app v2 redesign plus")).toBe("MAVR");
    expect(suggestKey("2026 roadmap")).toBe("P2R");
    expect(suggestKey("Q")).toBe("QX");
    expect(suggestKey("  ")).toBe("");
  });
  it("suggestions always pass validation", () => {
    for (const name of ["Website relaunch", "Payments", "2026 roadmap", "Q", "Über café"]) {
      const key = suggestKey(name);
      expect(projectInputSchema.safeParse({ ...base, key }).success, `${name} -> ${key}`).toBe(true);
    }
  });
});

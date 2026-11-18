import { describe, expect, it } from "vitest";

import { departmentNameSchema, directoryQuerySchema, escapeLike, profileSchema } from "./schemas";

const ID = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";

describe("escapeLike", () => {
  it("escapes LIKE wildcards and backslashes", () => {
    expect(escapeLike("50%_off\\")).toBe("50\\%\\_off\\\\");
    expect(escapeLike("plain")).toBe("plain");
  });
});

describe("directoryQuerySchema", () => {
  it("falls back to safe defaults for junk input", () => {
    expect(directoryQuerySchema.parse({ q: "  ada ", page: "x", status: "weird", role: "god", department: "nope" })).toEqual({
      q: "ada",
      page: 1,
      status: "active",
      role: undefined,
      department: undefined,
    });
  });
  it("accepts valid filters", () => {
    expect(directoryQuerySchema.parse({ page: "3", status: "all", role: "manager", department: ID })).toMatchObject({
      page: 3,
      status: "all",
      role: "manager",
      department: ID,
    });
    expect(directoryQuerySchema.parse({ department: "none" }).department).toBe("none");
  });
});

describe("profileSchema", () => {
  it("turns empty strings into null", () => {
    expect(profileSchema.parse({ userId: ID, departmentId: "", jobTitle: "  " })).toEqual({
      userId: ID,
      departmentId: null,
      jobTitle: null,
    });
  });
  it("rejects bad ids and long titles", () => {
    expect(profileSchema.safeParse({ userId: "x", departmentId: "", jobTitle: "" }).success).toBe(false);
    expect(profileSchema.safeParse({ userId: ID, departmentId: "", jobTitle: "a".repeat(121) }).success).toBe(false);
  });
});

describe("departmentNameSchema", () => {
  it("trims and enforces 1 to 80 characters", () => {
    expect(departmentNameSchema.parse("  Design ")).toBe("Design");
    expect(departmentNameSchema.safeParse("   ").success).toBe(false);
    expect(departmentNameSchema.safeParse("a".repeat(81)).success).toBe(false);
  });
});

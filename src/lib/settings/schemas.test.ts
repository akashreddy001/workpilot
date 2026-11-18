import { describe, expect, it } from "vitest";

import { deleteConfirmationMatches, workspaceSettingsSchema } from "./schemas";

describe("workspaceSettingsSchema", () => {
  it("trims the name and lowercases the slug", () => {
    expect(workspaceSettingsSchema.parse({ name: "  Northwind Studio ", slug: "Northwind-HQ" })).toEqual({
      name: "Northwind Studio",
      slug: "northwind-hq",
    });
  });

  it("enforces name length", () => {
    expect(workspaceSettingsSchema.safeParse({ name: "N", slug: "abc" }).success).toBe(false);
    expect(workspaceSettingsSchema.safeParse({ name: "x".repeat(81), slug: "abc" }).success).toBe(false);
  });

  it("rejects bad slugs", () => {
    for (const slug of ["ab", "-abc", "abc-", "a b c", "abc_def", "x".repeat(49), "café"]) {
      expect(workspaceSettingsSchema.safeParse({ name: "Name", slug }).success, slug).toBe(false);
    }
  });

  it("accepts good slugs", () => {
    for (const slug of ["abc", "north-wind", "team-42", "x".repeat(48)]) {
      expect(workspaceSettingsSchema.safeParse({ name: "Name", slug }).success, slug).toBe(true);
    }
  });
});

describe("deleteConfirmationMatches", () => {
  it("needs the exact name (case-sensitive), ignoring outer spaces", () => {
    expect(deleteConfirmationMatches("  Northwind Studio ", "Northwind Studio")).toBe(true);
    expect(deleteConfirmationMatches("northwind studio", "Northwind Studio")).toBe(false);
    expect(deleteConfirmationMatches("Northwind", "Northwind Studio")).toBe(false);
    expect(deleteConfirmationMatches("", "Northwind Studio")).toBe(false);
  });
});

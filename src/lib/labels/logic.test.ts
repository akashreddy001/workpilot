import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { CHIP_CLASS, DOT_CLASS, LABEL_COLORS, chipOverflow, labelInputSchema, labelNameSchema, sortLabels } from "./logic";

describe("labels", () => {
  it("names: trimmed, 1-40 characters", () => {
    expect(labelNameSchema.parse("  Bug ")).toBe("Bug");
    expect(labelNameSchema.safeParse("").success).toBe(false);
    expect(labelNameSchema.safeParse("x".repeat(41)).success).toBe(false);
  });
  it("colours: only the palette; anything else falls back to gray", () => {
    expect(labelInputSchema.parse({ name: "Bug", color: "red" })).toEqual({ name: "Bug", color: "red" });
    expect(labelInputSchema.parse({ name: "Bug", color: "javascript:alert(1)" }).color).toBe("gray");
  });
  it("the palette matches the database check in migration 0011, and every colour has styles", () => {
    const sql = readFileSync("drizzle/0011_checklists_labels.sql", "utf8");
    const listed = sql.match(/CONSTRAINT "labels_color" CHECK \("labels"\."color" IN \(([^)]*)\)\)/)![1];
    expect(listed.split(",").map((s) => s.trim().replace(/'/g, ""))).toEqual([...LABEL_COLORS]);
    for (const c of LABEL_COLORS) {
      expect(CHIP_CLASS[c]).toMatch(/dark:/);
      expect(DOT_CLASS[c]).toBeTruthy();
    }
  });
  it("chips: show the first few, count the rest", () => {
    expect(chipOverflow(["a", "b", "c", "d", "e"], 3)).toEqual({ shown: ["a", "b", "c"], hidden: 2 });
    expect(chipOverflow(["a"], 3)).toEqual({ shown: ["a"], hidden: 0 });
  });
  it("sorts A to Z ignoring capitals", () => {
    expect(sortLabels([{ name: "beta" }, { name: "Alpha" }, { name: "gamma" }]).map((l) => l.name)).toEqual(["Alpha", "beta", "gamma"]);
  });
});

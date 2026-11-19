import { describe, expect, it } from "vitest";

import { csvCell, exportFileName, toCsv } from "@/lib/export/csv";

import { BOARD_COLUMNS, dayLabel, isBoardStatus, neighbourColumn, weekLabel, weekOf } from "./board";

describe("board columns", () => {
  it("moves left and right, stopping at the edges", () => {
    expect(BOARD_COLUMNS).toEqual(["todo", "in_progress", "in_review", "done"]);
    expect(neighbourColumn("todo", -1)).toBeNull();
    expect(neighbourColumn("todo", 1)).toBe("in_progress");
    expect(neighbourColumn("in_review", 1)).toBe("done");
    expect(neighbourColumn("done", 1)).toBeNull();
    expect(neighbourColumn("cancelled", 1)).toBeNull();
    expect(isBoardStatus("cancelled")).toBe(false);
  });
});

describe("weekOf", () => {
  it("runs Monday to Sunday", () => {
    const w = weekOf("2026-11-19", "2026-11-19"); // a Thursday
    expect(w.start).toBe("2026-11-16");
    expect(w.end).toBe("2026-11-22");
    expect(w.days).toHaveLength(7);
    expect(w.prev).toBe("2026-11-09");
    expect(w.next).toBe("2026-11-23");
  });
  it("Sunday belongs to the week that started the Monday before", () => {
    expect(weekOf("2026-11-22", "2026-01-01").start).toBe("2026-11-16");
    expect(weekOf("2026-11-16", "2026-01-01").start).toBe("2026-11-16");
  });
  it("crosses months and years", () => {
    const w = weekOf("2027-01-01", "2026-01-01"); // a Friday
    expect(w.start).toBe("2026-12-28");
    expect(w.end).toBe("2027-01-03");
    expect(weekLabel(w)).toBe("Dec 28 – Jan 3, 2027");
  });
  it("falls back to this week for junk or impossible dates", () => {
    expect(weekOf("not-a-date", "2026-11-19").start).toBe("2026-11-16");
    expect(weekOf("2026-02-30", "2026-11-19").start).toBe("2026-11-16");
    expect(weekOf(undefined, "2026-11-19").start).toBe("2026-11-16");
  });
  it("labels days", () => {
    expect(dayLabel("2026-11-19")).toBe("Thursday, Nov 19");
  });
});

describe("csv", () => {
  it("quotes commas, quotes and newlines", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
    expect(csvCell(null)).toBe("");
    expect(csvCell(new Date("2026-11-19T10:00:00Z"))).toBe("2026-11-19T10:00:00.000Z");
  });
  it("neutralises spreadsheet formulas", () => {
    expect(csvCell("=HYPERLINK(\"http://evil\")")).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell("+1+1")).toBe("'+1+1");
    expect(csvCell("-2")).toBe("'-2");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("\tcmd")).toBe("'\tcmd");
    expect(csvCell("a=b")).toBe("a=b");
  });
  it("builds a file with BOM, header and CRLF", () => {
    expect(toCsv(["A", "B"], [[1, "x,y"]])).toBe('﻿A,B\r\n1,"x,y"\r\n');
  });
  it("makes safe file names", () => {
    expect(exportFileName("tasks", "Acme / Studio!", "2026-11-19")).toBe("workpilot-tasks-acme-studio-2026-11-19.csv");
    expect(exportFileName("people", "../../", "2026-11-19")).toBe("workpilot-people-workspace-2026-11-19.csv");
  });
});

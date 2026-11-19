import { describe, expect, it } from "vitest";

import { ROLE_LABEL } from "@/components/app/nav";
import { csvCell } from "@/lib/export/csv";

import {
  addDays,
  fillWeeks,
  mondayOf,
  niceMax,
  parseReportQuery,
  percent,
  periodStart,
  reportSearch,
  ticks,
  weekLabel,
  weekStarts,
  workloadCsvRows,
} from "./logic";

const ID = "6f1c2c1e-6d2b-4b7a-9a5b-1c2d3e4f5a6b";

describe("report filters", () => {
  it("defaults: everything, last 8 weeks", () => {
    expect(parseReportQuery({})).toEqual({ project: undefined, department: undefined, period: "8w" });
  });
  it("keeps valid filters", () => {
    expect(parseReportQuery({ project: ID, department: ID, period: "26w" })).toEqual({ project: ID, department: ID, period: "26w" });
  });
  it("ignores junk instead of failing (bad ids, unknown periods, repeated params)", () => {
    expect(parseReportQuery({ project: "1 or 1=1", department: "x", period: "99w" })).toEqual({
      project: undefined, department: undefined, period: "8w",
    });
    expect(parseReportQuery({ project: [ID, "other"] }).project).toBe(ID);
  });
  it("builds the query string with defaults left out", () => {
    expect(reportSearch({ period: "8w" })).toBe("");
    expect(reportSearch({ project: ID, period: "4w" })).toBe(`?project=${ID}&period=4w`);
  });
});

describe("weeks (UTC, Monday start)", () => {
  it("finds the Monday of any day", () => {
    expect(mondayOf("2026-11-19")).toBe("2026-11-16"); // Thursday
    expect(mondayOf("2026-11-16")).toBe("2026-11-16"); // Monday
    expect(mondayOf("2026-11-22")).toBe("2026-11-16"); // Sunday
    expect(mondayOf("2027-01-01")).toBe("2026-12-28"); // across a year end
  });
  it("lists the last N Mondays, oldest first, ending this week", () => {
    expect(weekStarts("2026-11-19", 3)).toEqual(["2026-11-02", "2026-11-09", "2026-11-16"]);
    expect(weekStarts("2026-11-19", 8)).toHaveLength(8);
    expect(periodStart("2026-11-19", "4w")).toBe("2026-10-26");
  });
  it("fills weeks with nothing completed with 0", () => {
    expect(fillWeeks(["2026-11-02", "2026-11-09"], [{ week: "2026-11-09", count: 3 }, { week: "2026-01-05", count: 9 }])).toEqual([
      { week: "2026-11-02", count: 0 },
      { week: "2026-11-09", count: 3 },
    ]);
  });
  it("adds days and labels weeks", () => {
    expect(addDays("2026-11-28", 6)).toBe("2026-12-04");
    expect(weekLabel("2026-11-02")).toBe("Nov 2");
  });
});

describe("chart scale", () => {
  it("rounds the axis up to a friendly number", () => {
    expect(niceMax(0)).toBe(4);
    expect(niceMax(3)).toBe(4);
    expect(niceMax(7)).toBe(10);
    expect(niceMax(13)).toBe(20);
    expect(niceMax(23)).toBe(25);
    expect(niceMax(120)).toBe(200);
  });
  it("ticks from 0 to the top", () => {
    expect(ticks(20)).toEqual([0, 5, 10, 15, 20]);
  });
  it("percent never divides by zero", () => {
    expect(percent(1, 3)).toBe(33);
    expect(percent(0, 0)).toBe(0);
  });
});

describe("workload CSV rows", () => {
  it("one row per person in header order, and names that look like formulas stay text", () => {
    const rows = workloadCsvRows(
      [{ userId: "u", name: "=HYPERLINK(1)", role: "member", department: null, open: 2, overdue: 1, dueThisWeek: 0, completed: 5 }],
      ROLE_LABEL,
    );
    expect(rows).toEqual([["=HYPERLINK(1)", "Employee", null, 2, 1, 0, 5]]);
    expect(csvCell(rows[0][0])).toBe("'=HYPERLINK(1)");
  });
});

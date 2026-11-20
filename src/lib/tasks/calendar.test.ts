import { describe, expect, it } from "vitest";

import { WEEKDAYS, calendarWeek, groupByDay, monthGrid, monthLabel, parseMonth, splitDay } from "./calendar";

describe("calendar", () => {
  it("parseMonth accepts YYYY-MM and falls back to today's month", () => {
    expect(parseMonth("2026-11", "2026-01-15")).toBe("2026-11");
    expect(parseMonth("2026-13", "2026-01-15")).toBe("2026-01");
    expect(parseMonth("26-11", "2026-01-15")).toBe("2026-01");
    expect(parseMonth("1999-05", "2026-01-15")).toBe("2026-01");
    expect(parseMonth(null, "2026-01-15")).toBe("2026-01");
    expect(parseMonth("2026-11'; drop", "2026-01-15")).toBe("2026-01");
  });

  it("monthGrid covers the month in Monday-to-Sunday weeks", () => {
    // November 2026: the 1st is a Sunday, the 30th a Monday.
    const g = monthGrid("2026-11");
    expect(g.start).toBe("2026-10-26");
    expect(g.end).toBe("2026-12-06");
    expect(g.weeks).toHaveLength(6);
    expect(g.weeks.every((w) => w.length === 7)).toBe(true);
    expect(g.weeks[0][6]).toEqual({ day: "2026-11-01", inMonth: true });
    expect(g.weeks[0][0]).toEqual({ day: "2026-10-26", inMonth: false });
    expect(g.weeks.flat().filter((d) => d.inMonth)).toHaveLength(30);
    expect(g.prev).toBe("2026-10");
    expect(g.next).toBe("2026-12");
  });

  it("monthGrid handles a month starting on Monday, February and year ends", () => {
    // June 2026 starts on a Monday and ends on a Tuesday.
    const june = monthGrid("2026-06");
    expect(june.start).toBe("2026-06-01");
    expect(june.end).toBe("2026-07-05");
    expect(june.weeks).toHaveLength(5);
    // February 2021: exactly four weeks, Monday 1st to Sunday 28th.
    const feb = monthGrid("2021-02");
    expect(feb.weeks).toHaveLength(4);
    expect([feb.start, feb.end]).toEqual(["2021-02-01", "2021-02-28"]);
    expect(monthGrid("2026-12").next).toBe("2027-01");
    expect(monthGrid("2026-01").prev).toBe("2025-12");
    expect(monthGrid("2028-02").weeks.flat().filter((d) => d.inMonth)).toHaveLength(29);
  });

  it("calendarWeek is Monday to Sunday", () => {
    const w = calendarWeek("2026-11-20", "2026-01-01");
    expect([w.start, w.end]).toEqual(["2026-11-16", "2026-11-22"]);
    expect(calendarWeek("bad", "2026-11-20").start).toBe("2026-11-16");
  });

  it("groupByDay keeps order and skips tasks without a date", () => {
    const g = groupByDay([
      { id: "a", dueDate: "2026-11-20" },
      { id: "b", dueDate: null },
      { id: "c", dueDate: "2026-11-21" },
      { id: "d", dueDate: "2026-11-20" },
    ]);
    expect([...g.keys()]).toEqual(["2026-11-20", "2026-11-21"]);
    expect(g.get("2026-11-20")!.map((t) => t.id)).toEqual(["a", "d"]);
  });

  it("splitDay shows up to the limit, else limit - 1 and a count", () => {
    expect(splitDay([1, 2, 3])).toEqual({ shown: [1, 2, 3], more: 0 });
    expect(splitDay([1, 2, 3, 4])).toEqual({ shown: [1, 2], more: 2 });
    expect(splitDay([1, 2, 3, 4, 5, 6], 3)).toEqual({ shown: [1, 2], more: 4 });
    expect(splitDay([])).toEqual({ shown: [], more: 0 });
  });

  it("labels", () => {
    expect(monthLabel("2026-11")).toBe("November 2026");
    expect(WEEKDAYS).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
  });
});

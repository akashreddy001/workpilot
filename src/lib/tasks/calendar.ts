// Pure helpers for the task calendar (no database, no framework), unit
// tested. Dates are YYYY-MM-DD in UTC, like task due dates; weeks run Monday
// to Sunday, as on My week and the reports.

import { weekOf, type Week } from "./board";

/** Tasks shown per day in the month grid before "+N more". */
export const CALENDAR_DAY_LIMIT = 3;
/** Most tasks loaded for one calendar range. */
export const CALENDAR_TASK_LIMIT = 1000;

const DAY = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export type CalendarMode = "month" | "week";

export type MonthGrid = {
  /** "2026-11" */
  month: string;
  /** Weeks of 7 days, Monday first, covering the whole month. */
  weeks: { day: string; inMonth: boolean }[][];
  start: string;
  end: string;
  prev: string;
  next: string;
};

/** "2026-11" from a valid month string, else the month containing `today`. */
export function parseMonth(value: string | null | undefined, today: string): string {
  if (value && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
    const year = Number(value.slice(0, 4));
    if (year >= 2000 && year <= 2100) return value;
  }
  return today.slice(0, 7);
}

function shiftMonth(month: string, by: number): string {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + by);
  return isoDay(d).slice(0, 7);
}

/** The month grid: every Monday-to-Sunday week that touches the month. */
export function monthGrid(month: string): MonthGrid {
  const first = new Date(`${month}-01T00:00:00Z`);
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
  const gridStart = new Date(first.getTime() - ((first.getUTCDay() + 6) % 7) * DAY);
  const gridEnd = new Date(last.getTime() + ((7 - last.getUTCDay()) % 7) * DAY);
  const weeks: MonthGrid["weeks"] = [];
  for (let t = gridStart.getTime(); t <= gridEnd.getTime(); t += 7 * DAY) {
    weeks.push(
      Array.from({ length: 7 }, (_, i) => {
        const day = isoDay(new Date(t + i * DAY));
        return { day, inMonth: day.slice(0, 7) === month };
      }),
    );
  }
  return { month, weeks, start: isoDay(gridStart), end: isoDay(gridEnd), prev: shiftMonth(month, -1), next: shiftMonth(month, 1) };
}

/** The week view's range (Monday to Sunday containing `date`, else today's week). */
export function calendarWeek(date: string | null | undefined, today: string): Week {
  return weekOf(date, today);
}

/** Group tasks by due date, keeping their order. Tasks without a date are left out. */
export function groupByDay<T extends { dueDate: string | null }>(tasks: T[]): Map<string, T[]> {
  const byDay = new Map<string, T[]>();
  for (const t of tasks) {
    if (!t.dueDate) continue;
    const list = byDay.get(t.dueDate);
    if (list) list.push(t);
    else byDay.set(t.dueDate, [t]);
  }
  return byDay;
}

/** The tasks shown in a day cell and how many more there are. */
export function splitDay<T>(tasks: T[], limit = CALENDAR_DAY_LIMIT): { shown: T[]; more: number } {
  if (tasks.length <= limit) return { shown: tasks, more: 0 };
  // Keep room for the "+N more" line: show limit - 1, then the count.
  return { shown: tasks.slice(0, limit - 1), more: tasks.length - (limit - 1) };
}

const monthFmt = new Intl.DateTimeFormat("en", { month: "long", year: "numeric", timeZone: "UTC" });
const weekdayFmt = new Intl.DateTimeFormat("en", { weekday: "short", timeZone: "UTC" });

export function monthLabel(month: string): string {
  return monthFmt.format(new Date(`${month}-01T00:00:00Z`));
}

/** "Mon" … "Sun", for the grid header. */
export const WEEKDAYS = Array.from({ length: 7 }, (_, i) => weekdayFmt.format(new Date(Date.UTC(2026, 10, 16 + i))));

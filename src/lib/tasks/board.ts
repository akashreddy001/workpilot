// Pure helpers for the task board and "My week" (no database, no framework),
// unit tested. Dates are YYYY-MM-DD in UTC, like task due dates.

import type { TaskStatus } from "@/lib/dashboard/logic";

/** Board columns, left to right. Cancelled tasks are left off the board. */
export const BOARD_COLUMNS = ["todo", "in_progress", "in_review", "done"] as const satisfies readonly TaskStatus[];
export type BoardStatus = (typeof BOARD_COLUMNS)[number];
/** Cards loaded per column; the column shows how many more exist. */
export const BOARD_COLUMN_LIMIT = 50;

export function isBoardStatus(s: string): s is BoardStatus {
  return (BOARD_COLUMNS as readonly string[]).includes(s);
}

/** The column to the left (-1) or right (+1), or null at the edge. */
export function neighbourColumn(status: TaskStatus, dir: -1 | 1): BoardStatus | null {
  const i = (BOARD_COLUMNS as readonly string[]).indexOf(status);
  if (i < 0) return null;
  return BOARD_COLUMNS[i + dir] ?? null;
}

// ---------- Weeks (Monday to Sunday, UTC) ----------

const DAY = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

function parseIsoDate(s: string | null | undefined): Date | null {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || isoDay(d) !== s ? null : d;
}

export type Week = { start: string; end: string; days: string[]; prev: string; next: string };

/** The Monday-to-Sunday week containing `date` (YYYY-MM-DD); falls back to `today` if invalid. */
export function weekOf(date: string | null | undefined, today: string): Week {
  const d = parseIsoDate(date) ?? parseIsoDate(today)!;
  const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY);
  const days = Array.from({ length: 7 }, (_, i) => isoDay(new Date(monday.getTime() + i * DAY)));
  return {
    start: days[0],
    end: days[6],
    days,
    prev: isoDay(new Date(monday.getTime() - 7 * DAY)),
    next: isoDay(new Date(monday.getTime() + 7 * DAY)),
  };
}

const dayFmt = new Intl.DateTimeFormat("en", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
const rangeFmt = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });

export function dayLabel(day: string): string {
  return dayFmt.format(new Date(`${day}T00:00:00Z`));
}

export function weekLabel(w: Week): string {
  const year = w.end.slice(0, 4);
  return `${rangeFmt.format(new Date(`${w.start}T00:00:00Z`))} – ${rangeFmt.format(new Date(`${w.end}T00:00:00Z`))}, ${year}`;
}

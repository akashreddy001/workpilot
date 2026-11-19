// Reports: filters and pure calculations (no database, no framework), unit tested.

import { z } from "zod";

// ---------- Filters (from the URL, so a report can be bookmarked) ----------

export const REPORT_PERIODS = { "4w": 4, "8w": 8, "12w": 12, "26w": 26 } as const;
export type ReportPeriod = keyof typeof REPORT_PERIODS;
export const PERIOD_LABEL: Record<ReportPeriod, string> = {
  "4w": "Last 4 weeks",
  "8w": "Last 8 weeks",
  "12w": "Last 12 weeks",
  "26w": "Last 6 months",
};

const id = z.string().uuid();

/** Anything unexpected falls back to "no filter" rather than an error page. */
export const reportQuerySchema = z.object({
  project: id.optional().catch(undefined),
  department: id.optional().catch(undefined),
  period: z.enum(["4w", "8w", "12w", "26w"]).catch("8w"),
});
export type ReportQuery = z.infer<typeof reportQuerySchema>;

type SearchParams = Record<string, string | string[] | undefined>;

export function parseReportQuery(params: SearchParams): ReportQuery {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
  return reportQuerySchema.parse({ project: one(params.project), department: one(params.department), period: one(params.period) });
}

/** The query string for a report with these filters (defaults left out). */
export function reportSearch(q: ReportQuery): string {
  const p = new URLSearchParams();
  if (q.project) p.set("project", q.project);
  if (q.department) p.set("department", q.department);
  if (q.period !== "8w") p.set("period", q.period);
  const s = p.toString();
  return s ? `?${s}` : "";
}

// ---------- Weeks (UTC; due dates and "My week" use UTC too) ----------

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The Monday of the week containing `date` (YYYY-MM-DD). */
export function mondayOf(date: string): string {
  const ms = Date.parse(`${date}T00:00:00Z`);
  const dow = (new Date(ms).getUTCDay() + 6) % 7; // Monday = 0
  return iso(ms - dow * DAY);
}

/** Mondays of the last `weeks` weeks, oldest first; the last one is this week. */
export function weekStarts(today: string, weeks: number): string[] {
  const thisMonday = Date.parse(`${mondayOf(today)}T00:00:00Z`);
  return Array.from({ length: weeks }, (_, i) => iso(thisMonday - (weeks - 1 - i) * 7 * DAY));
}

/** First day counted in a period: the Monday `weeks - 1` weeks before this week's. */
export function periodStart(today: string, period: ReportPeriod): string {
  return weekStarts(today, REPORT_PERIODS[period])[0];
}

/** `today` plus `days` (YYYY-MM-DD). */
export function addDays(date: string, days: number): string {
  return iso(Date.parse(`${date}T00:00:00Z`) + days * DAY);
}

export type WeekCount = { week: string; count: number };

/** One entry per week in `starts`, with 0 for weeks that had nothing. */
export function fillWeeks(starts: string[], rows: WeekCount[]): WeekCount[] {
  const byWeek = new Map(rows.map((r) => [r.week, r.count]));
  return starts.map((week) => ({ week, count: byWeek.get(week) ?? 0 }));
}

const SHORT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
/** "Nov 3" */
export function weekLabel(week: string): string {
  return SHORT.format(new Date(`${week}T00:00:00Z`));
}

// ---------- Chart scale ----------

/** A round axis maximum at or above `max` (1, 2, 5 x 10^n; at least 4 so small counts still have ticks). */
export function niceMax(max: number): number {
  if (max <= 4) return 4;
  const pow = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * pow >= max) return m * pow;
  return 10 * pow;
}

/** Evenly spaced ticks from 0 to `top` (inclusive), `count` intervals. */
export function ticks(top: number, count = 4): number[] {
  return Array.from({ length: count + 1 }, (_, i) => Math.round((top / count) * i * 100) / 100);
}

/** Percentage (0-100, whole number) of `part` in `whole`; 0 when there's nothing. */
export function percent(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

// ---------- Workload ----------

export type WorkloadReportRow = {
  userId: string;
  name: string;
  role: "owner" | "admin" | "manager" | "member";
  department: string | null;
  open: number;
  overdue: number;
  dueThisWeek: number;
  completed: number;
};

export const WORKLOAD_CSV_HEADERS = ["Name", "Role", "Department", "Open", "Overdue", "Due in the next 7 days", "Completed in period"];

export function workloadCsvRows(rows: WorkloadReportRow[], roleLabel: Record<WorkloadReportRow["role"], string>): unknown[][] {
  return rows.map((r) => [r.name, roleLabel[r.role], r.department, r.open, r.overdue, r.dueThisWeek, r.completed]);
}

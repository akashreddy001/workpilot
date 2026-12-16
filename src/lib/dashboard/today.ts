// Pure helpers for the Today page (no database, no framework), unit tested.

import { daysUntil, isOpen, type TaskPriority, type TaskStatus } from "./logic";

export type TodayTask = {
  id: string;
  key: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: string | null;
  projectId: string;
  projectName: string;
  assigneeId: string | null;
  assigneeName: string | null;
  items: number;
  itemsDone: number;
  comments: number;
  /** The latest review asked for changes and it hasn't been resubmitted. */
  sentBack: { by: string | null; note: string | null } | null;
  /** Assigned to the person looking, and they haven't opened it yet. */
  isNew: boolean;
};

/** A list and how many there are in all (the list may be cut short). */
export type TaskGroup = { tasks: TodayTask[]; total: number };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export function isIsoDay(v: unknown): v is string {
  return typeof v === "string" && DATE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && addDays(v, 0) === v;
}

export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The Monday of that day's week. */
export function mondayOf(iso: string): string {
  return addDays(iso, -((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7));
}

export const formatDay = (iso: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...options });

const shortDay = (iso: string) => formatDay(iso, { month: "short", day: "numeric" });

// ---------- Your own work, by urgency ----------

export const URGENCY_GROUPS = ["Overdue", "Due today", "High priority, due soon", "This week", "Later", "Submitted for review"] as const;

/** Which of URGENCY_GROUPS an open task belongs to. */
export function urgency(t: Pick<TodayTask, "status" | "dueDate" | "priority">, today: string): number {
  if (t.status === "in_review") return 5;
  if (!t.dueDate) return 4;
  const d = daysUntil(t.dueDate, today);
  if (d < 0) return 0;
  if (d === 0) return 1;
  if ((t.priority === "high" || t.priority === "urgent") && d <= 3) return 2;
  return d <= 6 ? 3 : 4;
}

export function byUrgency(today: string) {
  return (a: TodayTask, b: TodayTask) =>
    urgency(a, today) - urgency(b, today) || (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999");
}

// ---------- Due dates as small marks ----------

export type DueMark = { state: "late" | "today" | "upcoming" | "review" | "done"; text: string; /** Spoken and shown on hover. */ full: string };

/** "Overdue · 3d", "Due today", "Tomorrow", "Friday", "Dec 24", "Awaiting review". Null: nothing to say. */
export function dueMark(t: Pick<TodayTask, "status" | "dueDate">, today: string): DueMark | null {
  if (t.status === "done") return { state: "done", text: "Done", full: "Done" };
  if (t.status === "in_review") return { state: "review", text: "Awaiting review", full: "Awaiting review" };
  if (!t.dueDate || !isOpen(t.status)) return null;
  const d = daysUntil(t.dueDate, today);
  const date = formatDay(t.dueDate, { weekday: "short", month: "short", day: "numeric" });
  if (d < 0) {
    const n = -d;
    const short = n < 7 ? `${n}d` : n < 60 ? `${Math.round(n / 7)}w` : `${Math.round(n / 30)}mo`;
    const long = n < 14 ? `${n} ${n === 1 ? "day" : "days"}` : `${Math.round(n / 7)} weeks`;
    return { state: "late", text: `Overdue · ${short}`, full: `Overdue by ${long}, was due ${date}` };
  }
  if (d === 0) return { state: "today", text: "Due today", full: "Due today" };
  const text = d === 1 ? "Tomorrow" : d < 7 ? formatDay(t.dueDate, { weekday: "long" }) : shortDay(t.dueDate);
  return { state: "upcoming", text, full: `Due ${date}` };
}

// ---------- Week calendar ----------

export type DayCount = { day: string; open: number; /** At least one isn't waiting for review. */ active: boolean };
export type DayGroup = { label: string; late?: boolean; tasks: TodayTask[] };

export function weekDays(monday: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** "Dec 14 – 20", "Dec 28 – Jan 3". */
export function weekRange(monday: string): string {
  const sunday = addDays(monday, 6);
  const sameMonth = monday.slice(0, 7) === sunday.slice(0, 7);
  return `${shortDay(monday)} – ${sameMonth ? formatDay(sunday, { day: "numeric" }) : shortDay(sunday)}`;
}

/** Everything to finish by `day`, grouped; plus what's with a reviewer and what was due that day and is done. */
export function dayGroups(tasks: TodayTask[], day: string, today: string): DayGroup[] {
  const due = tasks.filter((t): t is TodayTask & { dueDate: string } => !!t.dueDate && t.dueDate <= day);
  const active = due.filter((t) => t.status === "todo" || t.status === "in_progress");
  const groups: DayGroup[] = [{ label: "Overdue", late: true, tasks: active.filter((t) => t.dueDate < today) }];
  if (day >= today) groups.push({ label: "Due today", tasks: active.filter((t) => t.dueDate === today) });
  if (day > today) {
    groups.push({ label: "Due before then", tasks: active.filter((t) => t.dueDate > today && t.dueDate < day) });
    groups.push({ label: `Due ${formatDay(day, { weekday: "short", month: "short", day: "numeric" })}`, tasks: active.filter((t) => t.dueDate === day) });
  }
  groups.push({ label: "In review", tasks: due.filter((t) => t.status === "in_review") });
  groups.push({ label: "Completed", tasks: due.filter((t) => t.status === "done" && t.dueDate === day) });
  return groups.filter((g) => g.tasks.length > 0).map((g) => ({ ...g, tasks: [...g.tasks].sort(byUrgency(today)) }));
}

/** "Today", "Tomorrow", "Yesterday" or the weekday. */
export function relativeDay(day: string, today: string): string {
  const d = daysUntil(day, today);
  return d === 0 ? "Today" : d === 1 ? "Tomorrow" : d === -1 ? "Yesterday" : formatDay(day, { weekday: "long" });
}

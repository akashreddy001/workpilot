// Pure dashboard helpers (no database, no framework), unit tested.

import type { Role } from "@/lib/auth/permissions";

export type DashboardVariant = "admin" | "manager" | "employee";

/** Owners and admins share the workspace-wide dashboard. */
export function dashboardVariant(role: Role): DashboardVariant {
  if (role === "owner" || role === "admin") return "admin";
  if (role === "manager") return "manager";
  return "employee";
}

export type TaskStatus = "todo" | "in_progress" | "in_review" | "done" | "cancelled";
export type TaskPriority = "low" | "medium" | "high" | "urgent";

export const OPEN_STATUSES: TaskStatus[] = ["todo", "in_progress", "in_review"];

export function isOpen(status: TaskStatus): boolean {
  return OPEN_STATUSES.includes(status);
}

/** Today's date as YYYY-MM-DD in UTC (due dates are calendar dates). */
export function todayIso(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Days from `today` to `due` (both YYYY-MM-DD). Negative = overdue. */
export function daysUntil(due: string, today: string): number {
  const ms = Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

export type DueState = "overdue" | "today" | "soon" | "later" | "none";

/** How urgent a due date is for an open item. Done/cancelled items are never overdue. */
export function dueState(
  due: string | null,
  today: string,
  open = true,
  soonDays = 7,
): DueState {
  if (!due || !open) return "none";
  const d = daysUntil(due, today);
  if (d < 0) return "overdue";
  if (d === 0) return "today";
  if (d <= soonDays) return "soon";
  return "later";
}

/** Human label for a due date relative to today. */
export function dueLabel(due: string | null, today: string): string {
  if (!due) return "No due date";
  const d = daysUntil(due, today);
  if (d === 0) return "Due today";
  if (d === 1) return "Due tomorrow";
  if (d === -1) return "1 day overdue";
  if (d < 0) return `${-d} days overdue`;
  if (d <= 7) return `Due in ${d} days`;
  return `Due ${new Date(`${due}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`;
}

/** Completion percentage, ignoring cancelled tasks. 0 when there's nothing to do. */
export function progressPercent(done: number, total: number, cancelled = 0): number {
  const counted = total - cancelled;
  if (counted <= 0) return 0;
  return Math.round((Math.min(done, counted) / counted) * 100);
}

export const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
  cancelled: "Cancelled",
};

export const PRIORITY_LABEL: Record<TaskPriority, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  urgent: "Urgent",
};

/** Short relative time, e.g. "just now", "5m ago", "3h ago", "2d ago", "Nov 3". */
export function timeAgo(then: Date, now: Date = new Date()): string {
  const s = Math.max(0, Math.round((now.getTime() - then.getTime()) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  return then.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** First name for greetings, falling back to the email's local part. */
export function firstName(name: string | null | undefined, email?: string | null): string {
  const n = name?.trim();
  if (n) return n.split(/\s+/)[0];
  const local = email?.split("@")[0];
  return local || "there";
}

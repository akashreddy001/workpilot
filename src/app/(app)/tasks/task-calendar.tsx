import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";

import { PriorityIcon } from "@/components/app/work-items";
import { Card, EmptyState } from "@/components/ui/display";
import { cn } from "@/lib/cn";
import { PRIORITY_LABEL, STATUS_LABEL, isOpen, type TaskStatus } from "@/lib/dashboard/logic";
import { dayLabel, weekLabel, type Week } from "@/lib/tasks/board";
import { WEEKDAYS, groupByDay, monthLabel, splitDay, type CalendarMode, type MonthGrid } from "@/lib/tasks/calendar";
import type { TaskListItem } from "@/lib/tasks/queries";

const STATUS_DOT: Record<TaskStatus, string> = {
  todo: "bg-line-strong",
  in_progress: "bg-info",
  in_review: "bg-accent",
  done: "bg-success",
  cancelled: "bg-subtle",
};

type Props = {
  mode: CalendarMode;
  grid: MonthGrid | null;
  week: Week | null;
  rows: TaskListItem[];
  capped: boolean;
  today: string;
  /** Builds a /tasks link keeping the current filters. */
  links: { prev: string; next: string; today: string; month: string; week: string; weekOf: (day: string) => string };
};

/** Status, priority, overdue and assignee, read after the visible title (screen readers and the tooltip). */
function details(t: TaskListItem, today: string): string {
  const parts = [STATUS_LABEL[t.status], `${PRIORITY_LABEL[t.priority]} priority`];
  if (isOpen(t.status) && t.dueDate && t.dueDate < today) parts.push("overdue");
  parts.push(t.assigneeName ? `assigned to ${t.assigneeName}` : "unassigned");
  return parts.join(", ");
}

/** One task in a day: a link to the task, coloured by status; red when overdue, dimmed when finished. */
function Chip({ t, today, wrap = false }: { t: TaskListItem; today: string; wrap?: boolean }) {
  const overdue = isOpen(t.status) && t.dueDate !== null && t.dueDate < today;
  const finished = !isOpen(t.status);
  return (
    <li>
      <Link
        href={`/tasks/${t.id}`}
        title={`${t.projectKey}-${t.number} ${t.title}, ${details(t, today)}`}
        className={cn(
          "flex min-w-0 gap-1.5 rounded-md px-1.5 py-1 text-xs hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
          // Overdue: a red outline on a red tint; the text keeps full contrast.
          overdue ? "bg-danger-soft text-fg ring-1 ring-inset ring-danger/60" : "bg-surface-2 text-fg",
          finished && "text-muted line-through decoration-1",
          wrap ? "flex-wrap items-center gap-y-0.5" : "items-center",
        )}
      >
        <span className={cn("size-2 shrink-0 rounded-full", STATUS_DOT[t.status])} aria-hidden />
        <span className="shrink-0 font-mono text-[11px]">
          {t.projectKey}-{t.number}
        </span>
        {/* Week view has room: titles wrap instead of being cut off. */}
        {" "}
        <span className={cn("min-w-0", wrap ? "basis-full wrap-break-word" : "truncate")}>{t.title}</span>
        {/* Extra details for screen readers, after the visible text, so the
            link's name starts with what's on screen (WCAG 2.5.3). */}
        <span className="sr-only">, {details(t, today)}</span>
      </Link>
    </li>
  );
}

function Legend() {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-label="Status colours">
      {(["todo", "in_progress", "in_review", "done"] as const).map((s) => (
        <li key={s} className="inline-flex items-center gap-1.5">
          <span className={cn("size-2 rounded-full", STATUS_DOT[s])} aria-hidden /> {STATUS_LABEL[s]}
        </li>
      ))}
      <li className="inline-flex items-center gap-1.5">
        <span className="h-3 w-4 rounded bg-danger-soft ring-1 ring-inset ring-danger/60" aria-hidden /> Overdue
      </li>
    </ul>
  );
}

export function TaskCalendar({ mode, grid, week, rows, capped, today, links }: Props) {
  const byDay = groupByDay(rows);
  const title = mode === "month" && grid ? monthLabel(grid.month) : week ? weekLabel(week) : "";
  const days = mode === "month" && grid ? grid.weeks.flat() : (week?.days ?? []).map((day) => ({ day, inMonth: true }));
  const agendaDays = days.filter((d) => d.inMonth && byDay.has(d.day));
  const navLabel = mode === "month" ? "month" : "week";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <Link href={links.prev} className="inline-flex size-8 items-center justify-center rounded-lg text-muted ring-1 ring-line hover:bg-surface-hover hover:text-fg" aria-label={`Previous ${navLabel}`}>
            <ChevronLeft className="size-4" aria-hidden />
          </Link>
          <Link href={links.today} className="rounded-lg px-3 py-1.5 text-sm font-medium ring-1 ring-line hover:bg-surface-hover">
            Today
          </Link>
          <Link href={links.next} className="inline-flex size-8 items-center justify-center rounded-lg text-muted ring-1 ring-line hover:bg-surface-hover hover:text-fg" aria-label={`Next ${navLabel}`}>
            <ChevronRight className="size-4" aria-hidden />
          </Link>
        </div>
        <h2 className="text-base font-semibold" aria-live="polite">{title}</h2>
        <div className="ml-auto flex rounded-lg bg-surface-2 p-0.5 ring-1 ring-line" role="group" aria-label="Calendar range">
          {(["month", "week"] as const).map((m) => (
            <Link
              key={m}
              href={m === "month" ? links.month : links.week}
              aria-current={mode === m ? "page" : undefined}
              className={cn(
                "rounded-md px-2.5 py-1 text-sm font-medium",
                mode === m ? "bg-surface text-fg shadow-sm ring-1 ring-line" : "text-muted hover:text-fg",
              )}
            >
              {m === "month" ? "Month" : "Week"}
            </Link>
          ))}
        </div>
      </div>

      {capped && (
        <p role="status" className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
          Showing the first 1,000 tasks in this range. Use the filters to narrow it down.
        </p>
      )}

      {/* Wider screens: the grid. */}
      <Card className="hidden overflow-hidden sm:block">
        <div className="grid grid-cols-7 border-b border-line bg-surface-2 text-xs font-medium text-muted" aria-hidden>
          {WEEKDAYS.map((d) => (
            <div key={d} className="px-2 py-1.5">{d}</div>
          ))}
        </div>
        <ol className="grid grid-cols-7" aria-label={title}>
          {days.map(({ day, inMonth }) => {
            const list = byDay.get(day) ?? [];
            const { shown, more } = mode === "month" ? splitDay(list) : { shown: list, more: 0 };
            const isToday = day === today;
            return (
              <li
                key={day}
                aria-label={`${dayLabel(day)}${isToday ? ", today" : ""}: ${list.length} ${list.length === 1 ? "task" : "tasks"}`}
                className={cn(
                  "min-w-0 border-b border-r border-line p-1.5 [&:nth-child(7n)]:border-r-0",
                  mode === "month" ? "min-h-28" : "min-h-72",
                  !inMonth && "bg-surface-2/50",
                )}
              >
                <p className={cn("mb-1 flex items-center px-0.5 text-xs", inMonth ? "text-fg" : "text-subtle")}>
                  <span
                    className={cn(
                      "inline-flex size-6 items-center justify-center rounded-full tabular-nums",
                      isToday && "bg-accent-solid font-semibold text-accent-fg",
                    )}
                  >
                    {Number(day.slice(8))}
                  </span>
                  {mode === "week" && <span className="ml-1 text-muted">{dayLabel(day).split(",")[0]}</span>}
                </p>
                {shown.length > 0 && (
                  <ul className="space-y-1">
                    {shown.map((t) => (
                      <Chip key={t.id} t={t} today={today} wrap={mode === "week"} />
                    ))}
                  </ul>
                )}
                {more > 0 && (
                  <Link href={links.weekOf(day)} className="mt-1 block px-1.5 text-xs font-medium text-accent hover:underline">
                    +{more} more
                  </Link>
                )}
              </li>
            );
          })}
        </ol>
      </Card>

      {/* Phones: an agenda, one day after another. */}
      <div className="sm:hidden">
        {agendaDays.length === 0 ? (
          <Card>
            <EmptyState icon={CalendarDays} title={`No tasks due this ${navLabel}`} description="Try another range or change the filters." />
          </Card>
        ) : (
          <ol className="space-y-3" aria-label={title}>
            {agendaDays.map(({ day }) => (
              <li key={day}>
                <Card className="overflow-hidden">
                  <h3 className={cn("border-b border-line px-4 py-2 text-sm font-medium", day === today && "text-accent")}>
                    {dayLabel(day)}
                    {day === today && " · Today"}
                  </h3>
                  <ul className="divide-y divide-line">
                    {byDay.get(day)!.map((t) => {
                      const overdue = isOpen(t.status) && t.dueDate! < today;
                      return (
                        <li key={t.id} className="relative flex items-center gap-3 px-4 py-2.5">
                          <PriorityIcon priority={t.priority} />
                          <div className="min-w-0 flex-1">
                            <Link
                              href={`/tasks/${t.id}`}
                              className={cn(
                                "block truncate text-sm font-medium after:absolute after:inset-0",
                                !isOpen(t.status) && "text-muted line-through",
                              )}
                            >
                              {t.title}
                              <span className="sr-only">, {t.projectKey}-{t.number}, {details(t, today)}</span>
                            </Link>
                            <p className="mt-0.5 flex items-center gap-2 text-xs text-muted">
                              <span className={cn("size-2 rounded-full", STATUS_DOT[t.status])} aria-hidden />
                              <span className="font-mono">{t.projectKey}-{t.number}</span>
                              <span>{STATUS_LABEL[t.status]}</span>
                              {overdue && <span className="font-medium text-danger">Overdue</span>}
                            </p>
                          </div>
                          <span className="shrink-0 truncate text-xs text-muted">{t.assigneeName ?? "Unassigned"}</span>
                        </li>
                      );
                    })}
                  </ul>
                </Card>
              </li>
            ))}
          </ol>
        )}
      </div>

      <Legend />
    </div>
  );
}

import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CalendarClock,
  ChevronsUp,
  ListChecks,
  Minus,
} from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { Avatar, Badge, type Tone } from "@/components/ui/display";
import { checklistBadge } from "@/lib/checklists/logic";
import { cn } from "@/lib/cn";
import {
  PRIORITY_LABEL,
  STATUS_LABEL,
  dueLabel,
  dueState,
  progressPercent,
  timeAgo,
  type TaskPriority,
  type TaskStatus,
} from "@/lib/dashboard/logic";
import type {
  ProjectHealth,
  RecentComment,
  Workload,
} from "@/lib/dashboard/queries";

import { ROLE_LABEL } from "./nav";

// ---------- Small pieces ----------

const STATUS_TONE: Record<TaskStatus, Tone> = {
  todo: "neutral",
  in_progress: "info",
  in_review: "accent",
  done: "success",
  cancelled: "neutral",
};

export function StatusBadge({ status }: { status: TaskStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>;
}

const PRIORITY_ICON = { urgent: ChevronsUp, high: ArrowUp, medium: Minus, low: ArrowDown };
const PRIORITY_CLASS: Record<TaskPriority, string> = {
  urgent: "text-danger",
  high: "text-warning",
  medium: "text-muted",
  low: "text-subtle",
};

export function PriorityIcon({ priority }: { priority: TaskPriority }) {
  const Icon = PRIORITY_ICON[priority];
  return (
    <span
      title={`${PRIORITY_LABEL[priority]} priority`}
      className={cn("inline-flex shrink-0", PRIORITY_CLASS[priority])}
    >
      <Icon className="size-4" aria-hidden />
      <span className="sr-only">{PRIORITY_LABEL[priority]} priority</span>
    </span>
  );
}

export function DueText({
  due,
  today,
  open = true,
  className,
}: {
  due: string | null;
  today: string;
  open?: boolean;
  className?: string;
}) {
  const state = dueState(due, today, open);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap text-xs",
        state === "overdue" && "font-medium text-danger",
        state === "today" && "font-medium text-warning",
        state === "soon" && "text-fg",
        (state === "later" || state === "none") && "text-muted",
        className,
      )}
    >
      {state === "overdue" ? (
        <AlertTriangle className="size-3.5" aria-hidden />
      ) : (
        <CalendarClock className="size-3.5" aria-hidden />
      )}
      {dueLabel(due, today, open)}
    </span>
  );
}

/** "3/5" with a checklist icon; green once everything is ticked. Nothing when there's no checklist. */
export function ChecklistBadge({ progress }: { progress?: { done: number; total: number } }) {
  const text = checklistBadge(progress);
  if (!text || !progress) return null;
  const complete = progress.done === progress.total;
  return (
    <span
      className={cn("inline-flex items-center gap-1 tabular-nums", complete ? "text-success" : "text-muted")}
      title={`Checklist: ${progress.done} of ${progress.total} done`}
    >
      <ListChecks className="size-3.5" aria-hidden />
      <span aria-hidden>{text}</span>
      <span className="sr-only">Checklist {progress.done} of {progress.total} done</span>
    </span>
  );
}

export function ProgressBar({ value, label }: { value: number; label: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
    >
      <div
        className={cn(
          "h-full rounded-full transition-[width] duration-500",
          value === 100 ? "bg-[var(--st-done)]" : "bg-accent-solid",
        )}
        style={{ width: `${value}%` }}
      />
    </div>
  );
}

/**
 * A list inside a card, with dividers. It's a CSS container, so rows adapt to
 * the card's width (via @md/@lg variants), not the window's: the same row
 * works in a wide main column and a narrow side column.
 */
export function ItemList({ children }: { children: ReactNode }) {
  return <ul className="@container mt-2 divide-y divide-line">{children}</ul>;
}

// ---------- Rows ----------

export function ProjectRow({ project, today }: { project: ProjectHealth; today: string }) {
  const pct = progressPercent(project.done, project.total, project.cancelled);
  return (
    <li className="ui-row px-5 py-4 last:rounded-b-[18px] sm:px-6">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-[15px] font-medium text-fg">
            {/* The link covers the whole row (after:inset-0) for a big click target. */}
            <Link
              href={`/projects/${project.id}`}
              className="truncate after:absolute after:inset-0 hover:underline focus-visible:outline-none focus-visible:after:ring-4 focus-visible:after:ring-[var(--ring)]"
            >
              {project.name}
            </Link>
            <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-muted">
              {project.key}
            </span>
            {project.status === "on_hold" && <Badge tone="warning">On hold</Badge>}
          </p>
          <p className="mt-0.5 text-xs text-muted">
            {project.ownerName ? `Owner: ${project.ownerName}` : "No owner"}
            {" · "}
            {project.total === 0 ? "No tasks yet" : `${project.done} of ${project.total - project.cancelled} done`}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {project.overdue > 0 && (
            <Badge tone="danger">
              <AlertTriangle aria-hidden />
              {project.overdue} overdue
            </Badge>
          )}
          <DueText due={project.dueDate} today={today} />
        </div>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <ProgressBar value={pct} label={`${project.name} progress`} />
        <span className="w-9 shrink-0 text-right text-xs font-medium tabular-nums text-muted">{pct}%</span>
      </div>
    </li>
  );
}

export function WorkloadRow({ person, max }: { person: Workload; max: number }) {
  const width = max > 0 ? Math.round((person.open / max) * 100) : 0;
  return (
    <li className="flex items-center gap-3 px-5 py-3">
      <Avatar name={person.name} seed={person.userId} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <p className="truncate text-sm font-medium text-fg">{person.name}</p>
          <span className="shrink-0 text-[11px] text-subtle">{ROLE_LABEL[person.role]}</span>
        </div>
        <div className="mt-1.5 flex items-center gap-2">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2" aria-hidden>
            <div className="h-full rounded-full bg-accent/70" style={{ width: `${width}%` }} />
          </div>
          <span className="shrink-0 text-xs tabular-nums text-muted">
            {person.open} open
            {person.overdue > 0 && <span className="font-medium text-danger"> · {person.overdue} late</span>}
          </span>
        </div>
      </div>
    </li>
  );
}

export function CommentRow({ comment }: { comment: RecentComment }) {
  const author = comment.authorName ?? "Former member";
  return (
    <li className="flex gap-3 px-5 py-3">
      <Avatar name={author} size="sm" className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted">
          <span className="font-medium text-fg">{author}</span> on{" "}
          <span className="font-mono">
            {comment.projectKey}-{comment.taskNumber}
          </span>{" "}
          <span className="text-subtle">· {timeAgo(comment.createdAt)}</span>
        </p>
        <p className="mt-1 line-clamp-2 text-sm text-fg">{comment.body}</p>
        <p className="mt-0.5 truncate text-xs text-muted">{comment.taskTitle}</p>
      </div>
    </li>
  );
}

// ---------- Status distribution ----------

const STATUS_BAR: { key: TaskStatus; className: string }[] = [
  { key: "todo", className: "bg-line-strong" },
  { key: "in_progress", className: "bg-info" },
  { key: "in_review", className: "bg-accent" },
  { key: "done", className: "bg-success" },
];

export function StatusDistribution({ byStatus }: { byStatus: Record<TaskStatus, number> }) {
  const total = STATUS_BAR.reduce((n, s) => n + byStatus[s.key], 0);
  return (
    <div className="px-5 py-4">
      <div
        className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-2"
        role="img"
        aria-label={STATUS_BAR.map((s) => `${STATUS_LABEL[s.key]}: ${byStatus[s.key]}`).join(", ")}
      >
        {total > 0 &&
          STATUS_BAR.map((s) =>
            byStatus[s.key] > 0 ? (
              <div
                key={s.key}
                className={cn("h-full transition-[width] duration-500", s.className)}
                style={{ width: `${(byStatus[s.key] / total) * 100}%` }}
              />
            ) : null,
          )}
      </div>
      {/* Always 2 columns: this card often sits in a narrow sidebar column. */}
      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3">
        {STATUS_BAR.map((s) => (
          <div key={s.key} className="flex items-center gap-2">
            <span className={cn("size-2.5 shrink-0 rounded-full", s.className)} aria-hidden />
            <dt className="text-xs text-muted">{STATUS_LABEL[s.key]}</dt>
            <dd className="ml-auto text-sm font-semibold tabular-nums text-fg">{byStatus[s.key]}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

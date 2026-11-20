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
  isOpen,
  progressPercent,
  timeAgo,
  type TaskPriority,
  type TaskStatus,
} from "@/lib/dashboard/logic";
import type {
  ProjectHealth,
  RecentComment,
  TaskSummary,
  Workload,
} from "@/lib/dashboard/queries";

import type { Label } from "@/lib/labels/logic";

import { LabelChips } from "./label-chip";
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
          value === 100 ? "bg-success" : "bg-accent",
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
  return <ul className="@container divide-y divide-line">{children}</ul>;
}

// ---------- Rows ----------

export function TaskRow({
  task,
  today,
  showAssignee = true,
  labels,
  checklist,
  leading,
}: {
  task: TaskSummary;
  today: string;
  showAssignee?: boolean;
  /** Optional (task list): the task's labels and checklist progress. */
  labels?: Label[];
  checklist?: { done: number; total: number };
  /** Optional control before the row (bulk edit's checkbox); sits above the row link. */
  leading?: ReactNode;
}) {
  return (
    <li className="relative flex items-center gap-3 px-5 py-3 transition-colors hover:bg-surface-hover/60">
      {leading}
      <PriorityIcon priority={task.priority} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-fg">
          {/* The link covers the whole row (after:inset-0) for a big click target. */}
          <Link
            href={`/tasks/${task.id}`}
            className="after:absolute after:inset-0 hover:underline focus-visible:outline-none focus-visible:after:ring-4 focus-visible:after:ring-[var(--ring)]"
          >
            {task.title}
          </Link>
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          <span className="font-mono">
            {task.projectKey}-{task.number}
          </span>
          <span aria-hidden className="hidden @md:inline">·</span>
          <span className="hidden truncate @md:inline">{task.projectName}</span>
          {/* Narrow cards: due date moves under the title. Visibility is set
              on a wrapper, because DueText itself is always inline-flex. */}
          <span className="@md:hidden">
            <DueText due={task.dueDate} today={today} open={isOpen(task.status)} />
          </span>
          <ChecklistBadge progress={checklist} />
          {labels && labels.length > 0 && <LabelChips labels={labels} />}
        </p>
      </div>
      <div className="hidden shrink-0 @lg:block">
        <StatusBadge status={task.status} />
      </div>
      <span className="hidden shrink-0 @md:inline-flex">
        <DueText due={task.dueDate} today={today} open={isOpen(task.status)} />
      </span>
      {showAssignee && (
        <span className="hidden shrink-0 @md:inline-flex" title={task.assigneeName ?? "Unassigned"}>
          {task.assigneeName ? (
            <Avatar name={task.assigneeName} size="sm" />
          ) : (
            <span className="inline-flex size-6 items-center justify-center rounded-full border border-dashed border-line-strong text-[10px] text-subtle">
              ?
            </span>
          )}
          <span className="sr-only">{task.assigneeName ?? "Unassigned"}</span>
        </span>
      )}
    </li>
  );
}

export function ProjectRow({ project, today }: { project: ProjectHealth; today: string }) {
  const pct = progressPercent(project.done, project.total, project.cancelled);
  return (
    <li className="relative px-5 py-4 transition-colors hover:bg-surface-hover/60">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-sm font-medium text-fg">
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

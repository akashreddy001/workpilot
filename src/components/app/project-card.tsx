import { AlertTriangle, ListChecks } from "lucide-react";
import Link from "next/link";

import { Avatar, Badge, type Tone } from "@/components/ui/display";
import { progressPercent } from "@/lib/dashboard/logic";
import type { ProjectListItem } from "@/lib/projects/queries";
import { PROJECT_STATUS_LABEL, type ProjectStatus } from "@/lib/projects/schemas";

import { DueText, ProgressBar } from "./work-items";

export const PROJECT_STATUS_TONE: Record<ProjectStatus, Tone> = {
  active: "info",
  on_hold: "warning",
  completed: "success",
  archived: "neutral",
};

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  return <Badge tone={PROJECT_STATUS_TONE[status]}>{PROJECT_STATUS_LABEL[status]}</Badge>;
}

export function ProjectCard({ project, today }: { project: ProjectListItem; today: string }) {
  const pct = progressPercent(project.done, project.total, project.cancelled);
  const open = project.status === "active" || project.status === "on_hold";
  return (
    <Link
      href={`/projects/${project.id}`}
      className="group flex h-full flex-col rounded-xl border border-line bg-surface p-5 shadow-sm transition-[border-color,box-shadow,transform] duration-150 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-md focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)]"
    >
      <div className="flex items-start justify-between gap-3">
        <span className="rounded-md bg-surface-2 px-2 py-0.5 font-mono text-xs font-medium text-muted">{project.key}</span>
        <ProjectStatusBadge status={project.status} />
      </div>
      <h2 className="mt-3 line-clamp-2 text-base font-semibold text-fg group-hover:text-accent">{project.name}</h2>
      <p className="mt-1 line-clamp-2 min-h-10 text-sm text-muted">{project.description ?? "No description"}</p>

      <div className="mt-4 flex items-center gap-3">
        <ProgressBar value={pct} label={`${project.name} progress`} />
        <span className="w-9 shrink-0 text-right text-xs font-medium tabular-nums text-muted">{pct}%</span>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-4 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5">
          <ListChecks className="size-3.5" aria-hidden />
          {project.open} open · {project.done} done
        </span>
        {project.overdue > 0 && (
          <span className="inline-flex items-center gap-1 font-medium text-danger">
            <AlertTriangle className="size-3.5" aria-hidden />
            {project.overdue} overdue
          </span>
        )}
        <DueText due={project.dueDate} today={today} open={open} className="ml-auto" />
      </div>
      <div className="mt-3 flex items-center gap-2 text-xs text-muted">
        {project.ownerName ? (
          <>
            <Avatar name={project.ownerName} seed={project.ownerId ?? undefined} size="sm" />
            <span className="truncate">{project.ownerName}</span>
          </>
        ) : (
          <span className="text-subtle">No owner</span>
        )}
      </div>
    </Link>
  );
}

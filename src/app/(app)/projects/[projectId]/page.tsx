import { ArrowLeft, CalendarDays, CalendarRange, ListChecks, Pencil, UserRound } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { ActivityTimeline } from "@/components/app/activity-timeline";
import { ProjectStatusBadge } from "@/components/app/project-card";
import { DueText, ItemList, ProgressBar, StatusDistribution, TaskRow } from "@/components/app/work-items";
import { ButtonLink } from "@/components/ui/button";
import { Avatar, Card, CardHeader, EmptyState, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { listActivity } from "@/lib/activity/queries";
import { canCreateTask, canUpdateProject, isManager } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { dueState, progressPercent, todayIso } from "@/lib/dashboard/logic";
import { uuid } from "@/lib/people/schemas";
import { getProject, listActiveMemberOptions, listProjectTasks } from "@/lib/projects/queries";

import { NewTask } from "./new-task";

export const metadata: Metadata = { title: "Project · WorkPilot" };

const fmt = (d: string | null) =>
  d ? new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "Not set";

async function ProjectView({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  if (!uuid.safeParse(projectId).success) notFound();
  const { user, actor, workspace } = await requireActiveWorkspace();
  const today = todayIso();

  const data = await withRls(user, async (tx) => {
    const project = await getProject(tx, workspace.id, projectId, today);
    if (!project) return null;
    const [tasks, members, activity] = await Promise.all([
      listProjectTasks(tx, workspace.id, projectId),
      // Managers can assign anyone active; employees only themselves.
      isManager(actor) ? listActiveMemberOptions(tx, workspace.id) : Promise.resolve([]),
      listActivity(tx, workspace.id, { kind: "project", projectId }),
    ]);
    return { project, tasks, members, activity };
  });
  if (!data) notFound();
  const { project, tasks, members, activity } = data;
  const assigneeOptions = isManager(actor) ? members : [{ userId: user.id, name: "Me" }];
  const pct = progressPercent(project.done, project.total, project.cancelled);
  const open = project.status === "active" || project.status === "on_hold";

  return (
    <div className="space-y-6">
      <Link href="/projects" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" aria-hidden /> Projects
      </Link>

      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-surface-2 px-2 py-0.5 font-mono text-xs font-medium text-muted">{project.key}</span>
            <ProjectStatusBadge status={project.status} />
          </div>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-fg">{project.name}</h1>
          {project.description && (
            <p className="mt-2 max-w-3xl whitespace-pre-line text-sm text-muted">{project.description}</p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {canUpdateProject(actor) && (
            <ButtonLink href={`/projects/${project.id}/edit`} variant="secondary">
              <Pencil aria-hidden /> Edit project
            </ButtonLink>
          )}
          {canCreateTask(actor) && (
            <NewTask projectId={project.id} projectKey={project.key} assigneeOptions={assigneeOptions} />
          )}
        </div>
      </div>

      <Card>
        <dl className="grid gap-px overflow-hidden rounded-xl bg-line sm:grid-cols-2 xl:grid-cols-4">
          {[
            {
              icon: UserRound,
              label: "Owner",
              value: project.ownerName ? (
                <span className="flex items-center gap-2">
                  <Avatar name={project.ownerName} seed={project.ownerId ?? undefined} size="sm" />
                  {project.ownerId ? (
                    <Link href={`/people/${project.ownerId}`} className="truncate hover:underline">{project.ownerName}</Link>
                  ) : project.ownerName}
                </span>
              ) : (
                <span className="text-subtle">No owner</span>
              ),
            },
            { icon: CalendarRange, label: "Start date", value: fmt(project.startDate) },
            {
              icon: CalendarDays,
              label: "Due date",
              value: (
                <span className="flex flex-wrap items-center gap-2">
                  {fmt(project.dueDate)}
                  {/* Relative label only when it adds something (overdue, today, this week). */}
                  {["overdue", "today", "soon"].includes(dueState(project.dueDate, today, open)) && (
                    <DueText due={project.dueDate} today={today} open={open} />
                  )}
                </span>
              ),
            },
            {
              icon: ListChecks,
              label: "Progress",
              value: (
                <span className="flex items-center gap-3">
                  <ProgressBar value={pct} label={`${project.name} progress`} />
                  <span className="shrink-0 tabular-nums">{pct}%</span>
                </span>
              ),
            },
          ].map(({ icon: Icon, label, value }) => (
            <div key={label} className="bg-surface p-5">
              <dt className="flex items-center gap-1.5 text-xs font-medium text-muted">
                <Icon className="size-3.5" aria-hidden /> {label}
              </dt>
              <dd className="mt-2 text-sm font-medium text-fg">{value}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title="Tasks"
            description={`${project.open} open · ${project.done} done${project.overdue > 0 ? ` · ${project.overdue} overdue` : ""}`}
          />
          {tasks.length === 0 ? (
            <EmptyState icon={ListChecks} title="No tasks yet" description="Use “New task” to add the first one." className="py-10" />
          ) : (
            <ItemList>
              {tasks.map((t) => (
                <TaskRow key={t.id} task={t} today={today} />
              ))}
            </ItemList>
          )}
        </Card>
        <Card className="self-start">
          <CardHeader title="Tasks by status" description={`${project.total} in total`} />
          <StatusDistribution byStatus={project.byStatus} />
        </Card>
        <Card className="xl:col-span-2">
          <CardHeader title="Activity" description="Changes to this project and its tasks." />
          <div className="p-5 sm:p-6">
            <ActivityTimeline scope={{ kind: "project", projectId }} initial={activity} linkEntries />
          </div>
        </Card>
      </div>
    </div>
  );
}

export default function ProjectPage(props: PageProps<"/projects/[projectId]">) {
  return (
    <Suspense
      fallback={
        <div className="space-y-6">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-10 w-80" />
          <Skeleton className="h-28 rounded-xl" />
          <Skeleton className="h-80 rounded-xl" />
        </div>
      }
    >
      <ProjectView params={props.params} />
    </Suspense>
  );
}

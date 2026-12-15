import { ChevronLeft } from "lucide-react";
import type { Metadata } from "next";
import { sql } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { ActivityTimeline } from "@/components/app/activity-timeline";
import { NewTaskButton } from "@/components/app/launcher";
import { Avatar, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { listActivity } from "@/lib/activity/queries";
import { canCreateTask, canManageProjectAccess, canUpdateProject, hasRole } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { progressPercent, todayIso } from "@/lib/dashboard/logic";
import { formatDay } from "@/lib/dashboard/today";
import { uuid } from "@/lib/people/schemas";
import { listManagerOptions, listProjectAccess } from "@/lib/projects/access";
import { listProjectWork, projectCardExtras } from "@/lib/projects/board";
import { getProject } from "@/lib/projects/queries";
import { PROJECT_STATUS_LABEL } from "@/lib/projects/schemas";

import { ProjectGlyph, StatusBar, StatusLegend, countsOf } from "../status-bar";
import { ProjectAccess } from "./project-access";
import { ProjectTasks } from "./work";
import "../../dashboard/today.css";
import "../projects.css";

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
    const manageAccess = canManageProjectAccess(actor);
    const [work, [{ manages }], extras, activity, grants, managers] = await Promise.all([
      listProjectWork(tx, workspace.id, projectId),
      // Owners and admins add tasks anywhere; managers in their own department (0025).
      tx.execute<{ manages: boolean }>(sql`select private.manages_project(${projectId}) as manages`),
      projectCardExtras(tx, [projectId]),
      listActivity(tx, workspace.id, { kind: "project", projectId }),
      manageAccess ? listProjectAccess(tx, workspace.id, projectId) : Promise.resolve([]),
      manageAccess ? listManagerOptions(tx, workspace.id) : Promise.resolve([]),
    ]);
    return { project, work, mayCreate: canCreateTask(actor, { managesDepartment: manages }), people: extras[projectId]?.people ?? [], activity, grants, managers };
  });
  if (!data) notFound();
  const { project, work, mayCreate, people, activity, grants, managers } = data;
  // Employees see only name, key, status, dates and their own tasks (phase 3).
  const wide = hasRole(actor, "manager");
  const grantable = managers.filter(
    (m) => !grants.some((g) => g.userId === m.userId) && (!project.departmentId || m.departmentId !== project.departmentId),
  );
  const counts = countsOf(project);
  const open = project.status === "active" || project.status === "on_hold";
  const eyebrow = [
    project.departmentName,
    project.status !== "active" && PROJECT_STATUS_LABEL[project.status],
    open && project.dueDate && `Due ${formatDay(project.dueDate, { month: "short", day: "numeric" })}`,
  ].filter(Boolean);
  const ref = mayCreate ? { id: project.id, name: project.name } : null;

  return (
    <>
      <Link href="/projects" className="pj-back"><ChevronLeft aria-hidden /> Projects</Link>
      <div className="pj-head">
        <ProjectGlyph projectKey={project.key} large />
        <div>
          <p className="td-eyebrow">{eyebrow.join(" · ") || project.key}</p>
          <h1>{project.name}</h1>
        </div>
        <div className="pj-acts">
          {canUpdateProject(actor) && <Link href={`/projects/${project.id}/edit`} className="td-btn sec sm">Edit<span className="sr-only"> project</span></Link>}
          {ref && <NewTaskButton project={ref} className="td-btn pri sm pj-hide" />}
        </div>
      </div>
      {project.description && <p className="pj-desc">{project.description}</p>}

      <ProjectTasks work={work} me={user.id} today={today} wide={wide} project={ref}>
        <p className="pj-fig"><b>{progressPercent(project.done, project.total, project.cancelled)}%</b><span>complete</span></p>
        <StatusBar counts={counts} />
        <StatusLegend counts={counts} />
        {wide && people.length > 0 && (
          <span className="pj-stack pj-hide">{people.map((m) => <Avatar key={m.id} name={m.name} seed={m.id} size="sm" />)}</span>
        )}
      </ProjectTasks>

      <div className="pj-about">
        <details>
          <summary>Details</summary>
          <div>
            <dl className="pj-dl">
              <div><dt>Key</dt><dd>{project.key}</dd></div>
              {wide && <div><dt>Department</dt><dd>{project.departmentName ?? "No department"}</dd></div>}
              {wide && (
                <div>
                  <dt>Owner</dt>
                  <dd>{project.ownerId && project.ownerName ? <Link href={`/people/${project.ownerId}`}>{project.ownerName}</Link> : "No owner"}</dd>
                </div>
              )}
              <div><dt>Status</dt><dd>{PROJECT_STATUS_LABEL[project.status]}</dd></div>
              <div><dt>Start date</dt><dd>{fmt(project.startDate)}</dd></div>
              <div><dt>Due date</dt><dd>{fmt(project.dueDate)}</dd></div>
            </dl>
          </div>
        </details>
        {canManageProjectAccess(actor) && (
          <details>
            <summary>Access from other departments</summary>
            <div>
              <p className="mb-4 text-muted">
                {project.departmentName
                  ? `${project.departmentName}'s managers see this project. Give a manager from another department access.`
                  : "This project has no department: give a manager access, or set its department."}
              </p>
              <ProjectAccess projectId={project.id} grants={grants} managers={grantable} />
            </div>
          </details>
        )}
        {wide && (
          <details>
            <summary>Activity</summary>
            <div><ActivityTimeline scope={{ kind: "project", projectId }} initial={activity} linkEntries /></div>
          </details>
        )}
      </div>
    </>
  );
}

export default function ProjectPage(props: PageProps<"/projects/[projectId]">) {
  return (
    <Suspense
      fallback={
        <div className="space-y-5" aria-busy="true" aria-label="Loading the project">
          <Skeleton className="h-5 w-24" />
          <Skeleton className="h-14 w-80 max-w-full" />
          <Skeleton className="h-14 rounded-2xl" />
          <Skeleton className="h-80 rounded-[20px]" />
        </div>
      }
    >
      <ProjectView params={props.params} />
    </Suspense>
  );
}

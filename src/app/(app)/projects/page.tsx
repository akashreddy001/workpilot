import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { Avatar, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { canCreateProject, hasRole } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { progressPercent, todayIso } from "@/lib/dashboard/logic";
import { listDepartments } from "@/lib/people/queries";
import { projectCardExtras, type CardExtras } from "@/lib/projects/board";
import { listActiveMemberOptions, listProjects, type ProjectListItem } from "@/lib/projects/queries";
import { PROJECT_STATUS_LABEL, projectListQuerySchema } from "@/lib/projects/schemas";

import { ProjectFilters } from "./project-filters";
import { ProjectGlyph, StatusBar, StatusLegend, countsOf } from "./status-bar";
import "../dashboard/today.css";
import "./projects.css";

export const metadata: Metadata = { title: "Projects · WorkPilot" };

async function Projects({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const query = projectListQuerySchema.parse(
    Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])),
  );
  const { user, actor, workspace } = await requireActiveWorkspace();
  // Owners, admins and managers; employees only see the projects holding their tasks.
  const wide = hasRole(actor, "manager");
  const { rows, extras, members, departments } = await withRls(user, async (tx) => {
    const [rows, members, departments] = await Promise.all([
      listProjects(tx, workspace.id, user.id, query, todayIso()),
      listActiveMemberOptions(tx, workspace.id),
      wide ? listDepartments(tx, workspace.id) : Promise.resolve([]),
    ]);
    return { rows, members, departments, extras: await projectCardExtras(tx, rows.map((r) => r.id)) };
  });
  const canCreate = canCreateProject(actor);
  const filters = [query.q, query.owner, query.department, query.overdue, query.status !== "open"].filter(Boolean).length;
  const onHold = rows.filter((r) => r.status === "on_hold").length;

  return (
    <>
      <div className="td-head">
        <div>
          <h1>Projects</h1>
          <p className="td-lead">
            {filters > 0
              ? `${rows.length} ${rows.length === 1 ? "matches" : "match"} your filters`
              : wide
                ? `${rows.length - onHold} active${onHold ? ` · ${onHold} on hold` : ""}`
                : "Your tasks, by project"}
          </p>
        </div>
        <div className="pj-acts">
          <ProjectFilters members={members} departments={departments.map((d) => ({ id: d.id, name: d.name }))} active={filters} />
          {canCreate && <Link href="/projects/new" className="td-btn sec">New project</Link>}
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="pj-empty">
          {filters > 0 ? (
            <><b>No projects match</b>Try a different search or clear the filters.</>
          ) : (
            <>
              <b>No projects yet</b>
              {canCreate ? "Create the first project to start organising tasks." : wide ? "Projects of your department appear here." : "Projects appear here once a task is assigned to you."}
            </>
          )}
        </div>
      ) : (
        <ul className="pj-grid">
          {rows.map((p, i) => (
            <li key={p.id} style={{ "--i": i } as React.CSSProperties}>
              <ProjectCard project={p} extras={extras[p.id]} wide={wide} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ProjectCard({ project: p, extras, wide }: { project: ProjectListItem; extras?: CardExtras; wide: boolean }) {
  const counts = countsOf(p);
  const about = [p.departmentName, p.status !== "active" && PROJECT_STATUS_LABEL[p.status]].filter(Boolean).join(" · ");
  return (
    <Link href={`/projects/${p.id}`} className="pj-card">
      <div className="pj-top">
        <ProjectGlyph projectKey={p.key} />
        <div>
          <h2>{p.name}</h2>
          <p>{about || p.key}</p>
        </div>
      </div>
      <p className="pj-fig">
        <b>{progressPercent(p.done, p.total, p.cancelled)}%</b>
        <span>complete</span>
        <span>{p.done} of {p.total - p.cancelled}{wide ? "" : " yours"}</span>
      </p>
      <StatusBar counts={counts} />
      <StatusLegend counts={counts} />
      <div className="pj-foot">
        {wide && extras && extras.people.length > 0 && (
          <span className="pj-stack">{extras.people.map((m) => <Avatar key={m.id} name={m.name} seed={m.id} size="sm" />)}</span>
        )}
        <span>{extras?.next ? <>Next · <b>{extras.next}</b></> : "Nothing scheduled"}</span>
      </div>
    </Link>
  );
}

export default function ProjectsPage(props: PageProps<"/projects">) {
  return (
    <Suspense
      fallback={
        <div aria-busy="true" aria-label="Loading projects">
          <div className="space-y-2.5 pb-6 pt-2"><Skeleton className="h-9 w-44" /><Skeleton className="h-5 w-24" /></div>
          <div className="pj-grid">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-56 rounded-[20px]" />)}</div>
        </div>
      }
    >
      <Projects searchParams={props.searchParams} />
    </Suspense>
  );
}

import { FolderKanban, Plus, SearchX } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { ProjectCard } from "@/components/app/project-card";
import { ButtonLink } from "@/components/ui/button";
import { Card, EmptyState, PageHeader, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { canCreateProject, hasRole } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { todayIso } from "@/lib/dashboard/logic";
import { listDepartments } from "@/lib/people/queries";
import { listActiveMemberOptions, listProjects } from "@/lib/projects/queries";
import { projectListQuerySchema } from "@/lib/projects/schemas";

import { ProjectFilters } from "./project-filters";

export const metadata: Metadata = { title: "Projects · WorkPilot" };

async function Projects({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const query = projectListQuerySchema.parse(
    Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])),
  );
  const { user, actor, workspace } = await requireActiveWorkspace();
  const today = todayIso();
  // Departments filter: owners, admins and managers (employees only see the projects holding their tasks).
  const showDepartments = hasRole(actor, "manager");
  const { rows, members, departments } = await withRls(user, async (tx) => {
    const [rows, members, departments] = await Promise.all([
      listProjects(tx, workspace.id, user.id, query, today),
      listActiveMemberOptions(tx, workspace.id),
      showDepartments ? listDepartments(tx, workspace.id) : Promise.resolve([]),
    ]);
    return { rows, members, departments };
  });
  const canCreate = canCreateProject(actor);
  const filtered = Boolean(query.q || query.owner || query.department || query.overdue || query.status !== "open");

  return (
    <div className="space-y-6">
      <PageHeader
        title="Projects"
        description={
          filtered
            ? `${rows.length} ${rows.length === 1 ? "project matches" : "projects match"} your filters.`
            : `${rows.length} ${rows.length === 1 ? "project" : "projects"} in ${workspace.name}.`
        }
        actions={
          canCreate ? (
            <ButtonLink href="/projects/new">
              <Plus aria-hidden /> New project
            </ButtonLink>
          ) : undefined
        }
      />
      <ProjectFilters members={members} departments={departments.map((d) => ({ id: d.id, name: d.name }))} />
      {rows.length === 0 ? (
        <Card>
          {filtered ? (
            <EmptyState icon={SearchX} title="No projects match" description="Try a different search or clear the filters." />
          ) : (
            <EmptyState
              icon={FolderKanban}
              title="No projects yet"
              description={canCreate ? "Create the first project to start organising tasks." : "Managers and admins can create projects."}
              action={
                canCreate ? (
                  <ButtonLink href="/projects/new">
                    <Plus aria-hidden /> New project
                  </ButtonLink>
                ) : undefined
              }
            />
          )}
        </Card>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((p) => (
            <li key={p.id}>
              <ProjectCard project={p} today={today} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function ProjectsPage(props: PageProps<"/projects">) {
  return (
    <Suspense
      fallback={
        <div className="space-y-6">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-10 w-full" />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-56 rounded-xl" />)}
          </div>
        </div>
      }
    >
      <Projects searchParams={props.searchParams} />
    </Suspense>
  );
}

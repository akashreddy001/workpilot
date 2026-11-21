import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { Card, CardHeader, PageHeader, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { canDeleteProject, canUpdateProject } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { todayIso } from "@/lib/dashboard/logic";
import { listDepartments } from "@/lib/people/queries";
import { uuid } from "@/lib/people/schemas";
import { getProject, listActiveMemberOptions } from "@/lib/projects/queries";

import { updateProjectAction } from "../../actions";
import { ProjectForm } from "../../project-form";

import { DeleteProject } from "./delete-project";

export const metadata: Metadata = { title: "Edit project · WorkPilot" };

async function EditProject({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  if (!uuid.safeParse(projectId).success) notFound();
  const { user, actor, workspace } = await requireActiveWorkspace();
  if (!canUpdateProject(actor)) notFound();

  const data = await withRls(user, async (tx) => {
    const project = await getProject(tx, workspace.id, projectId, todayIso());
    if (!project) return null;
    const [members, departments] = await Promise.all([listActiveMemberOptions(tx, workspace.id), listDepartments(tx, workspace.id)]);
    return { project, members, departments };
  });
  if (!data) notFound();
  const { project, members, departments } = data;
  // A current owner who is no longer active still shows up as the selection.
  const options =
    project.ownerId && !members.some((m) => m.userId === project.ownerId)
      ? [{ userId: project.ownerId, name: `${project.ownerName ?? "Former member"} (inactive)` }, ...members]
      : members;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <Link href={`/projects/${project.id}`} className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" aria-hidden /> {project.name}
      </Link>
      <PageHeader title="Edit project" />
      <Card className="p-5 sm:p-6">
        <ProjectForm
          action={updateProjectAction}
          projectId={project.id}
          initial={{
            name: project.name,
            key: project.key,
            description: project.description ?? "",
            status: project.status,
            ownerId: project.ownerId ?? "",
            startDate: project.startDate ?? "",
            dueDate: project.dueDate ?? "",
            departmentId: project.departmentId ?? "",
          }}
          departments={departments}
          members={options}
          submitLabel="Save changes"
          cancelHref={`/projects/${project.id}`}
        />
      </Card>

      {canDeleteProject(actor) && (
        <Card className="border-danger/30">
          <CardHeader title="Danger zone" description="Deleting a project removes all of its tasks and comments." />
          <div className="p-5">
            <DeleteProject projectId={project.id} projectKey={project.key} taskCount={project.total} />
          </div>
        </Card>
      )}
    </div>
  );
}

export default function EditProjectPage(props: PageProps<"/projects/[projectId]/edit">) {
  return (
    <Suspense fallback={<div className="mx-auto max-w-2xl space-y-6"><Skeleton className="h-8 w-48" /><Skeleton className="h-[30rem] rounded-xl" /></div>}>
      <EditProject params={props.params} />
    </Suspense>
  );
}

import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { Card, PageHeader, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { canCreateProject } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { listDepartments } from "@/lib/people/queries";
import { listActiveMemberOptions } from "@/lib/projects/queries";

import { createProjectAction } from "../actions";
import { ProjectForm } from "../project-form";

export const metadata: Metadata = { title: "New project · WorkPilot" };

async function NewProject() {
  const { user, actor, workspace } = await requireActiveWorkspace();
  // Employees can't create projects: hide the page (the action checks too).
  if (!canCreateProject(actor)) notFound();
  const { members, departments } = await withRls(user, async (tx) => {
    const [members, departments] = await Promise.all([listActiveMemberOptions(tx, workspace.id), listDepartments(tx, workspace.id)]);
    return { members, departments };
  });

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <Link href="/projects" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" aria-hidden /> Projects
      </Link>
      <PageHeader title="New project" description="Projects group related tasks with an owner and a deadline." />
      <Card className="p-5 sm:p-6">
        <ProjectForm
          action={createProjectAction}
          initial={{ name: "", key: "", description: "", status: "active", ownerId: user.id, startDate: "", dueDate: "", departmentId: "" }}
          members={members}
          departments={departments}
          submitLabel="Create project"
          cancelHref="/projects"
        />
      </Card>
    </div>
  );
}

export default function NewProjectPage() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-2xl space-y-6"><Skeleton className="h-8 w-48" /><Skeleton className="h-[30rem] rounded-xl" /></div>}>
      <NewProject />
    </Suspense>
  );
}

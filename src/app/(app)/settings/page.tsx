import { Ban, Building2, ChevronRight, ShieldCheck, Users } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { Card, CardHeader, PageHeader, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { canDeleteWorkspace, canUpdateWorkspace } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { getWorkspaceOverview } from "@/lib/dashboard/queries";
import { todayIso } from "@/lib/dashboard/logic";
import { listDepartments } from "@/lib/people/queries";

import { DeleteWorkspace, GeneralSettingsForm } from "./settings-forms";

export const metadata: Metadata = { title: "Settings · WorkPilot" };

async function Settings() {
  const { user, actor, workspace } = await requireActiveWorkspace();
  // Settings are for admins and owners; others get a 404 (actions check too).
  if (!canUpdateWorkspace(actor)) notFound();

  const { overview, departments } = await withRls(user, async (tx) => {
    const [overview, departments] = await Promise.all([
      getWorkspaceOverview(tx, workspace.id, todayIso()),
      listDepartments(tx, workspace.id),
    ]);
    return { overview, departments };
  });
  const totalProjects = overview.projects.active + overview.projects.onHold + overview.projects.completed;
  const totalTasks = overview.tasks.open + overview.tasks.done + overview.tasks.byStatus.cancelled;

  return (
    <div className="ui-page ui-narrow">
      <PageHeader title="Settings" description={`Manage ${workspace.name}.`} />

      <Card>
        <CardHeader title="General" description="The workspace name is shown to everyone in it." />
        <div className="p-5 sm:p-6">
          <GeneralSettingsForm name={workspace.name} slug={workspace.slug} />
        </div>
      </Card>

      <Card>
        <CardHeader title="Members and access" description="Roles, suspensions and departments are managed from Team." />
        <ul className="mt-2 divide-y divide-line text-[15px]">
          {[
            { icon: Users, label: "Active members", value: overview.members.active, href: "/people" },
            { icon: Ban, label: "Suspended members", value: overview.members.suspended, href: "/people?status=suspended" },
            { icon: Building2, label: "Departments", value: departments.length, href: "/people/departments" },
          ].map(({ icon: Icon, label, value, href }) => (
            <li key={label}>
              <Link href={href} className="ui-row flex min-h-[52px] items-center gap-3 px-5 py-2 sm:px-6">
                <Icon className="size-4 text-muted" aria-hidden />
                <span className="flex-1 text-fg">{label}</span>
                <span className="tabular-nums text-muted">{value}</span>
                <ChevronRight className="size-4 text-subtle" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
        <p className="flex items-start gap-2 border-t border-line px-5 py-3 sm:px-6 text-xs text-muted">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          Suspended members keep their history but can&apos;t see anything in this workspace until reactivated.
        </p>
      </Card>

      {canDeleteWorkspace(actor) ? (
        <Card>
          <CardHeader title="Delete workspace" description="Only the workspace owner can do this." />
          <div className="flex flex-col gap-4 p-5 sm:flex-row sm:px-6 sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-medium text-fg">Delete this workspace</p>
              <p className="text-sm text-muted">Removes all projects, tasks, comments, departments and invitations.</p>
            </div>
            <DeleteWorkspace
              workspaceName={workspace.name}
              counts={{ members: overview.members.active + overview.members.suspended, projects: totalProjects, tasks: totalTasks }}
            />
          </div>
        </Card>
      ) : (
        <p className="px-1 text-[13px] text-muted">Only the workspace owner can delete the workspace.</p>
      )}
    </div>
  );
}

export default function SettingsPage() {
  return (
    <Suspense fallback={<div className="ui-page ui-narrow"><Skeleton className="h-8 w-40" /><Skeleton className="h-64 rounded-[18px]" /><Skeleton className="h-48 rounded-[18px]" /></div>}>
      <Settings />
    </Suspense>
  );
}

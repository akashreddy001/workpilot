import {
  AlertTriangle,
  ChevronRight,
  CircleCheck,
  ClipboardCheck,
  FolderKanban,
  ListChecks,
  MailPlus,
  Users,
} from "lucide-react";
import { cookies } from "next/headers";
import Link from "next/link";

import {
  ItemList,
  ProjectRow,
  StatusDistribution,
  TaskRow,
  WorkloadRow,
} from "@/components/app/work-items";
import { Card, Stat } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import type { SessionUser } from "@/lib/auth/dal";
import {
  countPendingInvites,
  getProjectHealth,
  getSetupProgress,
  getTeamWorkload,
  getWorkspaceOverview,
  listOpenTasks,
} from "@/lib/dashboard/queries";

import { SETUP_DISMISSED_COOKIE, setupSteps, showSetupChecklist } from "@/lib/dashboard/logic";

import { listAwaitingReview, listChangesRequested } from "@/lib/tasks/reviews";

import { ChangesRequestedPanel, DashboardHeader, Panel, StatGrid } from "./sections";
import { SetupChecklist } from "./setup-checklist";

/** Owners and admins: the whole workspace at a glance. */
export async function AdminDashboard({
  user,
  workspace,
  firstName,
  roleLabel,
  today,
}: {
  user: SessionUser;
  workspace: { id: string; name: string };
  firstName: string;
  roleLabel: string;
  today: string;
}) {
  const data = await withRls(user, async (tx) => {
    const [overview, health, overdue, workload, invites, setup, review, sentBack] = await Promise.all([
      getWorkspaceOverview(tx, workspace.id, today),
      getProjectHealth(tx, workspace.id, today),
      listOpenTasks(tx, workspace.id, today, { kind: "overdue" }, 5),
      getTeamWorkload(tx, workspace.id, today),
      countPendingInvites(tx, workspace.id),
      getSetupProgress(tx, workspace.id),
      listAwaitingReview(tx, workspace.id, user.id, 6),
      listChangesRequested(tx, workspace.id, user.id, 5),
    ]);
    return { overview, health, overdue, workload, invites, setup, review, sentBack };
  });
  const { overview, health, overdue, workload, invites, setup, review, sentBack } = data;
  const dismissed = (await cookies()).get(SETUP_DISMISSED_COOKIE)?.value === workspace.id;
  const maxOpen = Math.max(0, ...workload.map((w) => w.open));

  return (
    <div className="space-y-8">
      <DashboardHeader
        firstName={firstName}
        workspaceName={workspace.name}
        roleLabel={roleLabel}
        description={`Here's what's happening across ${workspace.name}.`}
      />

      {showSetupChecklist(setup, dismissed) && <SetupChecklist steps={setupSteps(setup)} />}

      <StatGrid>
        <Stat
          label="Active members"
          value={overview.members.active}
          icon={Users}
          tone="accent"
          hint={overview.members.suspended > 0 ? `${overview.members.suspended} suspended` : "Everyone active"}
        />
        <Stat
          label="Active projects"
          value={overview.projects.active}
          icon={FolderKanban}
          tone="info"
          hint={overview.projects.onHold > 0 ? `${overview.projects.onHold} on hold` : `${overview.projects.completed} completed`}
        />
        <Stat
          label="Open tasks"
          value={overview.tasks.open}
          icon={ListChecks}
          tone="neutral"
          hint={`${overview.tasks.unassigned} unassigned`}
        />
        <Stat
          label="Overdue tasks"
          value={overview.tasks.overdue}
          icon={AlertTriangle}
          tone={overview.tasks.overdue > 0 ? "danger" : "success"}
          hint={overview.tasks.overdue > 0 ? "Need attention" : "Nothing overdue"}
        />
      </StatGrid>

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          <Panel
            title="Awaiting your review"
            description={
              review.total > 0
                ? `${review.total} submitted ${review.total === 1 ? "task" : "tasks"}, longest waiting first. Open one to approve it or request changes.`
                : "Work submitted for review shows up here."
            }
            isEmpty={review.total === 0}
            emptyIcon={ClipboardCheck}
            emptyTitle="Nothing to review"
            emptyDescription="Tasks assigned to you are reviewed by another owner or admin."
          >
            <ItemList>
              {review.items.map((t) => (
                <TaskRow key={t.id} task={t} today={today} />
              ))}
            </ItemList>
            {review.total > review.items.length && (
              <div className="border-t border-line px-5 py-3">
                <Link href="/tasks?view=review" className="text-sm font-medium text-accent hover:underline">
                  See all {review.total} awaiting review
                </Link>
              </div>
            )}
          </Panel>

          <ChangesRequestedPanel items={sentBack} />

          <Panel
            title="Project health"
            description="Active and on-hold projects, soonest deadline first."
            isEmpty={health.length === 0}
            emptyIcon={FolderKanban}
            emptyTitle="No active projects"
            emptyDescription="Projects your team creates will show their progress and deadlines here."
          >
            <ItemList>
              {health.map((p) => (
                <ProjectRow key={p.id} project={p} today={today} />
              ))}
            </ItemList>
          </Panel>

          <Panel
            title="Overdue tasks"
            description="Open tasks past their due date."
            isEmpty={overdue.length === 0}
            emptyIcon={CircleCheck}
            emptyTitle="Nothing overdue"
            emptyDescription="Every open task is on schedule."
          >
            <ItemList>
              {overdue.map((t) => (
                <TaskRow key={t.id} task={t} today={today} />
              ))}
            </ItemList>
          </Panel>
        </div>

        <div className="space-y-6">
          <Card>
            <div className="border-b border-line px-5 py-4">
              <h2 className="text-sm font-semibold text-fg">Tasks by status</h2>
              <p className="mt-0.5 text-sm text-muted">
                {overview.tasks.open + overview.tasks.done} tasks in total
              </p>
            </div>
            <StatusDistribution byStatus={overview.tasks.byStatus} />
          </Card>

          <Panel
            title="Team workload"
            description="Open tasks per person."
            isEmpty={workload.length === 0}
            emptyIcon={Users}
            emptyTitle="No active members"
          >
            <ItemList>
              {workload.map((w) => (
                <WorkloadRow key={w.userId} person={w} max={maxOpen} />
              ))}
            </ItemList>
          </Panel>

          <Link href="/people/invites" className="group block rounded-xl focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)]">
            <Card className="flex items-center gap-4 p-5 transition-colors group-hover:border-line-strong">
              <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-soft-fg">
                <MailPlus className="size-5" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-fg">
                  {invites} pending {invites === 1 ? "invitation" : "invitations"}
                </p>
                <p className="text-sm text-muted">{invites ? "People invited who haven’t joined yet." : "Invite your team to WorkPilot."}</p>
              </div>
              <ChevronRight className="size-4 shrink-0 text-subtle group-hover:text-fg" aria-hidden />
            </Card>
          </Link>
        </div>
      </div>
    </div>
  );
}

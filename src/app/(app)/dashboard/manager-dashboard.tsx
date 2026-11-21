import { CalendarClock, CircleCheck, FolderKanban, Inbox, ListChecks, UserPlus } from "lucide-react";

import { ItemList, ProjectRow, StatusDistribution, TaskRow } from "@/components/app/work-items";
import { Card, Stat } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import type { SessionUser } from "@/lib/auth/dal";
import {
  countMyTasks,
  getProjectHealth,
  getWorkspaceOverview,
  listOpenTasks,
} from "@/lib/dashboard/queries";

import { listChangesRequested } from "@/lib/tasks/reviews";

import { ChangesRequestedPanel, DashboardHeader, Panel, StatGrid } from "./sections";

/** Managers: their projects, the team's queue and this week's deadlines. */
export async function ManagerDashboard({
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
    const [overview, myProjects, unassigned, dueSoon, counts, sentBack] = await Promise.all([
      getWorkspaceOverview(tx, workspace.id, today),
      // Phase 3: the database limits these to the department (and granted projects).
      getProjectHealth(tx, workspace.id, today, { limit: 50 }),
      listOpenTasks(tx, workspace.id, today, { kind: "unassigned" }, 6),
      listOpenTasks(tx, workspace.id, today, { kind: "dueWithin", days: 7 }, 6),
      countMyTasks(tx, workspace.id, user.id, today),
      listChangesRequested(tx, workspace.id, user.id, 5),
    ]);
    return { overview, myProjects, unassigned, dueSoon, counts, sentBack };
  });
  const { overview, myProjects, unassigned, dueSoon, counts, sentBack } = data;

  return (
    <div className="space-y-8">
      <DashboardHeader
        firstName={firstName}
        workspaceName={workspace.name}
        roleLabel={roleLabel}
        description="Your department's projects, its queue and this week's deadlines."
      />

      <StatGrid>
        <Stat label="Department projects" value={myProjects.length} icon={FolderKanban} tone="accent" hint="Including projects shared with you" />
        <Stat label="Department open tasks" value={overview.tasks.open} icon={ListChecks} tone="info" hint={`${overview.tasks.overdue} overdue`} />
        <Stat
          label="Unassigned"
          value={counts.unassigned}
          icon={UserPlus}
          tone={counts.unassigned > 0 ? "warning" : "success"}
          hint={counts.unassigned > 0 ? "Waiting for an owner" : "All tasks assigned"}
        />
        <Stat label="Due this week" value={counts.teamDueThisWeek} icon={CalendarClock} tone="neutral" hint="In your department" />
      </StatGrid>

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          <ChangesRequestedPanel items={sentBack} />
          <Panel
            title="Department projects"
            description="Your department's projects, and any an owner or admin shared with you."
            isEmpty={myProjects.length === 0}
            emptyIcon={FolderKanban}
            emptyTitle="No department projects yet"
            emptyDescription="An owner or admin sets each project's department. Your department's projects will show their progress here."
          >
            <ItemList>
              {myProjects.slice(0, 6).map((p) => (
                <ProjectRow key={p.id} project={p} today={today} />
              ))}
            </ItemList>
          </Panel>

          <Panel
            title="Unassigned tasks"
            description="Open tasks in your department without an assignee. An owner or admin assigns them."
            isEmpty={unassigned.length === 0}
            emptyIcon={Inbox}
            emptyTitle="Queue is clear"
            emptyDescription="Every open task has someone working on it."
          >
            <ItemList>
              {unassigned.map((t) => (
                <TaskRow key={t.id} task={t} today={today} showAssignee={false} />
              ))}
            </ItemList>
          </Panel>
        </div>

        <div className="space-y-6">
          <Card>
            <div className="border-b border-line px-5 py-4">
              <h2 className="text-sm font-semibold text-fg">Team progress</h2>
              <p className="mt-0.5 text-sm text-muted">All tasks in the workspace.</p>
            </div>
            <StatusDistribution byStatus={overview.tasks.byStatus} />
          </Card>

          <Panel
            title="Due this week"
            description="Next 7 days, in your department."
            isEmpty={dueSoon.length === 0}
            emptyIcon={CircleCheck}
            emptyTitle="No deadlines this week"
          >
            <ItemList>
              {dueSoon.map((t) => (
                <TaskRow key={t.id} task={t} today={today} />
              ))}
            </ItemList>
          </Panel>
        </div>
      </div>
    </div>
  );
}

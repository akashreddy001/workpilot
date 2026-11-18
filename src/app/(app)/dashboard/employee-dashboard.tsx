import {
  AlertTriangle,
  CalendarClock,
  CircleCheck,
  Hand,
  ListChecks,
  MessageSquare,
} from "lucide-react";

import { CommentRow, ItemList, TaskRow } from "@/components/app/work-items";
import { Stat } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import type { SessionUser } from "@/lib/auth/dal";
import {
  countMyTasks,
  getRecentCommentsForUser,
  listOpenTasks,
} from "@/lib/dashboard/queries";

import { DashboardHeader, Panel, StatGrid } from "./sections";

/** Employees: their own work first, plus tasks they can pick up. */
export async function EmployeeDashboard({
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
    const [counts, mine, dueSoon, grabs, comments] = await Promise.all([
      countMyTasks(tx, workspace.id, user.id, today),
      listOpenTasks(tx, workspace.id, today, { kind: "assignedTo", userId: user.id }, 8),
      listOpenTasks(tx, workspace.id, today, { kind: "dueWithin", userId: user.id, days: 7 }, 5),
      listOpenTasks(tx, workspace.id, today, { kind: "unassigned" }, 5),
      getRecentCommentsForUser(tx, workspace.id, user.id, 5),
    ]);
    return { counts, mine, dueSoon, grabs, comments };
  });
  const { counts, mine, dueSoon, grabs, comments } = data;

  return (
    <div className="space-y-8">
      <DashboardHeader
        firstName={firstName}
        workspaceName={workspace.name}
        roleLabel={roleLabel}
        description="Your tasks, what's due soon and work you can pick up."
      />

      <StatGrid>
        <Stat label="My open tasks" value={counts.open} icon={ListChecks} tone="accent" hint="Assigned to you" />
        <Stat label="Due this week" value={counts.dueThisWeek} icon={CalendarClock} tone="info" hint="Next 7 days" />
        <Stat
          label="Overdue"
          value={counts.overdue}
          icon={AlertTriangle}
          tone={counts.overdue > 0 ? "danger" : "success"}
          hint={counts.overdue > 0 ? "Past their due date" : "You're on schedule"}
        />
        <Stat label="Up for grabs" value={counts.unassigned} icon={Hand} tone="neutral" hint="Unassigned tasks" />
      </StatGrid>

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          <Panel
            title="My tasks"
            description="Open tasks assigned to you, soonest deadline first."
            isEmpty={mine.length === 0}
            emptyIcon={CircleCheck}
            emptyTitle="You're all caught up"
            emptyDescription="Tasks assigned to you will appear here."
          >
            <ItemList>
              {mine.map((t) => (
                <TaskRow key={t.id} task={t} today={today} showAssignee={false} />
              ))}
            </ItemList>
          </Panel>

          <Panel
            title="Up for grabs"
            description="Unassigned tasks you can take on."
            isEmpty={grabs.length === 0}
            emptyIcon={Hand}
            emptyTitle="Nothing to pick up"
            emptyDescription="Unassigned tasks in your workspace will show up here."
          >
            <ItemList>
              {grabs.map((t) => (
                <TaskRow key={t.id} task={t} today={today} showAssignee={false} />
              ))}
            </ItemList>
          </Panel>
        </div>

        <div className="space-y-6">
          <Panel
            title="Due soon"
            description="Your tasks due in the next 7 days."
            isEmpty={dueSoon.length === 0}
            emptyIcon={CalendarClock}
            emptyTitle="No deadlines this week"
          >
            <ItemList>
              {dueSoon.map((t) => (
                <TaskRow key={t.id} task={t} today={today} showAssignee={false} />
              ))}
            </ItemList>
          </Panel>

          <Panel
            title="Recent comments"
            description="From others, on your tasks."
            isEmpty={comments.length === 0}
            emptyIcon={MessageSquare}
            emptyTitle="No new comments"
          >
            <ItemList>
              {comments.map((c) => (
                <CommentRow key={c.id} comment={c} />
              ))}
            </ItemList>
          </Panel>
        </div>
      </div>
    </div>
  );
}

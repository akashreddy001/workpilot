import { BarChart3, CircleCheck, FolderKanban, Lock, Users } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { ItemList, ProjectRow } from "@/components/app/work-items";
import { Card, CardHeader, EmptyState, PageHeader, Skeleton, Stat } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { canExportReports, canViewReports, isAdmin } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { todayIso } from "@/lib/dashboard/logic";
import { listByIds } from "@/lib/dashboard/today-queries";
import {
  PERIOD_LABEL,
  REPORT_PERIODS,
  fillWeeks,
  parseReportQuery,
  periodStart,
  reportSearch,
  weekStarts,
} from "@/lib/reports/logic";
import {
  getCompletionTrend,
  getProjectProgress,
  getReportFilterOptions,
  getReportSummary,
  getWorkloadReport,
  listOverdueTasks,
} from "@/lib/reports/queries";

import { TaskRow } from "../dashboard/rows";

import { WeeklyCompletionChart, WorkloadTable } from "./charts";
import { ReportFilters } from "./report-filters";

import "../dashboard/today.css";
import "./reports.css";

export const metadata: Metadata = { title: "Reports · WorkPilot" };

type Search = Promise<Record<string, string | string[] | undefined>>;

async function Report({ searchParams }: { searchParams: Search }) {
  const { user, actor, workspace } = await requireActiveWorkspace();

  if (!canViewReports(actor)) {
    return (
      <div className="ui-page ui-narrow">
        <PageHeader title="Reports" />
        <Card>
          <EmptyState
            icon={Lock}
            title="Only managers, admins and owners can see reports"
            description="Your own tasks and deadlines are on Today."
          />
        </Card>
      </div>
    );
  }

  const q = parseReportQuery(await searchParams);
  const today = todayIso();
  const from = periodStart(today, q.period);
  const starts = weekStarts(today, REPORT_PERIODS[q.period]);

  const data = await withRls(user, async (tx) => {
    const [options, summary, workload, trend, projects, overdue] = await Promise.all([
      getReportFilterOptions(tx, workspace.id),
      getReportSummary(tx, workspace.id, today, from, q),
      getWorkloadReport(tx, workspace.id, today, from, q),
      getCompletionTrend(tx, workspace.id, from, q),
      getProjectProgress(tx, workspace.id, today, q),
      listOverdueTasks(tx, workspace.id, today, q),
    ]);
    const ids = overdue.rows.map((t) => t.id);
    const full = ids.length > 0 ? (await listByIds(tx, workspace.id, ids)).tasks : [];
    return { options, summary, workload, trend, projects, overdue, late: ids.flatMap((id) => full.find((t) => t.id === id) ?? []) };
  });
  const { options, summary, workload, trend, projects, overdue, late } = data;
  const weeks = fillWeeks(starts, trend);
  const periodText = PERIOD_LABEL[q.period].toLowerCase();
  const scope = [
    q.project ? options.projects.find((p) => p.id === q.project)?.name : null,
    q.department ? options.departments.find((d) => d.id === q.department)?.name : null,
  ].filter(Boolean);

  return (
    <div className="ui-page">
      <PageHeader
        title="Reports"
        description={`Workload, progress and deadlines ${isAdmin(actor) ? `across ${workspace.name}` : "in your department (and projects shared with you)"}${scope.length ? `, filtered to ${scope.join(" and ")}` : ""}.`}
        actions={
          <>
            <ReportFilters q={q} options={options} active={[q.project, q.department, q.period !== "8w"].filter(Boolean).length} />
            {canExportReports(actor) && <a href={`/reports/export${reportSearch(q)}`} className="td-btn sec">Workload CSV</a>}
          </>
        }
      />

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Stat label="Open tasks" value={summary.open} hint={`${summary.unassigned} unassigned`} />
        <Stat label="Overdue" value={summary.overdue} late={summary.overdue > 0} hint={summary.overdue > 0 ? "Past their due date" : "Nothing overdue"} />
        <Stat label="Due in 7 days" value={summary.dueThisWeek} hint="Including today" />
        <Stat label="Completed" value={summary.completed} hint={periodText} />
      </div>

      <Card>
        <CardHeader
          title="Tasks completed per week"
          description={`${summary.completed} completed in the ${periodText}.`}
        />
        {weeks.every((w) => w.count === 0) ? (
          <EmptyState icon={BarChart3} title="Nothing completed in this period" description="Tasks marked done will show up here, by the week they were finished." className="py-10" />
        ) : (
          <WeeklyCompletionChart weeks={weeks} />
        )}
      </Card>

      <Card>
        <CardHeader
          title="Workload per person"
          description={`Open work for each active member, busiest first. Red is overdue. "Completed" counts the ${periodText}.`}
        />
        {workload.length === 0 ? (
          <EmptyState icon={Users} title="Nobody matches these filters" description="Try another department." className="py-10" />
        ) : (
          <WorkloadTable rows={workload} />
        )}
      </Card>

      <div className="grid items-start gap-6 *:min-w-0 xl:grid-cols-2">
        <Card>
          <CardHeader
            title="Project progress"
            description={q.project ? "Done versus open for this project." : "Active and on-hold projects, soonest deadline first."}
          />
          {projects.length === 0 ? (
            <EmptyState icon={FolderKanban} title="No active projects" description="Projects your team creates will show their progress here." className="py-10" />
          ) : (
            <ItemList>
              {projects.map((p) => (
                <ProjectRow key={p.id} project={p} today={today} />
              ))}
            </ItemList>
          )}
        </Card>

        <Card>
          <CardHeader
            title="Overdue tasks"
            description={
              overdue.total > overdue.rows.length
                ? `The ${overdue.rows.length} most overdue of ${overdue.total}, oldest due date first.`
                : "Open tasks past their due date, oldest first."
            }
          />
          {overdue.rows.length === 0 ? (
            <EmptyState icon={CircleCheck} title="Nothing overdue" description="Every open task is on schedule." className="py-10" />
          ) : (
            <ul className="mt-2">
              {late.map((t) => (
                <TaskRow key={t.id} task={t} me={user.id} today={today} who />
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

export default function ReportsPage({ searchParams }: { searchParams: Search }) {
  return (
    <Suspense
      fallback={
        <div className="ui-page">
          <Skeleton className="h-8 w-40" />
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 rounded-[18px]" />)}
          </div>
          <Skeleton className="h-72 rounded-[18px]" />
        </div>
      }
    >
      <Report searchParams={searchParams} />
    </Suspense>
  );
}

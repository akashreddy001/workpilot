import { AlertTriangle, BarChart3, CalendarClock, CircleCheck, Download, FolderKanban, ListChecks, Lock, Users } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { ItemList, ProjectRow, TaskRow } from "@/components/app/work-items";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardHeader, EmptyState, PageHeader, Skeleton, Stat } from "@/components/ui/display";
import { Field, Select } from "@/components/ui/field";
import { withRls } from "@/db/rls";
import { canExportReports, canViewReports, isAdmin } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { todayIso } from "@/lib/dashboard/logic";
import {
  PERIOD_LABEL,
  REPORT_PERIODS,
  fillWeeks,
  parseReportQuery,
  periodStart,
  reportSearch,
  weekStarts,
  type ReportPeriod,
  type ReportQuery,
} from "@/lib/reports/logic";
import {
  getCompletionTrend,
  getProjectProgress,
  getReportFilterOptions,
  getReportSummary,
  getWorkloadReport,
  listOverdueTasks,
  type ReportFilterOptions,
} from "@/lib/reports/queries";

import { WeeklyCompletionChart, WorkloadTable } from "./charts";

export const metadata: Metadata = { title: "Reports · WorkPilot" };

type Search = Promise<Record<string, string | string[] | undefined>>;

/** A plain GET form: filters land in the URL, so a report can be bookmarked or shared with a colleague. */
function Filters({ q, options }: { q: ReportQuery; options: ReportFilterOptions }) {
  const filtered = Boolean(q.project || q.department || q.period !== "8w");
  return (
    <Card>
      <form method="get" action="/reports" className="grid gap-4 p-4 sm:grid-cols-2 sm:p-5 lg:grid-cols-[1fr_1fr_1fr_auto] lg:items-end">
        <Field id="report-project" label="Project">
          <Select id="report-project" name="project" defaultValue={q.project ?? ""}>
            <option value="">All projects</option>
            {options.projects.map((p) => (
              <option key={p.id} value={p.id}>{p.key} · {p.name}</option>
            ))}
          </Select>
        </Field>
        <Field id="report-department" label="Department">
          <Select id="report-department" name="department" defaultValue={q.department ?? ""}>
            <option value="">All departments</option>
            {options.departments.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </Select>
        </Field>
        <Field id="report-period" label="Period">
          <Select id="report-period" name="period" defaultValue={q.period}>
            {(Object.keys(REPORT_PERIODS) as ReportPeriod[]).map((p) => (
              <option key={p} value={p}>{PERIOD_LABEL[p]}</option>
            ))}
          </Select>
        </Field>
        <div className="flex gap-2 sm:col-span-2 lg:col-span-1">
          <Button type="submit" className="flex-1 lg:flex-none">Apply</Button>
          {filtered && (
            <ButtonLink href="/reports" variant="ghost" className="flex-1 lg:flex-none">
              Reset
            </ButtonLink>
          )}
        </div>
      </form>
    </Card>
  );
}

async function Report({ searchParams }: { searchParams: Search }) {
  const { user, actor, workspace } = await requireActiveWorkspace();

  if (!canViewReports(actor)) {
    return (
      <div className="max-w-3xl space-y-6">
        <PageHeader title="Reports" />
        <Card>
          <EmptyState
            icon={Lock}
            title="Only managers, admins and owners can see reports"
            description="Your own tasks and deadlines are on My week and your dashboard."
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
    return { options, summary, workload, trend, projects, overdue };
  });
  const { options, summary, workload, trend, projects, overdue } = data;
  const weeks = fillWeeks(starts, trend);
  const periodText = PERIOD_LABEL[q.period].toLowerCase();
  const scope = [
    q.project ? options.projects.find((p) => p.id === q.project)?.name : null,
    q.department ? options.departments.find((d) => d.id === q.department)?.name : null,
  ].filter(Boolean);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Reports"
        description={`Workload, progress and deadlines ${isAdmin(actor) ? `across ${workspace.name}` : "in your department (and projects shared with you)"}${scope.length ? `, filtered to ${scope.join(" and ")}` : ""}.`}
        actions={
          canExportReports(actor) ? (
            <ButtonLink href={`/reports/export${reportSearch(q)}`} variant="secondary">
              <Download aria-hidden />
              Workload CSV
            </ButtonLink>
          ) : undefined
        }
      />

      <Filters q={q} options={options} />

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Stat label="Open tasks" value={summary.open} icon={ListChecks} hint={`${summary.unassigned} unassigned`} />
        <Stat
          label="Overdue"
          value={summary.overdue}
          icon={AlertTriangle}
          tone={summary.overdue > 0 ? "danger" : "success"}
          hint={summary.overdue > 0 ? "Past their due date" : "Nothing overdue"}
        />
        <Stat label="Due in 7 days" value={summary.dueThisWeek} icon={CalendarClock} tone="info" hint="Including today" />
        <Stat label="Completed" value={summary.completed} icon={CircleCheck} tone="success" hint={periodText} />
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

      <div className="grid gap-6 xl:grid-cols-2">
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
            <ItemList>
              {overdue.rows.map((t) => (
                <TaskRow key={t.id} task={t} today={today} />
              ))}
            </ItemList>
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
        <div className="space-y-6">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-24 rounded-xl" />
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 rounded-xl" />)}
          </div>
          <Skeleton className="h-72 rounded-xl" />
        </div>
      }
    >
      <Report searchParams={searchParams} />
    </Suspense>
  );
}

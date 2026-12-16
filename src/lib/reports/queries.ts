import "server-only";

import { sql, type SQL } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import type { TaskPriority, TaskStatus } from "@/lib/dashboard/logic";
import type { ProjectHealth } from "@/lib/dashboard/queries";

import { addDays, type ReportQuery, type WeekCount, type WorkloadReportRow } from "./logic";

// Report queries. All run in the caller's RLS transaction (withRls) AND filter
// by workspace explicitly, so a report can only ever show the caller's own
// workspace. Plain SQL with aliases (Drizzle leaves column names unqualified
// inside sql``); every value is a bound parameter.
//
// Filters:
//   project    -> tasks of that project only (and that project's progress)
//   department -> tasks assigned to active members of that department, and
//                 only those people in the workload table
// Dates are UTC calendar dates, like due dates elsewhere in the app.

const OPEN = sql`('todo', 'in_progress', 'in_review')`;
const n = (v: unknown) => Number(v ?? 0);

/** Extra conditions on a task row `t` joined to its project `p`. */
function taskFilters(q: ReportQuery): SQL {
  const parts: SQL[] = [];
  if (q.project) parts.push(sql`and p.id = ${q.project}::uuid`);
  if (q.department) {
    parts.push(sql`and exists (select 1 from public.workspace_members dm
      where dm.workspace_id = p.workspace_id and dm.user_id = t.assignee_id
        and dm.status = 'active' and dm.department_id = ${q.department}::uuid)`);
  }
  return sql.join(parts, sql` `);
}

/** An overdue task; the page shows it as a full row (listByIds). */
type TaskSummary = {
  id: string;
  number: number;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: string | null;
  projectKey: string;
  projectName: string;
  assigneeName: string | null;
};

export type ReportSummary = { open: number; overdue: number; dueThisWeek: number; unassigned: number; completed: number };

export async function getReportSummary(
  tx: RlsTx, workspaceId: string, today: string, from: string, q: ReportQuery,
): Promise<ReportSummary> {
  const [r] = await tx.execute<Record<keyof ReportSummary, number>>(sql`
    select
      count(*) filter (where t.status in ${OPEN})::int as "open",
      count(*) filter (where t.status in ${OPEN} and t.due_date < ${today}::date)::int as "overdue",
      count(*) filter (where t.status in ${OPEN} and t.due_date between ${today}::date and ${addDays(today, 6)}::date)::int as "dueThisWeek",
      count(*) filter (where t.status in ${OPEN} and t.assignee_id is null)::int as "unassigned",
      count(*) filter (where t.status = 'done' and (t.completed_at at time zone 'UTC')::date >= ${from}::date)::int as "completed"
    from public.tasks t
    join public.projects p on p.id = t.project_id
    where p.workspace_id = ${workspaceId}::uuid ${taskFilters(q)}`);
  return { open: n(r?.open), overdue: n(r?.overdue), dueThisWeek: n(r?.dueThisWeek), unassigned: n(r?.unassigned), completed: n(r?.completed) };
}

/** Every active member (of the department, if filtered), busiest first, including people with nothing assigned. */
export async function getWorkloadReport(
  tx: RlsTx, workspaceId: string, today: string, from: string, q: ReportQuery,
): Promise<WorkloadReportRow[]> {
  const rows = await tx.execute<WorkloadReportRow>(sql`
    select m.user_id as "userId",
           coalesce(nullif(btrim(u.name), ''), 'Unnamed member') as "name",
           m.role as "role",
           d.name as "department",
           count(t.id) filter (where t.status in ${OPEN})::int as "open",
           count(t.id) filter (where t.status in ${OPEN} and t.due_date < ${today}::date)::int as "overdue",
           count(t.id) filter (where t.status in ${OPEN} and t.due_date between ${today}::date and ${addDays(today, 6)}::date)::int as "dueThisWeek",
           count(t.id) filter (where t.status = 'done' and (t.completed_at at time zone 'UTC')::date >= ${from}::date)::int as "completed"
    from public.workspace_members m
    join public.users u on u.id = m.user_id
    left join public.departments d on d.id = m.department_id
    left join (
      select t.id, t.status, t.due_date, t.completed_at, t.assignee_id
      from public.tasks t
      join public.projects p on p.id = t.project_id
      where p.workspace_id = ${workspaceId}::uuid ${q.project ? sql`and p.id = ${q.project}::uuid` : sql``}
    ) t on t.assignee_id = m.user_id
    where m.workspace_id = ${workspaceId}::uuid and m.status = 'active'
      ${q.department ? sql`and m.department_id = ${q.department}::uuid` : sql``}
    group by m.user_id, u.name, m.role, d.name
    order by "open" desc, "overdue" desc, "name" asc
    limit 500`);
  return rows.map((r) => ({ ...r, open: n(r.open), overdue: n(r.overdue), dueThisWeek: n(r.dueThisWeek), completed: n(r.completed) }));
}

/** Tasks completed per week (weeks start on Monday, UTC) since `from`. Weeks with none are left out (see fillWeeks). */
export async function getCompletionTrend(
  tx: RlsTx, workspaceId: string, from: string, q: ReportQuery,
): Promise<WeekCount[]> {
  const rows = await tx.execute<{ week: string; count: number }>(sql`
    select to_char(date_trunc('week', t.completed_at at time zone 'UTC'), 'YYYY-MM-DD') as "week", count(*)::int as "count"
    from public.tasks t
    join public.projects p on p.id = t.project_id
    where p.workspace_id = ${workspaceId}::uuid and t.status = 'done'
      and (t.completed_at at time zone 'UTC')::date >= ${from}::date ${taskFilters(q)}
    group by 1`);
  return rows.map((r) => ({ week: r.week, count: n(r.count) }));
}

/**
 * Progress per project: active and on-hold ones (or the chosen project,
 * whatever its status). With a department filter, only that department's
 * tasks are counted.
 */
export async function getProjectProgress(
  tx: RlsTx, workspaceId: string, today: string, q: ReportQuery,
): Promise<ProjectHealth[]> {
  const deptJoin = q.department
    ? sql`and exists (select 1 from public.workspace_members dm
          where dm.workspace_id = p.workspace_id and dm.user_id = t.assignee_id
            and dm.status = 'active' and dm.department_id = ${q.department}::uuid)`
    : sql``;
  const rows = await tx.execute<ProjectHealth>(sql`
    select p.id, p.key, p.name, p.status, p.due_date::text as "dueDate",
           coalesce(nullif(btrim(u.name), ''), case when p.owner_id is not null then 'Unnamed member' end) as "ownerName",
           count(t.id)::int as "total",
           count(t.id) filter (where t.status = 'done')::int as "done",
           count(t.id) filter (where t.status = 'cancelled')::int as "cancelled",
           count(t.id) filter (where t.status in ${OPEN} and t.due_date < ${today}::date)::int as "overdue"
    from public.projects p
    left join public.users u on u.id = p.owner_id
    left join public.tasks t on t.project_id = p.id ${deptJoin}
    where p.workspace_id = ${workspaceId}::uuid
      ${q.project ? sql`and p.id = ${q.project}::uuid` : sql`and p.status in ('active', 'on_hold')`}
    group by p.id, u.name
    order by p.due_date asc nulls last, p.name asc
    limit 200`);
  return rows.map((r) => ({ ...r, total: n(r.total), done: n(r.done), cancelled: n(r.cancelled), overdue: n(r.overdue) }));
}

/** Open tasks past their due date, oldest due date first, plus how many there are in total. */
export async function listOverdueTasks(
  tx: RlsTx, workspaceId: string, today: string, q: ReportQuery, limit = 50,
): Promise<{ rows: TaskSummary[]; total: number }> {
  const where = sql`p.workspace_id = ${workspaceId}::uuid and t.status in ${OPEN} and t.due_date < ${today}::date ${taskFilters(q)}`;
  const [rows, [count]] = await Promise.all([
    tx.execute<TaskSummary>(sql`
      select t.id, t.number, t.title, t.status, t.priority, t.due_date::text as "dueDate",
             p.key as "projectKey", p.name as "projectName",
             coalesce(nullif(btrim(a.name), ''), case when a.id is not null then 'Unnamed member' end) as "assigneeName"
      from public.tasks t
      join public.projects p on p.id = t.project_id
      left join public.users a on a.id = t.assignee_id
      where ${where}
      order by t.due_date asc,
               case t.priority when 'urgent' then 0 when 'high' then 1 when 'medium' then 2 else 3 end,
               t.number asc
      limit ${limit}`),
    tx.execute<{ n: number }>(sql`
      select count(*)::int as n from public.tasks t join public.projects p on p.id = t.project_id where ${where}`),
  ]);
  return { rows: [...rows], total: n(count?.n) };
}

export type ReportFilterOptions = {
  projects: { id: string; key: string; name: string }[];
  departments: { id: string; name: string }[];
};

export async function getReportFilterOptions(tx: RlsTx, workspaceId: string): Promise<ReportFilterOptions> {
  const [projects, departments] = await Promise.all([
    tx.execute<{ id: string; key: string; name: string }>(sql`
      select p.id, p.key, p.name from public.projects p
      where p.workspace_id = ${workspaceId}::uuid and p.status <> 'archived'
      order by p.name asc limit 500`),
    tx.execute<{ id: string; name: string }>(sql`
      select d.id, d.name from public.departments d
      where d.workspace_id = ${workspaceId}::uuid order by d.name asc limit 500`),
  ]);
  return { projects: [...projects], departments: [...departments] };
}

import { CalendarDays, CircleCheck, KanbanSquare, List, SearchX } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { Card, EmptyState, PageHeader, Skeleton } from "@/components/ui/display";
import { ScrollRow } from "@/components/ui/scroll-row";
import { withRls } from "@/db/rls";
import { canAssignTask, canDeleteTask, canWorkOnTask, isAdmin } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { todayIso } from "@/lib/dashboard/logic";
import { listByIds } from "@/lib/dashboard/today-queries";
import { BOARD_COLUMNS } from "@/lib/tasks/board";
import { calendarWeek, monthGrid, parseMonth } from "@/lib/tasks/calendar";
import { checklistSummaries } from "@/lib/checklists/data";
import { labelsForTasks, listLabels } from "@/lib/labels/data";
import { listActiveMemberOptions } from "@/lib/projects/queries";
import { TASK_PAGE_SIZE, listBoardTasks, listCalendarTasks, listTasks } from "@/lib/tasks/queries";
import { taskListQuerySchema, type TaskListQuery } from "@/lib/tasks/schemas";

import { TaskRow } from "../dashboard/rows";

import { BulkCheckbox, BulkEdit } from "./bulk-edit";
import { TaskBoard, type BoardCardView } from "./task-board";
import { TaskCalendar } from "./task-calendar";
import { TaskFilters } from "./task-filters";

import "../dashboard/today.css";
import "../projects/projects.css";
import "./tasks.css";

export const metadata: Metadata = { title: "Tasks · WorkPilot" };

const VIEWS: { key: TaskListQuery["view"]; label: string; empty: string }[] = [
  { key: "mine", label: "Assigned to me", empty: "Nothing assigned to you." },
  { key: "reported", label: "Created by me", empty: "You haven't created any tasks." },
  { key: "unassigned", label: "Unassigned", empty: "No unassigned tasks." },
  { key: "review", label: "Awaiting review", empty: "Nothing is waiting for your review." },
  { key: "all", label: "All tasks", empty: "No tasks yet." },
];

/** Employees: their own tasks only. Managers: theirs, unassigned, their department's and what they review. Owners/admins: all views. */
function viewsFor(actor: { role: string }) {
  if (isAdmin(actor as Parameters<typeof isAdmin>[0])) return VIEWS;
  if (actor.role === "manager") {
    return VIEWS.filter((v) => v.key !== "reported").map((v) =>
      v.key === "all" ? { ...v, label: "My department", empty: "No tasks in your department's projects yet." } : v,
    );
  }
  return VIEWS.filter((v) => v.key === "mine");
}

function href(params: Record<string, string | undefined>, changes: Record<string, string | undefined>) {
  const next = { ...params, ...changes };
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(next)) if (v && !(k === "page" && v === "1")) qs.set(k, v);
  const s = qs.toString();
  return s ? `/tasks?${s}` : "/tasks";
}

async function Tasks({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const flat = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])) as Record<string, string | undefined>;
  const parsed = taskListQuerySchema.parse(flat);
  const board = flat.layout === "board";
  const calendar = flat.layout === "calendar";
  const { user, actor, workspace } = await requireActiveWorkspace();
  const today = todayIso();
  // Phase 3: the views each role gets. The database shows each person only
  // what they may see anyway; this keeps the tabs honest.
  const views = viewsFor(actor);
  const query = views.some((v) => v.key === parsed.view) ? parsed : { ...parsed, view: "mine" as const };
  const view = views.find((v) => v.key === query.view)!;

  const exportButton = isAdmin(actor) ? (
    // A plain <a download>, not a client-side Link: the route checks the role
    // again and returns a file.
    <a href="/tasks/export" download className="td-btn sec">Export CSV</a>
  ) : undefined;
  const switches = (
    <div className="tk-bar">
      <ScrollRow aria-label="Task views">
        <div className="pj-seg w-max">
          {views.map((v) => (
            <Link
              key={v.key}
              href={href(board ? { layout: "board" } : calendar ? { layout: "calendar", cal: flat.cal, month: flat.month, week: flat.week, status: flat.status } : {}, { view: v.key === "mine" ? undefined : v.key })}
              aria-current={v.key === query.view ? "page" : undefined}
            >
              {v.label}
            </Link>
          ))}
        </div>
      </ScrollRow>
      <div className="pj-seg" role="group" aria-label="Layout">
        {[
          { key: "list", label: "List", Icon: List },
          { key: "board", label: "Board", Icon: KanbanSquare },
          { key: "calendar", label: "Calendar", Icon: CalendarDays },
        ].map(({ key, label, Icon }) => (
          <Link
            key={key}
            href={href(flat, {
              layout: key === "list" ? undefined : key,
              page: undefined,
              // The board's columns are the status; the calendar keeps the list's status filter.
              status: key === "board" ? undefined : flat.status,
              cal: undefined, month: undefined, week: undefined,
            })}
            aria-current={key === (board ? "board" : calendar ? "calendar" : "list") ? "page" : undefined}
          >
            {/* Phones: icons only (the label stays for screen readers). */}
            <Icon aria-hidden /> <span className="sr-only sm:not-sr-only">{label}</span>
          </Link>
        ))}
      </div>
    </div>
  );
  // How many filters are on (the board has no status filter: its columns are the status).
  const on = [query.q, query.priority, query.label, !board && query.status !== "open"].filter(Boolean).length;
  const actions = (labels: { id: string; name: string }[]) => (
    <>
      <TaskFilters labels={labels} hideStatus={board} active={on} />
      {exportButton}
    </>
  );

  if (calendar) {
    const mode = flat.cal === "week" ? "week" : "month";
    const grid = mode === "month" ? monthGrid(parseMonth(flat.month, today)) : null;
    const week = mode === "week" ? calendarWeek(flat.week, today) : null;
    const range = grid ? { start: grid.start, end: grid.end } : { start: week!.start, end: week!.end };
    const { rows, capped, allLabels } = await withRls(user, async (tx) => {
      const [{ rows, capped }, allLabels] = await Promise.all([
        listCalendarTasks(tx, workspace.id, user.id, query, range),
        listLabels(tx, workspace.id),
      ]);
      return { rows, capped, allLabels };
    });
    const at = (changes: Record<string, string | undefined>) => href(flat, { page: undefined, ...changes });
    const links = grid
      ? {
          prev: at({ cal: undefined, month: grid.prev, week: undefined }),
          next: at({ cal: undefined, month: grid.next, week: undefined }),
          today: at({ cal: undefined, month: undefined, week: undefined }),
          month: at({ cal: undefined, week: undefined }),
          week: at({ cal: "week", month: undefined, week: grid.month === today.slice(0, 7) ? undefined : `${grid.month}-01` }),
          weekOf: (day: string) => at({ cal: "week", month: undefined, week: day }),
        }
      : {
          prev: at({ cal: "week", week: week!.prev }),
          next: at({ cal: "week", week: week!.next }),
          today: at({ cal: "week", week: undefined }),
          month: at({ cal: undefined, week: undefined, month: week!.start.slice(0, 7) === today.slice(0, 7) ? undefined : week!.start.slice(0, 7) }),
          week: at({ cal: "week" }),
          weekOf: (day: string) => at({ cal: "week", week: day }),
        };
    return (
      <div className="ui-page">
        <PageHeader title="Tasks" description={`${rows.length} ${rows.length === 1 ? "task" : "tasks"} due this ${mode} · ${view.label.toLowerCase()}`} actions={actions(allLabels)} />
        {switches}
        <TaskCalendar mode={mode} grid={grid} week={week} rows={rows} capped={capped} today={today} links={links} />
      </div>
    );
  }

  if (board) {
    const { data, labelMap, checklists, allLabels } = await withRls(user, async (tx) => {
      const data = await listBoardTasks(tx, workspace.id, user.id, query);
      const ids = BOARD_COLUMNS.flatMap((c) => data.columns[c].map((t) => t.id));
      const [labelMap, checklists, allLabels] = await Promise.all([
        labelsForTasks(tx, workspace.id, ids),
        checklistSummaries(tx, workspace.id, ids),
        listLabels(tx, workspace.id),
      ]);
      return { data, labelMap, checklists, allLabels };
    });
    const cards: BoardCardView[] = BOARD_COLUMNS.flatMap((col) =>
      data.columns[col].map((t) => ({
        id: t.id,
        key: `${t.projectKey}-${t.number}`,
        title: t.title,
        status: col,
        priority: t.priority,
        dueDate: t.dueDate,
        projectName: t.projectName,
        assigneeName: t.assigneeName,
        assigneeId: t.assigneeId,
        canMove: canWorkOnTask(actor, t),
        labels: labelMap.get(t.id) ?? [],
        checklist: checklists.get(t.id),
      })),
    );
    const total = BOARD_COLUMNS.reduce((n, c) => n + data.counts[c], 0);
    return (
      <div className="ui-page">
        <PageHeader title="Tasks" description={`${total} ${total === 1 ? "task" : "tasks"} on the board · ${view.label.toLowerCase()}`} actions={actions(allLabels)} />
        {switches}
        <TaskBoard cards={cards} counts={data.counts} today={today} actor={actor} />
      </div>
    );
  }

  const { rows, total, full, labelMap, allLabels, members } = await withRls(user, async (tx) => {
    const { rows, total } = await listTasks(tx, workspace.id, user.id, query);
    const ids = rows.map((r) => r.id);
    const [{ tasks: full }, labelMap, allLabels, members] = await Promise.all([
      ids.length > 0 ? listByIds(tx, workspace.id, ids) : { tasks: [] },
      labelsForTasks(tx, workspace.id, ids),
      listLabels(tx, workspace.id),
      // Bulk edit's assignee choices: managers assign anyone active; employees only themselves.
      canAssignTask(actor) ? listActiveMemberOptions(tx, workspace.id) : Promise.resolve([]),
    ]);
    return { rows, total, full: new Map(full.map((t) => [t.id, t])), labelMap, allLabels, members };
  });
  // Bulk edit changes definitions and assignments: owners and admins only
  // (permission model v2). The server checks every task again.
  const selectable = () => isAdmin(actor);
  const pages = Math.max(1, Math.ceil(total / TASK_PAGE_SIZE));

  return (
    <div className="ui-page">
      <PageHeader title="Tasks" description={`${total} ${total === 1 ? "task" : "tasks"} · ${view.label.toLowerCase()}`} actions={actions(allLabels)} />

        {switches}

      <BulkEdit
        items={rows.map((t) => ({ id: t.id, key: `${t.projectKey}-${t.number}`, selectable: selectable() }))}
        members={members}
        canAssignOthers={canAssignTask(actor)}
        canDelete={canDeleteTask(actor)}
      >
        {rows.length === 0 ? (
          <Card>
            {on > 0 ? (
              <EmptyState icon={SearchX} title="No tasks match" description="Try a different search or clear the filters." />
            ) : (
              <EmptyState icon={CircleCheck} title={view.empty} description={query.view === "mine" ? "An owner or admin assigns tasks to you." : undefined} />
            )}
          </Card>
        ) : (
          <ul className="td-list">
            {rows.map((r) => {
              const t = full.get(r.id);
              return t && (
                <TaskRow
                  key={t.id}
                  task={t}
                  me={user.id}
                  today={today}
                  who={query.view !== "mine" && query.view !== "unassigned"}
                  review={query.view === "review"}
                  labels={labelMap.get(t.id) ?? []}
                  leading={<BulkCheckbox id={t.id} label={`${t.key} ${t.title}`} selectable={selectable()} />}
                />
              );
            })}
          </ul>
        )}
      </BulkEdit>

      {pages > 1 && (
        <nav aria-label="Pagination" className="tm-pages">
          <p>Page {query.page} of {pages}</p>
          <div className="flex gap-2">
            {query.page > 1 && <Link href={href(flat, { page: String(query.page - 1) })} className="td-btn sec sm">Previous</Link>}
            {query.page < pages && <Link href={href(flat, { page: String(query.page + 1) })} className="td-btn sec sm">Next</Link>}
          </div>
        </nav>
      )}
    </div>
  );
}

export default function TasksPage(props: PageProps<"/tasks">) {
  return (
    <Suspense
      fallback={
        <div className="ui-page">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-9 w-full rounded-full" />
          <Skeleton className="h-96 rounded-[18px]" />
        </div>
      }
    >
      <Tasks searchParams={props.searchParams} />
    </Suspense>
  );
}

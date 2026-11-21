import { CalendarDays, ChevronLeft, ChevronRight, CircleCheck, Download, KanbanSquare, List, SearchX } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { ItemList, TaskRow } from "@/components/app/work-items";
import { ButtonLink, buttonClass } from "@/components/ui/button";
import { Card, EmptyState, PageHeader, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { canAssignTask, canDeleteTask, canWorkOnTask, isAdmin } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { cn } from "@/lib/cn";
import { todayIso } from "@/lib/dashboard/logic";
import { BOARD_COLUMNS } from "@/lib/tasks/board";
import { calendarWeek, monthGrid, parseMonth } from "@/lib/tasks/calendar";
import { checklistSummaries } from "@/lib/checklists/data";
import { labelsForTasks, listLabels } from "@/lib/labels/data";
import { listActiveMemberOptions } from "@/lib/projects/queries";
import { TASK_PAGE_SIZE, listBoardTasks, listCalendarTasks, listTasks } from "@/lib/tasks/queries";
import { taskListQuerySchema, type TaskListQuery } from "@/lib/tasks/schemas";

import { BulkCheckbox, BulkEdit } from "./bulk-edit";
import { TaskBoard, type BoardCardView } from "./task-board";
import { TaskCalendar } from "./task-calendar";
import { TaskFilters } from "./task-filters";

export const metadata: Metadata = { title: "Tasks · WorkPilot" };

const VIEWS: { key: TaskListQuery["view"]; label: string; empty: string }[] = [
  { key: "mine", label: "Assigned to me", empty: "Nothing assigned to you." },
  { key: "reported", label: "Created by me", empty: "You haven't created any tasks." },
  { key: "unassigned", label: "Unassigned", empty: "No unassigned tasks." },
  { key: "review", label: "Awaiting review", empty: "Nothing is waiting for your review." },
  { key: "all", label: "All tasks", empty: "No tasks yet." },
];

/** Employees: their own tasks only. Managers: theirs, unassigned and their department's. Owners/admins: all views. */
function viewsFor(actor: { role: string }) {
  if (isAdmin(actor as Parameters<typeof isAdmin>[0])) return VIEWS;
  if (actor.role === "manager") {
    return VIEWS.filter((v) => v.key === "mine" || v.key === "unassigned" || v.key === "all").map((v) =>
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
    <a href="/tasks/export" download className={buttonClass("secondary", "sm")}>
      <Download aria-hidden /> Export CSV
    </a>
  ) : undefined;
  const layoutToggle = (
    <div className="flex shrink-0 rounded-lg bg-surface-2 p-0.5 ring-1 ring-line" role="group" aria-label="Layout">
      {[
        { key: "list", label: "List", Icon: List },
        { key: "board", label: "Board", Icon: KanbanSquare },
        { key: "calendar", label: "Calendar", Icon: CalendarDays },
      ].map(({ key, label, Icon }) => {
        const active = key === (board ? "board" : calendar ? "calendar" : "list");
        return (
          <Link
            key={key}
            href={href(flat, {
              layout: key === "list" ? undefined : key,
              page: undefined,
              // The board's columns are the status; the calendar keeps the list's status filter.
              status: key === "board" ? undefined : flat.status,
              cal: undefined, month: undefined, week: undefined,
            })}
            aria-current={active ? "page" : undefined}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm font-medium",
              active ? "bg-surface text-fg shadow-sm ring-1 ring-line" : "text-muted hover:text-fg",
            )}
          >
            {/* Phones: icons only (the label stays for screen readers). */}
            <Icon className="size-4" aria-hidden /> <span className="sr-only sm:not-sr-only">{label}</span>
          </Link>
        );
      })}
    </div>
  );
  const viewTabs = (
    <nav aria-label="Task views" className="-mx-1 flex min-w-0 flex-1 basis-full gap-1 overflow-x-auto px-1 sm:basis-auto">
      {views.map((v) => {
        const active = v.key === query.view;
        return (
          <Link
            key={v.key}
            href={href(board ? { layout: "board" } : calendar ? { layout: "calendar", cal: flat.cal, month: flat.month, week: flat.week, status: flat.status } : {}, { view: v.key === "mine" ? undefined : v.key })}
            aria-current={active ? "page" : undefined}
            className={cn(
              "-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors",
              active ? "border-accent text-fg" : "border-transparent text-muted hover:border-line-strong hover:text-fg",
            )}
          >
            {v.label}
          </Link>
        );
      })}
    </nav>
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
      <div className="space-y-6">
        <PageHeader title="Tasks" description={`${rows.length} ${rows.length === 1 ? "task" : "tasks"} due this ${mode} · ${view.label.toLowerCase()}`} actions={exportButton} />
        <div className="flex flex-wrap items-end gap-x-3 gap-y-2 border-b border-line">{viewTabs}<div className="order-first ml-auto pb-1.5 sm:order-none">{layoutToggle}</div></div>
        <TaskFilters labels={allLabels} />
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
      <div className="space-y-6">
        <PageHeader title="Tasks" description={`${total} ${total === 1 ? "task" : "tasks"} on the board · ${view.label.toLowerCase()}`} actions={exportButton} />
        <div className="flex flex-wrap items-end gap-x-3 gap-y-2 border-b border-line">{viewTabs}<div className="order-first ml-auto pb-1.5 sm:order-none">{layoutToggle}</div></div>
        <TaskFilters hideStatus labels={allLabels} />
        <TaskBoard cards={cards} counts={data.counts} today={today} actor={actor} />
      </div>
    );
  }

  const { rows, total, labelMap, checklists, allLabels, members } = await withRls(user, async (tx) => {
    const { rows, total } = await listTasks(tx, workspace.id, user.id, query);
    const ids = rows.map((r) => r.id);
    const [labelMap, checklists, allLabels, members] = await Promise.all([
      labelsForTasks(tx, workspace.id, ids),
      checklistSummaries(tx, workspace.id, ids),
      listLabels(tx, workspace.id),
      // Bulk edit's assignee choices: managers assign anyone active; employees only themselves.
      canAssignTask(actor) ? listActiveMemberOptions(tx, workspace.id) : Promise.resolve([]),
    ]);
    return { rows, total, labelMap, checklists, allLabels, members };
  });
  // Bulk edit changes definitions and assignments: owners and admins only
  // (permission model v2). The server checks every task again.
  const selectable = () => isAdmin(actor);
  const pages = Math.max(1, Math.ceil(total / TASK_PAGE_SIZE));
  const filtered = Boolean(query.q || query.priority || query.label || query.status !== "open");

  return (
    <div className="space-y-6">
      <PageHeader title="Tasks" description={`${total} ${total === 1 ? "task" : "tasks"} · ${view.label.toLowerCase()}`} actions={exportButton} />

      <div className="flex flex-wrap items-end gap-x-3 gap-y-2 border-b border-line">{viewTabs}<div className="order-first ml-auto pb-1.5 sm:order-none">{layoutToggle}</div></div>

      <TaskFilters labels={allLabels} />

      <BulkEdit
        items={rows.map((t) => ({ id: t.id, key: `${t.projectKey}-${t.number}`, selectable: selectable() }))}
        members={members}
        canAssignOthers={canAssignTask(actor)}
        canDelete={canDeleteTask(actor)}
      >
      <Card className="overflow-hidden">
        {rows.length === 0 ? (
          filtered ? (
            <EmptyState icon={SearchX} title="No tasks match" description="Try a different search or clear the filters." />
          ) : (
            <EmptyState icon={CircleCheck} title={view.empty} description={query.view === "mine" ? "An owner or admin assigns tasks to you." : undefined} />
          )
        ) : (
          <ItemList>
            {rows.map((t) => (
              <TaskRow
                key={t.id}
                task={t}
                today={today}
                showAssignee={query.view !== "mine"}
                labels={labelMap.get(t.id)}
                checklist={checklists.get(t.id)}
                leading={<BulkCheckbox id={t.id} label={`${t.projectKey}-${t.number} ${t.title}`} selectable={selectable()} />}
              />
            ))}
          </ItemList>
        )}
      </Card>
      </BulkEdit>

      {pages > 1 && (
        <nav aria-label="Pagination" className="flex items-center justify-between text-sm text-muted">
          <p>Page {query.page} of {pages}</p>
          <div className="flex gap-2">
            {query.page > 1 && (
              <ButtonLink href={href(flat, { page: String(query.page - 1) })} variant="secondary" size="sm">
                <ChevronLeft aria-hidden /> Previous
              </ButtonLink>
            )}
            {query.page < pages && (
              <ButtonLink href={href(flat, { page: String(query.page + 1) })} variant="secondary" size="sm">
                Next <ChevronRight aria-hidden />
              </ButtonLink>
            )}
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
        <div className="space-y-6">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-96 rounded-xl" />
        </div>
      }
    >
      <Tasks searchParams={props.searchParams} />
    </Suspense>
  );
}

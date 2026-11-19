import { ChevronLeft, ChevronRight, CircleCheck, Download, KanbanSquare, List, SearchX } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { ItemList, TaskRow } from "@/components/app/work-items";
import { ButtonLink, buttonClass } from "@/components/ui/button";
import { Card, EmptyState, PageHeader, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { canUpdateTask, isAdmin } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { cn } from "@/lib/cn";
import { todayIso } from "@/lib/dashboard/logic";
import { BOARD_COLUMNS } from "@/lib/tasks/board";
import { checklistSummaries } from "@/lib/checklists/data";
import { labelsForTasks, listLabels } from "@/lib/labels/data";
import { TASK_PAGE_SIZE, listBoardTasks, listTasks } from "@/lib/tasks/queries";
import { taskListQuerySchema, type TaskListQuery } from "@/lib/tasks/schemas";

import { TaskBoard, type BoardCardView } from "./task-board";
import { TaskFilters } from "./task-filters";

export const metadata: Metadata = { title: "Tasks · WorkPilot" };

const VIEWS: { key: TaskListQuery["view"]; label: string; empty: string }[] = [
  { key: "mine", label: "Assigned to me", empty: "Nothing assigned to you." },
  { key: "reported", label: "Created by me", empty: "You haven't created any tasks." },
  { key: "unassigned", label: "Up for grabs", empty: "No unassigned tasks." },
  { key: "all", label: "All tasks", empty: "No tasks yet." },
];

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
  const query = taskListQuerySchema.parse(flat);
  const board = flat.layout === "board";
  const { user, actor, workspace } = await requireActiveWorkspace();
  const today = todayIso();
  const view = VIEWS.find((v) => v.key === query.view)!;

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
      ].map(({ key, label, Icon }) => {
        const active = (key === "board") === board;
        return (
          <Link
            key={key}
            href={href(flat, { layout: key === "board" ? "board" : undefined, page: undefined, status: undefined })}
            aria-current={active ? "page" : undefined}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm font-medium",
              active ? "bg-surface text-fg shadow-sm ring-1 ring-line" : "text-muted hover:text-fg",
            )}
          >
            <Icon className="size-4" aria-hidden /> {label}
          </Link>
        );
      })}
    </div>
  );
  const viewTabs = (
    <nav aria-label="Task views" className="-mx-1 flex min-w-0 flex-1 basis-full gap-1 overflow-x-auto px-1 sm:basis-auto">
      {VIEWS.map((v) => {
        const active = v.key === query.view;
        return (
          <Link
            key={v.key}
            href={href(board ? { layout: "board" } : {}, { view: v.key === "mine" ? undefined : v.key })}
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
        canMove: canUpdateTask(actor, t),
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
        <TaskBoard cards={cards} counts={data.counts} today={today} />
      </div>
    );
  }

  const { rows, total, labelMap, checklists, allLabels } = await withRls(user, async (tx) => {
    const { rows, total } = await listTasks(tx, workspace.id, user.id, query);
    const ids = rows.map((r) => r.id);
    const [labelMap, checklists, allLabels] = await Promise.all([
      labelsForTasks(tx, workspace.id, ids),
      checklistSummaries(tx, workspace.id, ids),
      listLabels(tx, workspace.id),
    ]);
    return { rows, total, labelMap, checklists, allLabels };
  });
  const pages = Math.max(1, Math.ceil(total / TASK_PAGE_SIZE));
  const filtered = Boolean(query.q || query.priority || query.label || query.status !== "open");

  return (
    <div className="space-y-6">
      <PageHeader title="Tasks" description={`${total} ${total === 1 ? "task" : "tasks"} · ${view.label.toLowerCase()}`} actions={exportButton} />

      <div className="flex flex-wrap items-end gap-x-3 gap-y-2 border-b border-line">{viewTabs}<div className="order-first ml-auto pb-1.5 sm:order-none">{layoutToggle}</div></div>

      <TaskFilters labels={allLabels} />

      <Card className="overflow-hidden">
        {rows.length === 0 ? (
          filtered ? (
            <EmptyState icon={SearchX} title="No tasks match" description="Try a different search or clear the filters." />
          ) : (
            <EmptyState icon={CircleCheck} title={view.empty} description={query.view === "mine" ? "Check “Up for grabs” for tasks you can take." : undefined} />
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
              />
            ))}
          </ItemList>
        )}
      </Card>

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

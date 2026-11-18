import { ChevronLeft, ChevronRight, CircleCheck, SearchX } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { ItemList, TaskRow } from "@/components/app/work-items";
import { ButtonLink } from "@/components/ui/button";
import { Card, EmptyState, PageHeader, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { cn } from "@/lib/cn";
import { todayIso } from "@/lib/dashboard/logic";
import { TASK_PAGE_SIZE, listTasks } from "@/lib/tasks/queries";
import { taskListQuerySchema, type TaskListQuery } from "@/lib/tasks/schemas";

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
  const { user, workspace } = await requireActiveWorkspace();
  const today = todayIso();
  const { rows, total } = await withRls(user, (tx) => listTasks(tx, workspace.id, user.id, query));
  const view = VIEWS.find((v) => v.key === query.view)!;
  const pages = Math.max(1, Math.ceil(total / TASK_PAGE_SIZE));
  const filtered = Boolean(query.q || query.priority || query.status !== "open");

  return (
    <div className="space-y-6">
      <PageHeader title="Tasks" description={`${total} ${total === 1 ? "task" : "tasks"} · ${view.label.toLowerCase()}`} />

      <nav aria-label="Task views" className="-mx-1 flex gap-1 overflow-x-auto border-b border-line px-1">
        {VIEWS.map((v) => {
          const active = v.key === query.view;
          return (
            <Link
              key={v.key}
              href={href({}, { view: v.key === "mine" ? undefined : v.key })}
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

      <TaskFilters />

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
              <TaskRow key={t.id} task={t} today={today} showAssignee={query.view !== "mine"} />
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

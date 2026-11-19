import { CalendarCheck, ChevronLeft, ChevronRight, CircleAlert } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { ItemList, TaskRow } from "@/components/app/work-items";
import { ButtonLink } from "@/components/ui/button";
import { Badge, Card, CardHeader, PageHeader, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { cn } from "@/lib/cn";
import { todayIso } from "@/lib/dashboard/logic";
import { dayLabel, weekLabel, weekOf } from "@/lib/tasks/board";
import { listWeekTasks } from "@/lib/tasks/queries";

export const metadata: Metadata = { title: "My week · WorkPilot" };

type Search = Promise<{ week?: string }>;

async function Week({ searchParams }: { searchParams: Search }) {
  const { week: param } = await searchParams;
  // Who's signed in first: it reads cookies, so the current date below is
  // computed at request time, never during prerendering.
  const { user, workspace } = await requireActiveWorkspace();
  const today = todayIso();
  const week = weekOf(typeof param === "string" ? param : null, today);
  const isThisWeek = week.start <= today && today <= week.end;
  const data = await withRls(user, (tx) => listWeekTasks(tx, workspace.id, user.id, week, today));
  const dueCount = Object.values(data.byDay).reduce((n, d) => n + d.length, 0);

  return (
    <div className="max-w-4xl space-y-6">
      <PageHeader
        title="My week"
        description={
          <>
            {weekLabel(week)} · {dueCount} due{isThisWeek && data.overdue.length > 0 ? ` · ${data.overdue.length} overdue` : ""} ·{" "}
            {data.doneThisWeek} done
          </>
        }
        actions={
          <nav aria-label="Weeks" className="flex gap-2">
            <ButtonLink href={`/my-week?week=${week.prev}`} variant="secondary" size="sm">
              <ChevronLeft aria-hidden /> Previous
            </ButtonLink>
            {!isThisWeek && (
              <ButtonLink href="/my-week" variant="secondary" size="sm">This week</ButtonLink>
            )}
            <ButtonLink href={`/my-week?week=${week.next}`} variant="secondary" size="sm">
              Next <ChevronRight aria-hidden />
            </ButtonLink>
          </nav>
        }
      />

      {isThisWeek && data.overdue.length > 0 && (
        <Card className="overflow-hidden border-danger/30">
          <CardHeader title="Overdue" description="Open tasks assigned to you that are past their due date." />
          <ItemList>
            {data.overdue.map((t) => (
              <TaskRow key={t.id} task={t} today={today} showAssignee={false} />
            ))}
          </ItemList>
        </Card>
      )}

      <div className="space-y-4">
        {week.days.map((day) => {
          const list = data.byDay[day] ?? [];
          const isToday = day === today;
          const past = day < today;
          return (
            <section key={day} aria-label={dayLabel(day)}>
              {/* Past days with nothing due are quieter, by colour rather than opacity (keeps text contrast). */}
              <h2 className={cn("mb-2 flex items-center gap-2 text-sm font-semibold", past && list.length === 0 ? "text-muted" : "text-fg")}>
                {dayLabel(day)}
                {isToday && <Badge tone="accent">Today</Badge>}
                <span className="text-xs font-normal text-subtle">{list.length === 0 ? "Nothing due" : `${list.length} due`}</span>
              </h2>
              {list.length > 0 && (
                <Card className="overflow-hidden">
                  <ItemList>
                    {list.map((t) => (
                      <TaskRow key={t.id} task={t} today={today} showAssignee={false} />
                    ))}
                  </ItemList>
                </Card>
              )}
            </section>
          );
        })}
      </div>

      {dueCount === 0 && (!isThisWeek || data.overdue.length === 0) && (
        <p className="flex items-center gap-2 text-sm text-muted">
          <CalendarCheck className="size-4" aria-hidden /> Nothing assigned to you is due this week.
        </p>
      )}
      <p className="flex items-center gap-2 text-xs text-subtle">
        <CircleAlert className="size-3.5" aria-hidden /> Weeks run Monday to Sunday. Dates follow UTC, like due dates everywhere in WorkPilot.
      </p>
    </div>
  );
}

export default function MyWeekPage({ searchParams }: { searchParams: Search }) {
  return (
    <Suspense fallback={<div className="max-w-4xl space-y-6"><Skeleton className="h-8 w-40" /><Skeleton className="h-96 rounded-xl" /></div>}>
      <Week searchParams={searchParams} />
    </Suspense>
  );
}

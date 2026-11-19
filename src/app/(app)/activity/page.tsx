import { History, Lock } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { ActivityEntry } from "@/components/app/activity-timeline";
import { Card, EmptyState, PageHeader, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { FEED_PAGE, listActivity } from "@/lib/activity/queries";
import { isManager } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";

export const metadata: Metadata = { title: "Activity · WorkPilot" };

type Search = Promise<{ before?: string }>;

const dayFmt = new Intl.DateTimeFormat("en", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

async function Feed({ searchParams }: { searchParams: Search }) {
  const { before } = await searchParams;
  const { user, actor, workspace } = await requireActiveWorkspace();

  // The workspace-wide feed is a manager+ page. (Employees still see the
  // history of any task or project on its own page; RLS limits every entry
  // to members of this workspace either way.)
  if (!isManager(actor)) {
    return (
      <div className="max-w-3xl space-y-6">
        <PageHeader title="Activity" />
        <Card>
          <EmptyState
            icon={Lock}
            title="Only managers, admins and owners can see the workspace feed"
            description="You can still see the history of any task or project on its own page."
          />
        </Card>
      </div>
    );
  }

  const page = await withRls(user, (tx) => listActivity(tx, workspace.id, { kind: "workspace" }, { before, limit: FEED_PAGE }));
  // Group by day (UTC), newest first.
  const groups: { day: string; items: typeof page.items }[] = [];
  for (const a of page.items) {
    const day = dayFmt.format(new Date(a.createdAt));
    if (groups.at(-1)?.day !== day) groups.push({ day, items: [] });
    groups.at(-1)!.items.push(a);
  }

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title="Activity" description={`Everything that changed in ${workspace.name}, newest first.`} />
      {page.items.length === 0 ? (
        <Card>
          <EmptyState icon={History} title={before ? "No older activity" : "No activity yet"} description="Changes to projects, tasks, comments and files will appear here." />
        </Card>
      ) : (
        groups.map((g) => (
          <section key={g.day} aria-label={g.day}>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-subtle">{g.day}</h2>
            <Card className="p-5 sm:p-6">
              <ol>
                {g.items.map((a, i) => (
                  <ActivityEntry key={a.id} a={a} link last={i === g.items.length - 1} />
                ))}
              </ol>
            </Card>
          </section>
        ))
      )}
      {(before || page.next) && (
        <nav aria-label="Activity pages" className="flex justify-between text-sm">
          {before ? <Link href="/activity" className="font-medium text-accent hover:underline">Newest</Link> : <span />}
          {page.next && (
            <Link href={`/activity?before=${encodeURIComponent(page.next)}`} className="font-medium text-accent hover:underline">
              Older
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}

export default function ActivityPage({ searchParams }: { searchParams: Search }) {
  return (
    <Suspense fallback={<div className="max-w-3xl space-y-6"><Skeleton className="h-8 w-40" /><Skeleton className="h-96 rounded-xl" /></div>}>
      <Feed searchParams={searchParams} />
    </Suspense>
  );
}

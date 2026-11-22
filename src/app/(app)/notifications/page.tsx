import { BellOff, CheckCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { NotificationRow } from "@/components/app/notification-item";
import { Button } from "@/components/ui/button";
import { Card, EmptyState, PageHeader, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { cn } from "@/lib/cn";
import { PAGE_SIZE, countHidden, countUnread, listNotifications, syncDueSoon } from "@/lib/notifications/queries";

import { markAllReadFormAction } from "./actions";

export const metadata: Metadata = { title: "Notifications · WorkPilot" };

type Search = Promise<{ filter?: string; before?: string; gone?: string }>;

async function Notifications({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const unreadOnly = sp.filter === "unread";
  const beforeDate = sp.before ? new Date(sp.before) : undefined;
  const before = beforeDate && !Number.isNaN(beforeDate.getTime()) ? beforeDate : undefined;

  const { user, workspace } = await requireActiveWorkspace();
  await syncDueSoon(user.id, workspace.id);
  const { items, unread, hidden } = await withRls(user, async (tx) => {
    const [items, unread, hidden] = await Promise.all([
      listNotifications(tx, user.id, workspace.id, { limit: PAGE_SIZE + 1, before, unreadOnly }),
      countUnread(tx, user.id, workspace.id),
      countHidden(tx, user.id, workspace.id),
    ]);
    return { items, unread, hidden };
  });
  const hasMore = items.length > PAGE_SIZE;
  const shown = items.slice(0, PAGE_SIZE);
  const base = unreadOnly ? "/notifications?filter=unread" : "/notifications";
  const sep = unreadOnly ? "&" : "?";

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader
        title="Notifications"
        description={unread === 0 ? "You're all caught up." : `${unread} unread`}
        actions={
          <form action={markAllReadFormAction}>
            <Button type="submit" variant="secondary" disabled={unread === 0}>
              <CheckCheck aria-hidden /> Mark all as read
            </Button>
          </form>
        }
      />

      {sp.gone === "1" && (
        <p role="status" className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-fg">
          That notification is about a task you no longer have access to. It may have been reassigned, or moved to
          another department.
        </p>
      )}

      <nav aria-label="Filter notifications" className="flex gap-1">
        {[
          ["All", "/notifications", !unreadOnly],
          ["Unread", "/notifications?filter=unread", unreadOnly],
        ].map(([label, href, active]) => (
          <Link
            key={label as string}
            href={href as string}
            aria-current={active ? "page" : undefined}
            className={cn(
              "rounded-lg px-3 py-1.5 text-sm font-medium",
              active ? "bg-surface text-fg shadow-sm ring-1 ring-line" : "text-muted hover:bg-surface-hover hover:text-fg",
            )}
          >
            {label as string}
          </Link>
        ))}
      </nav>

      <Card>
        {shown.length === 0 ? (
          <EmptyState
            icon={BellOff}
            title={unreadOnly ? "No unread notifications" : before ? "No older notifications" : "No notifications yet"}
            description="You'll be notified when someone assigns you a task, comments on your task or mentions you, and when your tasks are due."
          />
        ) : (
          <ul className="divide-y divide-line p-1">
            {shown.map((n) => (
              <li key={n.id} className="py-0.5">
                <NotificationRow n={n} />
              </li>
            ))}
          </ul>
        )}
      </Card>

      {(hasMore || before) && (
        <div className="flex justify-between text-sm">
          {before ? <Link href={base} className="font-medium text-accent hover:underline">Newest</Link> : <span />}
          {hasMore && (
            <Link
              href={`${base}${sep}before=${encodeURIComponent(shown[shown.length - 1].createdAt.toISOString())}`}
              className="font-medium text-accent hover:underline"
            >
              Older
            </Link>
          )}
        </div>
      )}
      {hidden > 0 && (
        <p className="text-xs text-muted">
          {hidden} {hidden === 1 ? "notification is" : "notifications are"} hidden because {hidden === 1 ? "it's" : "they're"} about tasks you no longer have
          access to.
        </p>
      )}
    </div>
  );
}

export default function NotificationsPage({ searchParams }: { searchParams: Search }) {
  return (
    <Suspense
      fallback={<div className="max-w-3xl space-y-6"><Skeleton className="h-8 w-48" /><Skeleton className="h-64 rounded-xl" /></div>}
    >
      <Notifications searchParams={searchParams} />
    </Suspense>
  );
}

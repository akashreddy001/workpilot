import type { Metadata } from "next";
import { Suspense } from "react";
import { z } from "zod";

import { Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { todayIso } from "@/lib/dashboard/logic";
import { inboxDetails } from "@/lib/notifications/inbox";
import { PAGE_SIZE, countHidden, countUnread, listNotifications, syncDueSoon } from "@/lib/notifications/queries";

import { Inbox } from "./inbox";
import "../dashboard/today.css";
import "./inbox.css";

export const metadata: Metadata = { title: "Inbox · WorkPilot" };

type Search = Promise<Partial<Record<"filter" | "before" | "gone" | "n", string | string[]>>>;

const idOrNull = (v: unknown) => z.uuid().safeParse(v).data ?? null;

async function Notifications({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const unreadOnly = sp.filter === "unread";
  const before = idOrNull(sp.before);
  const openId = idOrNull(sp.n);

  const { user, workspace } = await requireActiveWorkspace();
  await syncDueSoon(user.id, workspace.id);
  const { items, hasMore, unread, hidden, details } = await withRls(user, async (tx) => {
    const [rows, unread, hidden] = await Promise.all([
      listNotifications(tx, user.id, workspace.id, { limit: PAGE_SIZE + 1, before: before ?? undefined, unreadOnly }),
      countUnread(tx, user.id, workspace.id),
      countHidden(tx, user.id, workspace.id),
    ]);
    const items = rows.slice(0, PAGE_SIZE);
    return { items, hasMore: rows.length > PAGE_SIZE, unread, hidden, details: await inboxDetails(tx, workspace.id, items) };
  });
  const base = unreadOnly ? "/notifications?filter=unread" : "/notifications";

  return (
    <>
      {sp.gone === "1" && (
        <p role="status" className="mb-4 rounded-xl bg-surface-2 px-4 py-3 text-sm text-fg">
          That notification is about a task you no longer have access to. It may have been reassigned, or moved to
          another department.
        </p>
      )}
      <Inbox
        key={`${unreadOnly}-${before}-${openId}`}
        items={items}
        unread={unread}
        unreadOnly={unreadOnly}
        openId={openId}
        paging={{ newest: before ? base : null, older: hasMore ? `${base}${unreadOnly ? "&" : "?"}before=${items[items.length - 1].id}` : null }}
        {...details}
        me={user.id}
        today={todayIso()}
      />
      {hidden > 0 && (
        <p className="mt-5 text-xs text-muted">
          {hidden} {hidden === 1 ? "notification is" : "notifications are"} hidden because {hidden === 1 ? "it's" : "they're"} about tasks you no longer have
          access to.
        </p>
      )}
    </>
  );
}

export default function NotificationsPage({ searchParams }: { searchParams: Search }) {
  return (
    <Suspense fallback={<div className="space-y-6 pt-2"><Skeleton className="h-9 w-32" /><Skeleton className="h-96 rounded-2xl" /></div>}>
      <Notifications searchParams={searchParams} />
    </Suspense>
  );
}

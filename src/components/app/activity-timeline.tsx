"use client";

import { History, LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";

import { loadActivityAction } from "@/app/(app)/activity/actions";
import { Avatar } from "@/components/ui/display";
import { timeAgo } from "@/lib/dashboard/logic";
import type { ActivityItem, ActivityPage, ActivityScope } from "@/lib/activity/queries";

const exact = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

function Entry({ a, link, last = false }: { a: ActivityItem; link: boolean; last?: boolean }) {
  const at = new Date(a.createdAt);
  const deleted = a.action === "task_deleted" || a.action === "project_deleted";
  const href = a.taskId ? `/tasks/${a.taskId}` : `/projects/${a.projectId}`;
  return (
    <li className="relative flex gap-3 pb-5 last:pb-0">
      {!last && <span aria-hidden className="absolute bottom-0 left-3 top-7 w-px bg-line" />}
      <Avatar name={a.actorName} seed={a.actorId ?? undefined} size="sm" className="relative mt-0.5" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="break-words text-[14.5px] leading-snug text-fg">
          <span className="font-medium">{a.actorName}</span>{" "}
          {link && !deleted ? (
            <Link href={href} className="text-muted hover:text-fg hover:underline">{a.text}</Link>
          ) : (
            <span className="text-muted">{a.text}</span>
          )}
        </p>
        <time dateTime={a.createdAt} title={`${exact.format(at)} UTC`} className="text-[12.5px] text-subtle" suppressHydrationWarning>
          {timeAgo(at)}
        </time>
      </div>
    </li>
  );
}

/**
 * A task or project timeline: oldest at the top (chronological), the latest
 * page first, with "Show earlier activity" loading older pages above.
 */
export function ActivityTimeline({ scope, initial, linkEntries = false }: { scope: ActivityScope; initial: ActivityPage; linkEntries?: boolean }) {
  // Kept newest-first like the server pages; reversed when rendered.
  const [items, setItems] = useState(initial.items);
  const [next, setNext] = useState(initial.next);
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState(false);

  // A server refresh (e.g. after a status change) brings new initial entries.
  const [prevInitial, setPrevInitial] = useState(initial);
  if (initial !== prevInitial) {
    setPrevInitial(initial);
    setItems(initial.items);
    setNext(initial.next);
  }

  const loadEarlier = () =>
    start(async () => {
      if (!next) return;
      try {
        const page = await loadActivityAction(scope, next);
        setItems((xs) => [...xs, ...page.items.filter((p) => !xs.some((x) => x.id === p.id))]);
        setNext(page.next);
        setFailed(false);
      } catch {
        setFailed(true);
      }
    });

  if (items.length === 0) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted">
        <History className="size-4" aria-hidden /> No activity yet.
      </p>
    );
  }

  return (
    <div>
      {next && (
        <div className="mb-4">
          <button
            type="button"
            onClick={loadEarlier}
            disabled={pending}
            className="inline-flex items-center gap-1.5 rounded-lg text-sm font-medium text-accent hover:underline disabled:text-subtle"
          >
            {pending && <LoaderCircle className="size-3.5 animate-spin" aria-hidden />}
            {pending ? "Loading…" : "Show earlier activity"}
          </button>
          {failed && <p className="mt-1 text-xs text-danger" role="alert">Couldn&apos;t load earlier activity. Try again.</p>}
        </div>
      )}
      <ol aria-label="Activity, oldest first">
        {[...items].reverse().map((a, i, all) => (
          <Entry key={a.id} a={a} link={linkEntries} last={i === all.length - 1} />
        ))}
      </ol>
    </div>
  );
}

export { Entry as ActivityEntry };

"use client";

import { ChevronRight, CornerUpLeft, ListChecks } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, useSyncExternalStore, useTransition } from "react";

import { StatusDot } from "@/components/app/status-dot";
import { Avatar } from "@/components/ui/display";
import { cn } from "@/lib/cn";
import { PRIORITY_LABEL, STATUS_LABEL, timeAgo } from "@/lib/dashboard/logic";
import { shortNotification } from "@/lib/notifications/format";
import { KIND, inboxTag, isConversation, type InboxTask } from "@/lib/notifications/inbox-logic";
import type { NotificationItem } from "@/lib/notifications/queries";

import { Mark } from "../dashboard/rows";
import { CommentBody } from "../tasks/[taskId]/comments";
import { first } from "../tasks/[taskId]/panel-controls";
import { markReadAction } from "./actions";
import { Sender } from "./sender";

// The same width as in inbox.css: the list and the open notification side by side.
const WIDE = "(min-width: 1000px)";
const onWide = (changed: () => void) => {
  const m = window.matchMedia(WIDE);
  m.addEventListener("change", changed);
  return () => m.removeEventListener("change", changed);
};

// The same order as the database's.
const newestFirst = (a: NotificationItem, b: NotificationItem) => +new Date(b.createdAt) - +new Date(a.createdAt) || (a.id < b.id ? 1 : -1);

type Context = { tasks: Record<string, InboxTask>; names: Record<string, string>; me: string; today: string };

function Time({ at }: { at: Date | string }) {
  const d = new Date(at);
  // Relative time can differ by a minute between server render and hydration.
  return <time dateTime={d.toISOString()} title={d.toUTCString()} suppressHydrationWarning>{timeAgo(d)}</time>;
}

function TaskCard({ task, today }: { task: InboxTask; today: string }) {
  return (
    <div className="ib-task">
      <div className="min-w-0 flex-1">
        <Link href={`/tasks/${task.id}`} scroll={false} className="ib-tt">{task.title}</Link>
        <p className="td-m">
          <span><StatusDot status={task.status} /> {STATUS_LABEL[task.status]}</span>
          {task.status !== "in_review" && task.status !== "done" && <Mark task={task} today={today} />}
          <span>{PRIORITY_LABEL[task.priority]} priority</span>
          {task.items > 0 && <span><ListChecks aria-hidden /> {task.itemsDone}/{task.items}<span className="sr-only"> checklist items done</span></span>}
        </p>
      </div>
      <ChevronRight aria-hidden />
    </div>
  );
}

/** What it's about: the task, then the conversation, the reviewer's words or the task's description. */
function Body({ n, task, names, me, today }: { n: NotificationItem; task: InboxTask } & Omit<Context, "tasks">) {
  const talk = isConversation(n.type);
  const reply = inboxTag(n, task, me)?.text === "Reply needed";
  const quote = n.note ?? (n.type === "task_assigned" ? task.description : null);
  return (
    <>
      <TaskCard task={task} today={today} />
      {talk && task.thread.length > 0 && (
        <>
          <p className="ib-sec">Conversation{task.comments > task.thread.length && ` · ${task.thread.length} of ${task.comments}`}</p>
          <ul className="ib-thread">
            {task.thread.map((c) => (
              <li key={c.id} className={cn(c.id === n.commentId && "hl")}>
                <Avatar name={c.author} seed={c.authorId ?? undefined} size="sm" />
                <div>
                  <small><b>{c.authorId === me ? "You" : c.author}</b> · <Time at={c.at} /></small>
                  <p><CommentBody body={c.body} names={names} /></p>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {quote && (
        <>
          <p className="ib-sec">{n.note ? "Feedback" : "Description"}</p>
          <p className="ib-quote">{quote}</p>
        </>
      )}
      {(talk || n.type === "task_rejected") && (
        <Link href={`/tasks/${task.id}#new-comment`} scroll={false} className="ib-reply">
          <CornerUpLeft aria-hidden />
          {reply ? `Reply to ${first(shortNotification(n).who ?? "them")} in the task conversation` : "Open the task conversation"}
        </Link>
      )}
    </>
  );
}

/**
 * The list, and the open notification: beside it on wide screens (the newest
 * one to begin with), unfolding inside the list on phones. Whatever is open
 * is marked as read.
 */
export function Inbox({ items, unread, unreadOnly, openId, paging, tasks, names, me, today }: Context & {
  items: NotificationItem[];
  unread: number;
  unreadOnly: boolean;
  /** Chosen on another page (Recent on Today). */
  openId: string | null;
  paging: { newest: string | null; older: string | null };
}) {
  const wide = useSyncExternalStore(onWide, () => window.matchMedia(WIDE).matches, () => true);
  const [sel, setSel] = useState<string | null>(openId);
  // Opened here: read at once, without waiting for the server.
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  // The unread list keeps what you open until you leave it.
  const [kept, setKept] = useState({ items, tasks });
  const [clearing, clear] = useTransition();

  const fresh = new Set(items.map((n) => n.id));
  const list = unreadOnly ? [...items, ...kept.items.filter((n) => !fresh.has(n.id)).map((n) => ({ ...n, read: true }))].sort(newestFirst) : items;
  const taskOf = (n: NotificationItem) => tasks[n.taskId] ?? kept.tasks[n.taskId];
  const shown = list.filter(taskOf);

  // Wide: stays on the first one shown at the start, even when newer ones arrive.
  const [start] = useState(items[0]?.id);
  const current = wide ? (shown.find((n) => n.id === (sel ?? start)) ?? shown[0]) : shown.find((n) => n.id === sel);
  const currentId = current?.id;
  const unopened = current ? !current.read : false;

  useEffect(() => {
    // The first render assumes a wide screen; on a phone nothing is open yet.
    if (!currentId || !unopened || window.matchMedia(WIDE).matches !== wide) return;
    void markReadAction([currentId]);
  }, [currentId, unopened, wide]);

  const choose = (id: string) => {
    setSeen((s) => new Set([...s, id, ...(currentId ? [currentId] : [])]));
    setSel(!wide && sel === id ? null : id);
  };

  const context = { names, me, today };
  return (
    <>
      <header className="td-head ib-head">
        <div>
          <h1>Inbox</h1>
          <p className="td-lead" role="status">{unread > 0 ? <b>{unread} unread</b> : "You’re up to date."}</p>
        </div>
        <div className="ib-tools">
          {(unread > 0 || unreadOnly) && <Link href={unreadOnly ? "/notifications" : "/notifications?filter=unread"} className="td-tbtn">{unreadOnly ? "Show all" : "Show unread"}</Link>}
          {unread > 0 && (
            <button type="button" className="td-tbtn" disabled={clearing} onClick={() => clear(async () => { await markReadAction(); setKept({ items: [], tasks: {} }); })}>
              Mark all as read
            </button>
          )}
        </div>
      </header>

      {shown.length === 0 ? (
        <div className="td-list ib-empty">
          <b>{unreadOnly ? "Nothing unread" : paging.newest ? "Nothing older" : "Nothing here yet"}</b>
          Mentions, assignments and reviews arrive here.
        </div>
      ) : (
        <div className="ib-box">
          <ul className="td-list ib-list" aria-label="Notifications">
            {shown.map((n) => {
              const task = taskOf(n);
              const { who, verb } = shortNotification(n);
              const tag = inboxTag(n, task, me);
              const open = n.id === currentId;
              const read = n.read || open || seen.has(n.id);
              return (
                <li key={n.id} className={cn("ib", !read && "unread", open && !wide && "open")}>
                  <button type="button" className="ib-h" onClick={() => choose(n.id)} {...(wide ? { "aria-pressed": open } : { "aria-expanded": open })}>
                    <span className="ib-dot">{!read && <span className="sr-only">Unread: </span>}</span>
                    <Sender n={n} />
                    <span className="ib-t">
                      <span className="l1">{who && <b>{first(who)}</b>} {verb}</span>
                      <span className="l2">{task.title}</span>
                      {tag && <span className={`ib-k ${tag.tone}`}>{tag.text}</span>}
                    </span>
                    <Time at={n.createdAt} />
                  </button>
                  {!wide && (
                    <div className="ib-x">
                      <div><div className="ib-c"><Body n={n} task={task} {...context} /></div></div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {wide && current && (
            <section key={current.id} className={cn("ib-detail", sel && "swap")} aria-label="Notification">
              <div className="ib-dh">
                <Sender n={current} />
                <div>
                  <h2>{shortNotification(current).who && <b>{shortNotification(current).who}</b>} {shortNotification(current).verb}</h2>
                  <p>{KIND[current.type]} · <Time at={current.createdAt} /></p>
                </div>
              </div>
              <Body n={current} task={taskOf(current)} {...context} />
            </section>
          )}
        </div>
      )}

      {(paging.newest || paging.older) && (
        <nav aria-label="More notifications" className="ib-more">
          {paging.newest && <Link href={paging.newest} className="td-tbtn">Newest</Link>}
          {paging.older && <Link href={paging.older} className="td-tbtn ml-auto">Older</Link>}
        </nav>
      )}
    </>
  );
}

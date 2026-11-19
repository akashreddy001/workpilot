"use client";

import { Bell, CheckCheck } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";

import { markReadAction } from "@/app/(app)/notifications/actions";
import { cn } from "@/lib/cn";
import type { NotificationItem } from "@/lib/notifications/queries";

import { NotificationRow } from "./notification-item";

const POLL_MS = 60_000;

type Feed = { unread: number; items: NotificationItem[] };

async function fetchFeed(withItems: boolean): Promise<Feed | null> {
  try {
    const res = await fetch(`/notifications/feed${withItems ? "?items=1" : ""}`, { cache: "no-store" });
    if (!res.ok || !res.headers.get("content-type")?.includes("application/json")) return null;
    return (await res.json()) as Feed;
  } catch {
    return null;
  }
}

/**
 * The unread count, shared by every bell on the page (desktop sidebar and
 * mobile top bar). Starts from the layout's count, then refreshes on
 * navigation and every minute while the tab is visible.
 */
export function useUnreadCount(initial: number) {
  const [unread, setUnread] = useState(initial);
  // A server refresh (e.g. "Mark all as read" on the page) sends a new count.
  const [prevInitial, setPrevInitial] = useState(initial);
  if (initial !== prevInitial) {
    setPrevInitial(initial);
    setUnread(initial);
  }
  const pathname = usePathname();
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false; // the layout's count is fresh on first render
      return;
    }
    fetchFeed(false).then((d) => d && setUnread(d.unread));
  }, [pathname]);

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") fetchFeed(false).then((d) => d && setUnread(d.unread));
    };
    const t = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  return [unread, setUnread] as const;
}

/** Bell with unread count; opening it loads the latest few notifications. */
export function NotificationBell({
  unread,
  setUnread,
  align = "start",
}: {
  unread: number;
  setUnread: (n: number) => void;
  align?: "start" | "end";
}) {
  const [items, setItems] = useState<NotificationItem[] | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    fetchFeed(true).then((d) => {
      if (!d) return setItems([]);
      setUnread(d.unread);
      setItems(d.items);
    });
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, setUnread]);

  // Focus the panel's first link once items have loaded.
  useEffect(() => {
    if (open && items) panelRef.current?.querySelector<HTMLElement>("a,button")?.focus();
  }, [open, items]);

  const markAll = () =>
    startTransition(async () => {
      const { ok } = await markReadAction();
      if (!ok) return;
      setUnread(0);
      setItems((xs) => xs?.map((n) => ({ ...n, read: true })) ?? xs);
    });

  const label = unread > 0 ? `Notifications, ${unread} unread` : "Notifications";

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="relative inline-flex size-9 items-center justify-center rounded-lg text-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)]"
      >
        <Bell className="size-[18px]" aria-hidden />
        {unread > 0 && (
          <span
            aria-hidden
            className="absolute -right-0.5 -top-0.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-accent-solid px-1 text-[10px] font-semibold leading-[18px] text-accent-fg ring-2 ring-surface"
          >
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      {open && (
        <div
          ref={panelRef}
          id={id}
          role="dialog"
          aria-label="Notifications"
          className={cn(
            "absolute top-full z-50 mt-2 w-[min(24rem,calc(100vw-2rem))] rounded-xl border border-line bg-surface shadow-lg animate-pop-in",
            align === "end" ? "right-0" : "left-0",
          )}
        >
          <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
            <p className="text-sm font-semibold text-fg">Notifications</p>
            <button
              type="button"
              onClick={markAll}
              disabled={pending || unread === 0}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-accent hover:bg-accent-soft disabled:cursor-not-allowed disabled:text-subtle disabled:hover:bg-transparent"
            >
              <CheckCheck className="size-3.5" aria-hidden /> Mark all read
            </button>
          </div>
          <div className="max-h-[min(28rem,70vh)] overflow-y-auto p-1">
            {items === null ? (
              <p className="px-3 py-6 text-center text-sm text-muted" role="status">Loading…</p>
            ) : items.length === 0 ? (
              <p className="px-3 py-6 text-center text-sm text-muted">You&apos;re all caught up.</p>
            ) : (
              <ul>
                {items.map((n) => (
                  <li key={n.id}>
                    <NotificationRow n={n} compact onOpen={() => setOpen(false)} />
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="border-t border-line p-1">
            <Link
              href="/notifications"
              onClick={() => setOpen(false)}
              className="block rounded-lg px-3 py-2 text-center text-sm font-medium text-accent hover:bg-surface-hover"
            >
              View all notifications
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

const POLL_MS = 60_000;

async function fetchUnread(): Promise<number | null> {
  try {
    const res = await fetch("/notifications/feed", { cache: "no-store" });
    if (!res.ok || !res.headers.get("content-type")?.includes("application/json")) return null;
    return ((await res.json()) as { unread: number }).unread;
  } catch {
    return null;
  }
}

/**
 * The unread count on the Inbox tab. Starts from the layout's count, then
 * refreshes on navigation and every minute while the tab is visible. When it
 * changed, something happened: pages kept in the browser are loaded again, so
 * the Inbox never lags behind its own count.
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
  const router = useRouter();
  const latest = useRef(unread);
  useEffect(() => {
    latest.current = unread;
  }, [unread]);
  const check = useCallback(async () => {
    const n = await fetchUnread();
    if (n === null || n === latest.current) return;
    setUnread(n);
    router.refresh();
  }, [router]);
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false; // the layout's count is fresh on first render
      return;
    }
    void check();
  }, [pathname, check]);

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") void check();
    };
    const t = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [check]);

  return unread;
}

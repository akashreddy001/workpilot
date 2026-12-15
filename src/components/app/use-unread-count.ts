"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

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
 * refreshes on navigation and every minute while the tab is visible.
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
    fetchUnread().then((n) => n !== null && setUnread(n));
  }, [pathname]);

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") fetchUnread().then((n) => n !== null && setUnread(n));
    };
    const t = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  return unread;
}

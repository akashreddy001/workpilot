"use client";

import Link from "next/link";

import { shortNotification } from "@/lib/notifications/format";
import type { NotificationItem } from "@/lib/notifications/queries";

import { Sender } from "../notifications/sender";

/** The latest news about your work. Each opens in the Inbox. */
export function RecentCard({ items }: { items: NotificationItem[] }) {
  if (items.length === 0) return null;
  return (
    <section className="td-card" aria-label="Recent">
      <h2>Recent <Link href="/notifications" className="td-tbtn ml-auto">Inbox</Link></h2>
      <ul>
        {items.map((n) => {
          const { who, verb } = shortNotification(n);
          return (
            <li key={n.id}>
              <Link href={`/notifications?n=${n.id}`} className="td-rrow">
                <Sender n={n} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block">{who && <b>{who.split(/\s+/)[0]}</b>} {verb}</span>
                  <small className="block truncate">{n.taskTitle}</small>
                </span>
                {!n.read && <span className="td-new"><span className="sr-only">Unread</span></span>}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

import { AtSign, CalendarClock, CircleCheck, ClipboardCheck, MessageSquare, RotateCcw, Undo2, UserPlus, type LucideIcon } from "lucide-react";

import { timeAgo, todayIso } from "@/lib/dashboard/logic";
import { cn } from "@/lib/cn";
import { describeNotification } from "@/lib/notifications/format";
import type { NotificationItem } from "@/lib/notifications/queries";

const ICON: Record<NotificationItem["type"], LucideIcon> = {
  task_assigned: UserPlus,
  task_comment: MessageSquare,
  mention: AtSign,
  task_due_soon: CalendarClock,
  task_submitted: ClipboardCheck,
  task_approved: CircleCheck,
  task_rejected: Undo2,
  task_reopened: RotateCcw,
};

/** One notification row, linking through /notifications/[id]/open (marks it read, then opens the task). */
export function NotificationRow({ n, compact = false, onOpen }: { n: NotificationItem; compact?: boolean; onOpen?: () => void }) {
  const Icon = ICON[n.type];
  const { headline, detail } = describeNotification(n, todayIso());
  const createdAt = new Date(n.createdAt);
  return (
    <a
      href={`/notifications/${n.id}/open`}
      onClick={onOpen}
      className={cn(
        "flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-surface-hover focus:bg-surface-hover focus:outline-none",
        !n.read && "bg-accent-soft/40",
      )}
    >
      <span
        className={cn(
          "mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full",
          n.type === "task_due_soon" ? "bg-warning-soft text-warning" : "bg-surface-2 text-muted",
        )}
      >
        <Icon className="size-3.5" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn("block text-sm text-fg", compact && "line-clamp-2", !n.read && "font-medium")}>{headline}</span>
        {detail && <span className={cn("mt-0.5 block text-xs text-muted", compact ? "line-clamp-1" : "line-clamp-2")}>{detail}</span>}
        <time dateTime={createdAt.toISOString()} className="mt-0.5 block text-xs text-subtle" suppressHydrationWarning>
          {timeAgo(createdAt)}
        </time>
      </span>
      {!n.read && (
        <span className="mt-2 size-2 shrink-0 rounded-full bg-accent">
          <span className="sr-only">Unread</span>
        </span>
      )}
    </a>
  );
}

import { CalendarClock } from "lucide-react";

import { Avatar } from "@/components/ui/display";
import { cn } from "@/lib/cn";
import { shortNotification } from "@/lib/notifications/format";
import type { NotificationItem } from "@/lib/notifications/queries";

/** Who a notification is from: the person, or a clock for reminders. */
export function Sender({ n, size = "md" }: { n: Pick<NotificationItem, "type" | "actorId" | "actorName">; size?: "sm" | "md" }) {
  const { who } = shortNotification(n);
  if (who) return <Avatar name={who} seed={n.actorId ?? undefined} size={size} className={size === "md" ? "size-9! text-[12.5px]!" : undefined} />;
  return (
    <span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center rounded-full bg-warning-soft text-warning", size === "md" ? "size-9" : "size-6")}>
      <CalendarClock className="size-[48%]" />
    </span>
  );
}

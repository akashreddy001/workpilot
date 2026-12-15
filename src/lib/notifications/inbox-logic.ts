import type { TodayTask } from "@/lib/dashboard/today";

import type { NotificationItem, NotificationType } from "./queries";

export type InboxComment = { id: string; authorId: string | null; author: string; at: string; body: string };

/** What the Inbox shows about a notification's task. */
export type InboxTask = TodayTask & {
  /** Submitted, and this person may review it. */
  reviewable: boolean;
  /** The latest few comments, oldest first, plus any a notification is about. Empty when no notification needs them. */
  thread: InboxComment[];
};

export const KIND: Record<NotificationType, string> = {
  task_assigned: "Assignment",
  task_comment: "Comment",
  mention: "Mention",
  task_due_soon: "Reminder",
  task_submitted: "Review request",
  task_approved: "Approved",
  task_rejected: "Changes requested",
  task_reopened: "Reopened",
};

export const isConversation = (type: NotificationType) => type === "mention" || type === "task_comment";

export type InboxTag = { text: string; tone: "need" | "go" };

/** What's still expected of this person, if anything. It goes away once it's done. */
export function inboxTag(n: Pick<NotificationItem, "type">, task: InboxTask, me: string): InboxTag | null {
  const working = task.assigneeId === me && (task.status === "todo" || task.status === "in_progress");
  switch (n.type) {
    case "task_rejected":
      return working && task.sentBack ? { text: "Changes requested", tone: "need" } : null;
    case "task_assigned":
      return working && task.status === "todo" ? { text: "To start", tone: "go" } : null;
    case "mention":
    case "task_comment": {
      const closed = task.status === "done" || task.status === "cancelled";
      return !closed && task.thread.length > 0 && task.thread[task.thread.length - 1].authorId !== me ? { text: "Reply needed", tone: "need" } : null;
    }
    case "task_submitted":
      return task.reviewable ? { text: "To review", tone: "go" } : null;
    default:
      return null;
  }
}

import type { NotificationType } from "./queries";

export type NotificationText = { headline: string; detail: string | null };

type Input = {
  type: NotificationType;
  actorName: string | null;
  taskKey: string;
  taskTitle: string;
  dueDate: string | null;
  preview: string | null;
};

/** One line saying what happened, plus an optional detail line. `today` is YYYY-MM-DD (UTC). */
export function describeNotification(n: Input, today: string): NotificationText {
  const who = n.actorName ?? "Someone";
  const task = `${n.taskKey} ${n.taskTitle}`;
  switch (n.type) {
    case "task_assigned":
      return { headline: `${who} assigned you ${task}`, detail: null };
    case "task_comment":
      return { headline: `${who} commented on ${task}`, detail: n.preview };
    case "mention":
      return { headline: `${who} mentioned you on ${task}`, detail: n.preview };
    case "task_due_soon":
      return {
        headline: `${task} is due ${n.dueDate && n.dueDate <= today ? "today" : "tomorrow"}`,
        detail: null,
      };
    case "task_submitted":
      return { headline: `${who} submitted ${task} for review`, detail: null };
    case "task_approved":
      return { headline: `${who} approved ${task}`, detail: n.preview };
    case "task_rejected":
      return { headline: `${who} requested changes on ${task}`, detail: n.preview };
    case "task_reopened":
      return { headline: `${who} reopened ${task}`, detail: n.preview };
  }
}

/** The same in a few words, for places that show the task's title separately. */
export function shortNotification(n: Pick<Input, "type" | "actorName">): { who: string | null; verb: string } {
  const verb = {
    task_assigned: "assigned you a task",
    task_comment: "commented",
    mention: "mentioned you",
    task_due_soon: "Due soon",
    task_submitted: "sent work for review",
    task_approved: "approved your work",
    task_rejected: "asked for changes",
    task_reopened: "reopened a task",
  }[n.type];
  return { who: n.type === "task_due_soon" ? null : !n.actorName || n.actorName === "Unnamed member" ? "Someone" : n.actorName, verb };
}

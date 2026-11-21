"use client";

import { CircleCheck, MessageSquareWarning, RotateCcw, Undo2 } from "lucide-react";
import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { ActionMessage } from "@/components/ui/feedback";
import { Field, Textarea } from "@/components/ui/field";
import { cn } from "@/lib/cn";

import { reviewTaskAction } from "../actions";

type Decision = "approved" | "rejected" | "reopened";

export type ReviewEntry = {
  id: string;
  decision: Decision;
  note: string | null;
  reviewerName: string | null;
  /** Formatted on the server. */
  when: string;
};

const ENTRY: Record<Decision, { label: string; icon: typeof CircleCheck; tone: string }> = {
  approved: { label: "Approved", icon: CircleCheck, tone: "text-success" },
  rejected: { label: "Changes requested", icon: Undo2, tone: "text-warning" },
  reopened: { label: "Reopened", icon: RotateCcw, tone: "text-accent" },
};

/**
 * The review workflow on a task (migration 0015): approve or request changes
 * while it's In review, reopen once it's Done, and the history of decisions
 * with their feedback. Everyone who can see the task sees the history; only
 * owners and admins who aren't the assignee get the buttons. The server
 * action and the database check the same rules.
 */
export function ReviewPanel({
  taskId,
  status,
  canReview,
  canReopen,
  reviews,
  note,
}: {
  taskId: string;
  status: string;
  canReview: boolean;
  canReopen: boolean;
  reviews: ReviewEntry[];
  /** Why there are no buttons, or what happens next. */
  note?: string;
}) {
  const [mode, setMode] = useState<Decision | null>(null);
  // Close the form once a decision is saved (the page refreshes with the new status).
  const [state, action, pending] = useActionState(async (prev: Awaited<ReturnType<typeof reviewTaskAction>>, fd: FormData) => {
    const result = await reviewTaskAction(prev, fd);
    if (result?.ok) setMode(null);
    return result;
  }, undefined);
  const latest = reviews[0];
  const sentBack = latest?.decision === "rejected" && (status === "in_progress" || status === "todo");
  const noteError = state?.fieldErrors?.note;
  const open = mode !== null;

  return (
    <div className="space-y-4">
      {sentBack && (
        <div className="rounded-lg border border-warning/30 bg-warning-soft px-3 py-2.5 text-sm" role="note">
          <p className="flex items-center gap-1.5 font-medium text-warning">
            <MessageSquareWarning className="size-4" aria-hidden /> Changes requested
            {latest.reviewerName ? ` by ${latest.reviewerName}` : ""}
          </p>
          {latest.note && <p className="mt-1 whitespace-pre-line break-words text-fg">{latest.note}</p>}
          <p className="mt-1.5 text-xs text-muted">Make the changes, then submit the task for review again.</p>
        </div>
      )}

      {canReview && !open && (
        <div className="flex flex-col gap-2">
          <Button type="button" onClick={() => setMode("approved")}>
            <CircleCheck aria-hidden /> Approve
          </Button>
          <Button type="button" variant="secondary" onClick={() => setMode("rejected")}>
            <Undo2 aria-hidden /> Request changes
          </Button>
        </div>
      )}
      {canReopen && !open && (
        <Button type="button" variant="secondary" className="w-full" onClick={() => setMode("reopened")}>
          <RotateCcw aria-hidden /> Reopen task
        </Button>
      )}

      {open && mode && (
        <form key={`${status}-${mode}`} action={action} className="space-y-3">
          <input type="hidden" name="taskId" value={taskId} />
          <input type="hidden" name="decision" value={mode} />
          <Field
            id="review-note"
            label={mode === "rejected" ? "Feedback (required)" : mode === "approved" ? "Note (optional)" : "Reason (optional)"}
            hint={mode === "rejected" ? "Explain what needs to change. The assignee sees this." : "The assignee sees this."}
            error={noteError}
          >
            <Textarea
              id="review-note"
              name="note"
              maxLength={2000}
              required={mode === "rejected"}
              minLength={mode === "rejected" ? 3 : undefined}
              defaultValue={state?.values?.decision === mode ? state.values.note : ""}
              invalid={noteError}
              hasHint
              autoFocus
            />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" variant={mode === "rejected" ? "danger" : "primary"} disabled={pending} className="flex-1">
              {pending ? "Saving…" : mode === "approved" ? "Approve task" : mode === "rejected" ? "Send back" : "Reopen"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setMode(null)} disabled={pending}>
              Cancel
            </Button>
          </div>
        </form>
      )}

      {note && <p className="text-xs text-muted">{note}</p>}
      <ActionMessage state={open ? (state?.error && !noteError ? state : undefined) : state?.ok ? state : undefined} />

      {reviews.length > 0 && (
        <div>
          <h3 className="text-xs font-medium text-muted">Review history</h3>
          <ol className="mt-2 space-y-3">
            {reviews.map((r) => {
              const e = ENTRY[r.decision];
              const Icon = e.icon;
              return (
                <li key={r.id} className="text-sm">
                  <p className="flex items-center gap-1.5">
                    <Icon className={cn("size-4 shrink-0", e.tone)} aria-hidden />
                    <span className="font-medium text-fg">{e.label}</span>
                    <span className="truncate text-muted">by {r.reviewerName ?? "a former member"}</span>
                  </p>
                  <p className="ml-5.5 text-xs text-subtle">{r.when}</p>
                  {r.note && <p className="ml-5.5 mt-1 whitespace-pre-line break-words text-fg/90">{r.note}</p>}
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </div>
  );
}

"use client";

import { ArrowUpRight, MessageSquareText, MoreHorizontal, RotateCcw, Trash2 } from "lucide-react";
import Link from "next/link";
import { useOptimistic, useRef, useState, useTransition, type ReactNode } from "react";

import { useAct } from "@/components/app/toast";
import { StatusDot } from "@/components/app/status-dot";
import { PriorityIcon } from "@/components/app/work-items";
import { Avatar } from "@/components/ui/display";
import { Button } from "@/components/ui/button";
import { PopItem, Popover } from "@/components/ui/popover";
import { PRIORITY_LABEL, STATUS_LABEL } from "@/lib/dashboard/logic";
import type { AssigneeOption } from "@/lib/projects/queries";

import { assignTaskAction, reviewTaskAction, setTaskFieldAction, setTaskStatusAction, type TaskActionState } from "../actions";

type Status = "todo" | "in_progress" | "in_review" | "done" | "cancelled";
export type Priority = "low" | "medium" | "high" | "urgent";
export const PRIORITIES: [Priority, string][] = [["urgent", "Urgent"], ["high", "High"], ["medium", "Medium"], ["low", "Low"]];

const form = (values: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
};
export const first = (name: string) => name.trim().split(/\s+/)[0];
export const toStatus = (taskId: string, status: Status) => () => setTaskStatusAction(undefined, form({ taskId, status }));

/**
 * Run an action with a message; `pending` while it runs. One at a time: more
 * clicks before it's done do nothing. `show` puts the new value on screen at
 * once (useOptimistic); if the action fails, the old one comes back.
 */
export function useRun() {
  const act = useAct();
  const [pending, start] = useTransition();
  const busy = useRef(false);
  const run = (call: () => Promise<TaskActionState>, done: string, undo?: () => Promise<TaskActionState>, show?: () => void) => {
    if (busy.current) return;
    busy.current = true;
    start(async () => {
      show?.();
      try {
        await act(call, done, undo);
      } finally {
        busy.current = false;
      }
    });
  };
  return [run, pending] as const;
}

// ---------- Properties ----------

export function StatusMenu({ taskId, status, options }: { taskId: string; status: Status; options: Status[] }) {
  const [run, pending] = useRun();
  const [shown, show] = useOptimistic(status);
  return (
    <Popover name="Status" field="Status" disabled={pending} triggerClassName="wp-pv" trigger={<><StatusDot status={shown} /> {STATUS_LABEL[shown]}</>}>
      {(close) => (
        <>
          <p className="wp-ttl">Status</p>
          {options.map((to) => (
            <PopItem
              key={to}
              onClick={() => {
                close();
                // A submission can't be taken back by undoing; everything else here can.
                const undoable = to !== "in_review" && status !== "in_review";
                run(toStatus(taskId, to), to === "in_review" ? "Sent for review" : `Moved to ${STATUS_LABEL[to]}`, undoable ? toStatus(taskId, status) : undefined, () => show(to));
              }}
            >
              <StatusDot status={to} /> {STATUS_LABEL[to]}
            </PopItem>
          ))}
        </>
      )}
    </Popover>
  );
}

/** Search and choose a person, or no one. Enter takes the first match. */
export function PeopleList({ people, meId, current, pick }: { people: AssigneeOption[]; meId: string; current: string | null; pick: (to: AssigneeOption | null) => void }) {
  const [q, setQ] = useState("");
  const matches = matchPeople(people, q);
  return (
    <>
      <input
        data-autofocus
        aria-label="Search people"
        placeholder="Assign to…"
        autoComplete="off"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && matches[0]) {
            e.preventDefault();
            pick(matches[0]);
          }
        }}
      />
      <div className="max-h-64 overflow-y-auto" role="menu" aria-label="People">
        {matches.map((p) => (
          <PopItem key={p.userId} checked={p.userId === current} hint={`${p.open} open`} onClick={() => pick(p)}>
            <Avatar name={p.name} seed={p.userId} size="sm" />
            <span className="min-w-0 truncate">{p.name}{p.userId === meId ? " (you)" : ""}</span>
          </PopItem>
        ))}
        {matches.length === 0 && <p className="wp-note">Nobody matches.</p>}
        {!q && <PopItem checked={!current} onClick={() => pick(null)}>No one</PopItem>}
      </div>
    </>
  );
}
export const matchPeople = (people: AssigneeOption[], q: string) => people.filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()));

export function AssigneePicker({ taskId, assignee, people, meId, profileLink, button }: {
  taskId: string;
  assignee: { id: string; name: string } | null;
  people: AssigneeOption[];
  meId: string;
  profileLink: boolean;
  /** A plain button instead of the current value. */
  button?: { text: string; label: string; className: string };
}) {
  const [run, pending] = useRun();
  const [shown, show] = useOptimistic(assignee);
  const assign = (assigneeId: string) => () => assignTaskAction(undefined, form({ taskId, assigneeId }));
  // Undo only to someone this person may choose.
  const canUndo = !assignee || people.some((p) => p.userId === assignee.id);
  const pick = (close: () => void, to: { userId: string; name: string } | null) => {
    close();
    if ((to?.userId ?? null) === (assignee?.id ?? null)) return;
    run(assign(to?.userId ?? ""), to ? `Assigned to ${first(to.name)}` : "Unassigned", canUndo ? assign(assignee?.id ?? "") : undefined, () => show(to && { id: to.userId, name: to.name }));
  };
  return (
    <Popover
      name="Assign to"
      role="dialog"
      field={button ? undefined : "Assignee"}
      label={button?.label}
      disabled={pending}
      triggerClassName={button?.className ?? "wp-pv"}
      trigger={button ? (shown ? first(shown.name) : button.text) : shown ? <><Avatar name={shown.name} seed={shown.id} size="sm" /> <span className="truncate">{shown.name}</span></> : "Unassigned"}
    >
      {(close) => (
        <>
          <PeopleList people={people} meId={meId} current={assignee?.id ?? null} pick={(to) => pick(close, to)} />
          {assignee && profileLink && (
            <Link href={`/people/${assignee.id}`} className="wp-it text-muted">View {first(assignee.name)}’s profile</Link>
          )}
        </>
      )}
    </Popover>
  );
}

export const showDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** Common due dates, or any other. "" means none. */
export function DueList({ due, today, set }: { due: string | null; today: string; set: (to: string) => void }) {
  const plus = (n: number) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  const toFriday = (5 - weekday + 7) % 7;
  const choices: [string, number][] = [["Today", 0], ["Tomorrow", 1], ...(toFriday > 1 ? ([["Friday", toFriday]] as [string, number][]) : []), ["Next week", 7]];
  return (
    <>
      <p className="wp-ttl">Due</p>
      {choices.map(([l, n]) => (
        <PopItem key={l} hint={showDay(plus(n))} onClick={() => set(plus(n))}>{l}</PopItem>
      ))}
      <PopItem onClick={() => set("")}>No due date</PopItem>
      <form
        className="flex items-center gap-2 p-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          const v = String(new FormData(e.currentTarget).get("date") ?? "");
          if (v) set(v);
        }}
      >
        <input type="date" name="date" aria-label="Pick a date" defaultValue={due ?? today} />
        <Button type="submit" size="sm">Set</Button>
      </form>
    </>
  );
}

export function DueMenu({ taskId, due, today, children }: { taskId: string; due: string | null; today: string; children: ReactNode }) {
  const [run, pending] = useRun();
  const [shown, show] = useOptimistic(due);
  const set = (close: () => void, to: string) => {
    close();
    if (to === (due ?? "")) return;
    run(() => setTaskFieldAction(taskId, { dueDate: to }), to ? `Due ${showDay(to)}` : "Due date removed", () => setTaskFieldAction(taskId, { dueDate: due ?? "" }), () => show(to || null));
  };
  return (
    <Popover name="Due date" field="Due date" disabled={pending} triggerClassName="wp-pv" trigger={shown === due ? children : shown ? showDay(shown) : "None"}>
      {(close) => <DueList due={due} today={today} set={(to) => set(close, to)} />}
    </Popover>
  );
}

export function PriorityMenu({ taskId, priority, children }: { taskId: string; priority: Priority; children: ReactNode }) {
  const [run, pending] = useRun();
  const [shown, show] = useOptimistic(priority);
  return (
    <Popover name="Priority" field="Priority" disabled={pending} triggerClassName="wp-pv" trigger={shown === priority ? children : <><PriorityIcon priority={shown} /> <span aria-hidden>{PRIORITY_LABEL[shown]}</span></>}>
      {(close) => (
        <>
          <p className="wp-ttl">Priority</p>
          {PRIORITIES.map(([v, l]) => (
            <PopItem
              key={v}
              checked={v === priority}
              onClick={() => {
                close();
                if (v !== priority) run(() => setTaskFieldAction(taskId, { priority: v }), `${l} priority`, () => setTaskFieldAction(taskId, { priority }), () => show(v));
              }}
            >
              {l}
            </PopItem>
          ))}
        </>
      )}
    </Popover>
  );
}

// ---------- Review ----------

type Decision = "approved" | "rejected" | "reopened";

/** Feedback for changes (required), or an optional note when approving or reopening. */
export function NoteForm({ taskId, decision, title, submit, done, close }: { taskId: string; decision: Decision; title: string; submit: string; done: (to: Status) => string; close: () => void }) {
  const act = useAct();
  const [note, setNote] = useState("");
  const [to, setTo] = useState<"in_progress" | "todo">("in_progress");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const required = decision === "rejected";
  const ready = !required || note.trim().length >= 3;
  const send = () => {
    if (!ready || pending) return;
    start(async () => {
      const r = await act(() => reviewTaskAction(undefined, form({ taskId, decision, note, returnTo: to })), done(to));
      if (r?.error) setError(r.error);
      else close();
    });
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); send(); }}>
      <p className="wp-ttl">{title}</p>
      <textarea
        data-autofocus
        aria-label={required ? "Feedback (required)" : "Note (optional)"}
        maxLength={2000}
        value={note}
        placeholder={required ? "Explain what needs to improve" : "The assignee sees this"}
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
      />
      {required && (
        <fieldset className="wp-ret">
          <legend>Return to</legend>
          <div>
            {(["in_progress", "todo"] as const).map((v) => (
              <label key={v}>
                <input type="radio" name="returnTo" value={v} checked={to === v} onChange={() => setTo(v)} className="sr-only" />
                {STATUS_LABEL[v]}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {error && <p role="alert" className="wp-note text-danger">{error}</p>}
      <Button type="submit" disabled={!ready || pending} className="w-full">{pending ? "Saving…" : submit}</Button>
    </form>
  );
}

type Boxed = { taskId: string; className: string; label?: string; trigger: ReactNode; disabled?: boolean };

/** Asks for feedback, then sends the work back. */
export function RequestChanges({ taskId, who, ...box }: Boxed & { who: string }) {
  return (
    <Popover role="dialog" name="Request changes" triggerClassName={box.className} label={box.label} disabled={box.disabled} trigger={box.trigger}>
      {(close) => (
        <NoteForm taskId={taskId} decision="rejected" title={`What should ${who} change?`} submit="Send back" done={(to) => `Sent back to ${who}, ${STATUS_LABEL[to]}`} close={close} />
      )}
    </Popover>
  );
}

export const submitTask = (taskId: string, openItems: number) =>
  [toStatus(taskId, "in_review"), openItems ? `Sent for review with ${openItems} checklist ${openItems > 1 ? "items" : "item"} open` : "Sent for review"] as const;

/** Submitting locks the task, so this asks first. */
export function SubmitConfirm({ taskId, openItems, ...box }: Boxed & { openItems: number }) {
  const [run, pending] = useRun();
  return (
    <Popover role="dialog" name="Submit for review?" triggerClassName={box.className} label={box.label} disabled={box.disabled || pending} trigger={box.trigger}>
      {(close) => (
        <>
          <p className="wp-ttl">Submit for review?</p>
          <p className="wp-note">
            {openItems > 0 && `${openItems} checklist ${openItems > 1 ? "items are" : "item is"} still open. `}Its status is locked until a reviewer responds.
          </p>
          <Button data-autofocus className="w-full" onClick={() => { close(); run(...submitTask(taskId, openItems)); }}>Submit for review</Button>
        </>
      )}
    </Popover>
  );
}

/**
 * The panel's main action, as the server allows it for this person: review,
 * the assignee's next step, reopen, or why nothing can be done now.
 */
export function TaskActions({ taskId, title, status, next, openItems, canReview, canReopen, assigneeName, why }: {
  taskId: string;
  title: string;
  status: Status;
  next: "in_progress" | "in_review" | null;
  openItems: number;
  canReview: boolean;
  canReopen: boolean;
  assigneeName: string | null;
  why: string | null;
}) {
  const [run, pending] = useRun();
  const who = first(assigneeName ?? "the assignee");
  const review = (decision: Decision) => () => reviewTaskAction(undefined, form({ taskId, decision, note: "" }));

  if (canReview) {
    return (
      <div className="wp-acts">
        <RequestChanges taskId={taskId} who={who} className="wp-big sec" disabled={pending} trigger="Request changes" />
        <button type="button" className="wp-big" disabled={pending} onClick={() => run(review("approved"), `Approved “${title}”`)}>Approve</button>
      </div>
    );
  }
  if (next === "in_progress") {
    return (
      <div className="wp-acts">
        <button type="button" className="wp-big" disabled={pending} onClick={() => run(toStatus(taskId, "in_progress"), `Started “${title}”`, toStatus(taskId, status))}>Start working</button>
      </div>
    );
  }
  if (next === "in_review") {
    return (
      <div className="wp-acts">
        {openItems === 0 ? (
          <button type="button" className="wp-big" disabled={pending} onClick={() => run(...submitTask(taskId, 0))}>Submit for review</button>
        ) : (
          <SubmitConfirm taskId={taskId} openItems={openItems} className="wp-big sec" disabled={pending} trigger="Submit early" />
        )}
      </div>
    );
  }
  if (canReopen) {
    return (
      <div className="wp-acts">
        <button type="button" className="wp-big sec" disabled={pending} onClick={() => run(review("reopened"), "Reopened, In progress")}>Reopen</button>
      </div>
    );
  }
  return why ? <p className="wp-why">{why}</p> : null;
}

/** Less common actions: a note with a decision, the full page, delete. */
type MoreProps = { taskId: string; canReview: boolean; canReopen: boolean; inSheet: boolean; onDelete?: () => void };
export function MoreMenu({ taskId, canReview, canReopen, inSheet, onDelete }: MoreProps) {
  if (!canReview && !canReopen && !inSheet && !onDelete) return null;
  return (
    <Popover
      name="More actions"
      label="More actions"
      role="dialog"
      triggerClassName="wp-more"
      trigger={<MoreHorizontal aria-hidden />}
    >
      {(close) => <MoreItems taskId={taskId} canReview={canReview} canReopen={canReopen} inSheet={inSheet} onDelete={onDelete} close={close} />}
    </Popover>
  );
}

function MoreItems({ taskId, canReview, canReopen, inSheet, onDelete, close }: MoreProps & { close: () => void }) {
  const [note, setNote] = useState<Decision | null>(null);
  if (note === "approved") {
    return <NoteForm taskId={taskId} decision="approved" title="Approve with a note" submit="Approve" done={() => "Approved"} close={close} />;
  }
  if (note === "reopened") {
    return <NoteForm taskId={taskId} decision="reopened" title="Reopen with a reason" submit="Reopen" done={() => "Reopened, In progress"} close={close} />;
  }
  return (
    <div role="menu" aria-label="More actions">
      {canReview && <PopItem onClick={() => setNote("approved")}><MessageSquareText className="size-4" aria-hidden /> Approve with a note</PopItem>}
      {canReopen && <PopItem onClick={() => setNote("reopened")}><RotateCcw className="size-4" aria-hidden /> Reopen with a reason</PopItem>}
      {inSheet && (
        // A plain link: loads the task's own page rather than this panel.
        <a href={`/tasks/${taskId}`} role="menuitem" className="wp-it"><ArrowUpRight className="size-4" aria-hidden /> Open as a page</a>
      )}
      {onDelete && <PopItem className="danger" onClick={() => { close(); onDelete(); }}><Trash2 className="size-4" aria-hidden /> Delete task</PopItem>}
    </div>
  );
}

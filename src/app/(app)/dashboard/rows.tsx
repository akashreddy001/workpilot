"use client";

import { ListChecks, MessageSquare } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { LabelChips } from "@/components/app/label-chip";
import { StatusDot } from "@/components/app/status-dot";
import { PriorityIcon } from "@/components/app/work-items";
import { Avatar } from "@/components/ui/display";
import { STATUS_LABEL } from "@/lib/dashboard/logic";
import { dueMark, type TaskGroup, type TodayTask } from "@/lib/dashboard/today";
import type { Label } from "@/lib/labels/logic";
import type { AssigneeOption } from "@/lib/projects/queries";

import { reviewTaskAction } from "../tasks/actions";
import { AssigneePicker, RequestChanges, SubmitConfirm, first, toStatus, useRun } from "../tasks/[taskId]/panel-controls";

const n = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** When it's due, or where it stands, as a small coloured mark. */
export function Mark({ task, today }: { task: Pick<TodayTask, "status" | "dueDate">; today: string }) {
  const m = dueMark(task, today);
  if (!m) return null;
  return (
    <span className={`td-k ${m.state}`} title={m.full}>
      <i aria-hidden />
      <span aria-hidden={m.full !== m.text}>{m.text}</span>
      {m.full !== m.text && <span className="sr-only">{m.full}</span>}
    </span>
  );
}

const RING = (
  <svg viewBox="0 0 24 24" aria-hidden>
    <circle className="o" cx="12" cy="12" r="10" />
    <path className="h" d="M12 5a7 7 0 0 1 0 14z" />
    <path className="c" d="M8 12.4l2.7 2.7L16 9.7" />
  </svg>
);

/** The round status mark. On your own work it's also the next step: start, then submit. */
export function StatusRing({ task, mine, start, starting }: { task: TodayTask; mine: boolean; start: () => void; starting: boolean }) {
  const label = `${STATUS_LABEL[task.status]}: ${task.title}`;
  if (mine && task.status === "todo") {
    return (
      <button type="button" className={`td-ring ${starting ? "in_progress" : "todo"}`} disabled={starting} onClick={start} aria-label={`Start: ${task.title}`} title="Start">
        {RING}
      </button>
    );
  }
  if (mine && task.status === "in_progress") {
    return <SubmitConfirm taskId={task.id} openItems={task.items - task.itemsDone} className="td-ring in_progress" label={`Submit for review: ${task.title}`} trigger={RING} />;
  }
  return <span className={`td-ring ${task.status}`} role="img" aria-label={label} title={STATUS_LABEL[task.status]}>{RING}</span>;
}

export type RowOptions = {
  /** Show who it's assigned to. */
  who?: boolean;
  /** Show the status in words. */
  status?: boolean;
  /** Approve and Changes buttons: on every task, or on these. */
  review?: boolean | string[];
  /** Leave the project's name out, on its own page. */
  noProject?: boolean;
  /** On the full task list: its number, a high priority and its labels. */
  labels?: Label[];
  /** Before the row: bulk edit's checkbox. */
  leading?: ReactNode;
  /** Who each project's work can go to: shows Assign where there is someone. */
  assign?: Record<string, AssigneeOption[]>;
};

/** The next step as a pill for the mouse; it repeats what the round mark and the title already do. */
export function GoPill({ task, mine, start, pending, wide }: { task: TodayTask; mine: boolean; start: () => void; pending: boolean; wide?: boolean }) {
  const starts = mine && task.status === "todo";
  const text = starts ? "Start" : mine && task.status === "in_progress" ? "Continue" : task.status === "in_review" ? "View" : "View details";
  const size = wide ? " wide" : "";
  return starts ? (
    <button type="button" className={`td-go${size}`} tabIndex={-1} aria-hidden onClick={start} disabled={pending}><span>{text}</span></button>
  ) : (
    <span className={`td-go link${size}${text === "Continue" ? "" : " alt"}`} aria-hidden><span>{text}</span></span>
  );
}

/** Changes (with feedback) and Approve. */
export function ReviewButtons({ task, small }: { task: TodayTask; /** On a phone's narrow row, only Approve. */ small?: boolean }) {
  const [run, pending] = useRun();
  return (
    <>
      <RequestChanges taskId={task.id} who={first(task.assigneeName ?? "the assignee")} className={`td-btn sec sm${small ? " hide-m" : ""}`} label={`Changes: ${task.title}`} disabled={pending} trigger="Changes" />
      <button type="button" className="td-btn tint sm" disabled={pending} aria-label={`Approve: ${task.title}`} onClick={() => run(() => reviewTaskAction(undefined, approve(task.id)), `Approved “${task.title}”`)}>
        Approve
      </button>
    </>
  );
}

export function TaskRow({ task, me, today, who, status, review, assign, noProject, labels, leading }: RowOptions & { task: TodayTask; me: string; today: string }) {
  const [run, pending] = useRun();
  const mine = task.assigneeId === me;
  const people = assign?.[task.projectId] ?? [];
  const start = () => run(toStatus(task.id, "in_progress"), `Started “${task.title}”`, toStatus(task.id, "todo"));

  let right: ReactNode;
  if (Array.isArray(review) ? review.includes(task.id) : review) {
    right = <ReviewButtons task={task} small />;
  } else if (people.length > 0) {
    right = (
      <>
        <span className="hide-m"><Mark task={task} today={today} /></span>
        <AssigneePicker taskId={task.id} assignee={null} people={people} meId={me} profileLink={false} button={{ text: "Assign", label: `Assign: ${task.title}`, className: "td-btn tint sm" }} />
      </>
    );
  } else {
    right = (
      <>
        <GoPill task={task} mine={mine} start={start} pending={pending} />
        <Mark task={task} today={today} />
      </>
    );
  }

  return (
    <li className="td-row" data-glide={task.id}>
      {leading}
      <StatusRing task={task} mine={mine} start={start} starting={pending} />
      <div className="td-main">
        <Link href={`/tasks/${task.id}`} className="td-t">{mine && task.isNew && <span className="td-new mr-1.5 inline-block align-[2px]"><span className="sr-only">New: </span></span>}{task.title}</Link>
        <p className="td-m">
          {labels && <span className="tabular-nums">{task.key}</span>}
          {labels && (task.priority === "urgent" || task.priority === "high") && <span><PriorityIcon priority={task.priority} /></span>}
          {status && task.status !== "in_review" && <span><StatusDot status={task.status} /> {STATUS_LABEL[task.status]}</span>}
          {who && (task.assigneeName ? <span><Avatar name={task.assigneeName} seed={task.assigneeId ?? undefined} size="sm" className="size-[18px] text-[8px]" /> {task.assigneeName}</span> : <span>Unassigned</span>)}
          {!noProject && <span className={who || status ? "hide-m" : undefined}>{task.projectName}</span>}
          {task.items > 0 && <span><ListChecks aria-hidden /> {task.itemsDone}/{task.items}<span className="sr-only"> checklist items done</span></span>}
          {task.comments > 0 && !status && <span><MessageSquare aria-hidden /> {task.comments}<span className="sr-only"> {task.comments === 1 ? "comment" : "comments"}</span></span>}
          {labels && labels.length > 0 && <span className="hide-m"><LabelChips labels={labels} /></span>}
        </p>
        {mine && task.sentBack?.note && <p className="td-note"><b>{first(task.sentBack.by ?? "Reviewer")}:</b> {task.sentBack.note}</p>}
      </div>
      <div className="td-r">{right}</div>
    </li>
  );
}

export function approve(taskId: string) {
  const fd = new FormData();
  fd.set("taskId", taskId);
  fd.set("decision", "approved");
  fd.set("note", "");
  return fd;
}

/** A titled list. Nothing at all when it's empty. */
export function Group({ title, list, more, me, today, ...options }: RowOptions & { title: string; list: TaskGroup; /** Where the rest are, when not all are shown. */ more?: string; me: string; today: string }) {
  if (list.tasks.length === 0) return null;
  return (
    <section aria-label={title}>
      <div className="td-gh" data-glide={`group-${title}`}>
        <h2>{title}</h2>
        <span aria-label={n(list.total, "task")}>{list.total}</span>
        {more && list.total > list.tasks.length && <Link href={more} className="td-tbtn">See all<span className="sr-only">: {title}</span></Link>}
      </div>
      <ul className="td-list">
        {list.tasks.map((t) => <TaskRow key={t.id} task={t} me={me} today={today} {...options} />)}
      </ul>
    </section>
  );
}

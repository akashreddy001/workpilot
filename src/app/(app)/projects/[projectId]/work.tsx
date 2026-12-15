"use client";

import Link from "next/link";
import { useState, useSyncExternalStore, type ReactNode } from "react";

import { StatusDot } from "@/components/app/status-dot";
import { NewTaskButton, type ProjectRef } from "@/components/app/launcher";
import { Avatar } from "@/components/ui/display";
import { STATUS_LABEL, isOpen } from "@/lib/dashboard/logic";
import type { TodayTask } from "@/lib/dashboard/today";
import type { ProjectWork } from "@/lib/projects/board";
import { BOARD_COLUMNS } from "@/lib/tasks/board";

import { Glide } from "../../dashboard/glide";
import { GoPill, Group, Mark, ReviewButtons, StatusRing } from "../../dashboard/rows";
import { first, toStatus, useRun } from "../../tasks/[taskId]/panel-controls";

// ---------- Board or list, remembered on this device ----------

type Layout = "board" | "list";
const KEY = "wp-project-layout";
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
let chosen: Layout | null = null;
function readLayout(): Layout {
  if (chosen) return chosen;
  try {
    chosen = localStorage.getItem(KEY) === "list" ? "list" : "board";
  } catch {
    chosen = "board"; // storage is blocked
  }
  return chosen;
}
function setLayout(to: Layout) {
  chosen = to;
  try {
    localStorage.setItem(KEY, to);
  } catch {}
  listeners.forEach((fn) => fn());
}

/** A project's tasks: its progress line with the Board/List switch, then the work itself. */
export function ProjectTasks({ work, me, today, wide, project, children }: {
  work: ProjectWork;
  me: string;
  today: string;
  /** Sees everyone's tasks, not only their own. */
  wide: boolean;
  /** Set when the viewer may add tasks here. */
  project: ProjectRef | null;
  /** The progress line. */
  children: ReactNode;
}) {
  const layout = useSyncExternalStore(subscribe, readLayout, () => "board" as const);
  const total = BOARD_COLUMNS.reduce((n, s) => n + work[s].total, work.cancelled.total);
  return (
    <>
      <div className="pj-meta">
        {children}
        <div className="pj-seg" role="group" aria-label="Layout">
          {(["board", "list"] as const).map((l) => (
            <button key={l} type="button" aria-pressed={layout === l} onClick={() => setLayout(l)}>{l === "board" ? "Board" : "List"}</button>
          ))}
        </div>
      </div>
      {total === 0 ? (
        <div className="pj-empty">
          {wide ? <><b>No tasks yet</b>{project ? "Add the first one to get this project going." : "Tasks added to this project appear here."}</> : <><b>No tasks for you here</b>You see the tasks assigned to you.</>}
          {project && <div><NewTaskButton project={project} className="td-btn pri" /></div>}
        </div>
      ) : layout === "board" ? (
        <Board work={work} me={me} today={today} />
      ) : (
        <List work={work} me={me} today={today} wide={wide} />
      )}
    </>
  );
}

function Board({ work, me, today }: { work: ProjectWork; me: string; today: string }) {
  return (
    <Glide className="pj-board">
      {BOARD_COLUMNS.map((s) => {
        const { tasks, total } = work[s];
        return (
          <section key={s} className="pj-col" aria-label={`${STATUS_LABEL[s]}, ${total} ${total === 1 ? "task" : "tasks"}`}>
            <h2><StatusDot status={s} /> {STATUS_LABEL[s]}<span>{total}</span></h2>
            <ul>
              {tasks.map((t) => <BoardCard key={t.id} task={t} me={me} today={today} review={work.reviewable.includes(t.id)} />)}
              {tasks.length === 0 && <li className="pj-none">No tasks</li>}
            </ul>
            {total > tasks.length && <p className="pj-cut">Showing {tasks.length} of {total}. <Link href="/tasks?view=all">Find the rest</Link></p>}
          </section>
        );
      })}
    </Glide>
  );
}

function BoardCard({ task, me, today, review }: { task: TodayTask; me: string; today: string; review: boolean }) {
  const [run, pending] = useRun();
  const mine = task.assigneeId === me;
  const start = () => run(toStatus(task.id, "in_progress"), `Started “${task.title}”`, toStatus(task.id, "todo"));
  return (
    <li className="pj-bc" data-glide={task.id}>
      <div className="pj-bt">
        <StatusRing task={task} mine={mine} start={start} starting={pending} />
        <Link href={`/tasks/${task.id}`}>{task.title}</Link>
      </div>
      {task.items > 0 && isOpen(task.status) && (
        <p className="pj-bx">
          <span className="wp-bar" aria-hidden><i style={{ width: `${(task.itemsDone / task.items) * 100}%` }} /></span>
          <span>{task.itemsDone}/{task.items}<span className="sr-only"> checklist items done</span></span>
        </p>
      )}
      <p className="pj-bf">
        <span>
          {task.assigneeName ? <><Avatar name={task.assigneeName} seed={task.assigneeId ?? undefined} size="sm" className="size-[18px]! text-[8px]!" /> {first(task.assigneeName)}</> : "Unassigned"}
        </span>
        <Mark task={task} today={today} />
      </p>
      {review ? (
        <div className="pj-brev"><ReviewButtons task={task} /></div>
      ) : (
        <div className="pj-go"><div><GoPill task={task} mine={mine} start={start} pending={pending} wide /></div></div>
      )}
    </li>
  );
}

function List({ work, me, today, wide }: { work: ProjectWork; me: string; today: string; wide: boolean }) {
  const [showDone, setShowDone] = useState(false);
  const open = {
    tasks: [...work.in_progress.tasks, ...work.todo.tasks].sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999")),
    total: work.in_progress.total + work.todo.total,
  };
  const finished = work.done.total + work.cancelled.total;
  const row = { me, today, who: wide, noProject: true };
  return (
    <Glide className="td-stack">
      <Group title="Open" list={open} more="/tasks?view=all" {...row} />
      <Group title="In review" list={work.in_review} more="/tasks?view=all" review={work.reviewable} {...row} />
      {showDone ? (
        <>
          <Group title="Done" list={work.done} more="/tasks?view=all&status=done" {...row} />
          <Group title="Cancelled" list={work.cancelled} more="/tasks?view=all&status=all" {...row} />
        </>
      ) : (
        finished > 0 && <button type="button" className="td-tbtn pj-more" onClick={() => setShowDone(true)}>Show {finished} {work.cancelled.total ? "finished" : "done"}</button>
      )}
    </Glide>
  );
}

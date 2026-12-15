"use client";

import { ChevronLeft, ChevronRight, ListChecks } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Avatar } from "@/components/ui/display";
import type { TaskGroup } from "@/lib/dashboard/today";
import { formatDay } from "@/lib/dashboard/today";
import type { LastComment } from "@/lib/dashboard/today-queries";

import { reviewTaskAction } from "../tasks/actions";
import { RequestChanges, first, useRun } from "../tasks/[taskId]/panel-controls";
import { Group, approve } from "./rows";

/** Submitted work, one at a time, and the rest of the queue under it. */
export function ReviewQueue({ queue, comments, me, today }: { queue: TaskGroup; comments: Record<string, LastComment>; me: string; today: string }) {
  const [run, pending] = useRun();
  const [at, setAt] = useState(0);
  const index = Math.min(at, queue.tasks.length - 1);
  const task = queue.tasks[index];
  if (!task) return null;
  const name = task.assigneeName ?? "Unnamed member";
  const last = comments[task.id];

  return (
    <>
      <section className="td-focus" aria-label="Review">
        <div className="td-ftop">
          <b>Review {index + 1} of {queue.total}</b> <span>{task.projectName}</span>
          {queue.tasks.length > 1 && (
            <span className="td-fnav">
              <button type="button" aria-label="Previous" disabled={index === 0} onClick={() => setAt(index - 1)}><ChevronLeft aria-hidden /></button>
              <button type="button" aria-label="Next" disabled={index === queue.tasks.length - 1} onClick={() => setAt(index + 1)}><ChevronRight aria-hidden /></button>
            </span>
          )}
        </div>
        <div key={task.id} className="td-swap">
          <h2><Link href={`/tasks/${task.id}`}>{task.title}</Link></h2>
          <p className="td-fmeta">
            <span><Avatar name={name} seed={task.assigneeId ?? undefined} size="sm" className="size-[18px] text-[8px]" /> {name}</span>
            {task.items > 0 && <span><ListChecks aria-hidden /> {task.itemsDone} of {task.items} done</span>}
            {task.dueDate && <span>Due {formatDay(task.dueDate, { weekday: "short", month: "short", day: "numeric" })}</span>}
          </p>
          {last && (
            <div className="td-quote">
              <Avatar name={last.author} seed={last.authorId ?? undefined} size="sm" />
              <p><span className="sr-only">{last.author}: </span>{last.text}</p>
            </div>
          )}
          <div className="td-facts">
            <button type="button" className="td-btn pri lg" disabled={pending} onClick={() => run(() => reviewTaskAction(undefined, approve(task.id)), `Approved “${task.title}”`)}>Approve</button>
            <RequestChanges taskId={task.id} who={first(name)} className="td-btn sec lg" disabled={pending} trigger="Request changes" />
            <span className="grow" />
            <Link href={`/tasks/${task.id}`} className="td-tbtn">Details<span className="sr-only">: {task.title}</span></Link>
          </div>
        </div>
      </section>
      <Group
        title="Also waiting for review"
        list={{ tasks: queue.tasks.filter((t) => t !== task), total: queue.total - 1 }}
        more="/tasks?view=review"
        me={me}
        today={today}
        who
        review
      />
    </>
  );
}

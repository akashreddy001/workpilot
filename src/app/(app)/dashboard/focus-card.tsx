"use client";

import { MessageSquare } from "lucide-react";
import Link from "next/link";
import { useOptimistic, useState, useTransition } from "react";

import { PRIORITY_LABEL } from "@/lib/dashboard/logic";
import type { TodayTask } from "@/lib/dashboard/today";

import { setChecklistItemDoneAction } from "../tasks/[taskId]/checklist-actions";
import { SubmitConfirm, first, submitTask, toStatus, useRun } from "../tasks/[taskId]/panel-controls";
import { Mark } from "./rows";

export type FocusItem = { id: string; body: string; isDone: boolean };

/** The one task to work on now, with its checklist and next step. */
export function FocusCard({ task, items, today }: { task: TodayTask; items: FocusItem[]; today: string }) {
  const [run, pending] = useRun();
  const [view, tick] = useOptimistic(items, (state: FocusItem[], c: { id: string; isDone: boolean }) => state.map((i) => (i.id === c.id ? { ...i, isDone: c.isDone } : i)));
  const [error, setError] = useState<string | null>(null);
  const [, start] = useTransition();

  const done = view.filter((i) => i.isDone).length;
  const left = view.length - done;
  const next = view.find((i) => !i.isDone)?.id;
  const working = task.status === "in_progress";
  const tag = task.sentBack ? "Sent back to you" : working ? "Continue" : "Up next";
  const toggle = (item: FocusItem) =>
    start(async () => {
      setError(null);
      tick({ id: item.id, isDone: !item.isDone });
      const r = await setChecklistItemDoneAction(item.id, !item.isDone);
      if (r?.error) setError(r.error);
    });

  return (
    <section className="td-focus" aria-label={tag}>
      <p className="td-ftop"><b>{tag}</b> <span>{task.projectName}</span></p>
      <h2><Link href={`/tasks/${task.id}`}>{task.title}</Link></h2>
      <p className="td-fmeta">
        <Mark task={task} today={today} />
        <span>{PRIORITY_LABEL[task.priority]} priority</span>
        {task.comments > 0 && <span><MessageSquare aria-hidden /> {task.comments}<span className="sr-only"> {task.comments === 1 ? "comment" : "comments"}</span></span>}
      </p>
      {task.sentBack?.note && <p className="td-note mt-3.5"><b>{first(task.sentBack.by ?? "Reviewer")}:</b> {task.sentBack.note}</p>}

      {working && view.length > 0 ? (
        <div className="td-fck">
          <div className="td-fckh">
            <span>Checklist</span>
            <div className="wp-bar" role="progressbar" aria-label="Checklist progress" aria-valuenow={Math.round((done / view.length) * 100)} aria-valuemin={0} aria-valuemax={100}>
              <i style={{ width: `${(done / view.length) * 100}%` }} />
            </div>
            <span>{done} of {view.length}</span>
          </div>
          <ul>
            {view.map((i) => (
              <li key={i.id} className={i.id === next ? "wp-ck next" : "wp-ck"}>
                <input id={`focus-${i.id}`} type="checkbox" checked={i.isDone} onChange={() => toggle(i)} />
                <label htmlFor={`focus-${i.id}`} className="min-w-0 flex-1 cursor-pointer wrap-anywhere">{i.body}</label>
              </li>
            ))}
          </ul>
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        </div>
      ) : (
        !working && task.description && <p className="td-fdesc">{task.description}</p>
      )}

      {/* A new key replays the entrance when the buttons change. */}
      <div key={`${task.status}-${left === 0}`} className="td-facts">
        {!working ? (
          <button type="button" className="td-btn pri lg big" disabled={pending} onClick={() => run(toStatus(task.id, "in_progress"), `Started “${task.title}”`, toStatus(task.id, "todo"))}>Start working</button>
        ) : left > 0 ? (
          <p className="td-left"><b>{left}</b> of {view.length} left, then it goes for review</p>
        ) : (
          <button type="button" className="td-btn pri lg big" disabled={pending} onClick={() => run(...submitTask(task.id, 0))}>Submit for review</button>
        )}
        <span className="grow" />
        {working && left > 0 && <SubmitConfirm taskId={task.id} openItems={left} className="td-tbtn" disabled={pending} trigger="Submit early" />}
        <Link href={`/tasks/${task.id}`} className="td-tbtn">Details<span className="sr-only">: {task.title}</span></Link>
      </div>
    </section>
  );
}

export function QuietCard({ title, text }: { title: string; text: string }) {
  return (
    <section className="td-focus quiet">
      <h2>{title}</h2>
      <p>{text}</p>
    </section>
  );
}

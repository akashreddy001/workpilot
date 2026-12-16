"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useOptimistic, useState, useTransition, type DragEvent } from "react";

import { LabelChips } from "@/components/app/label-chip";
import { StatusDot } from "@/components/app/status-dot";
import { ChecklistBadge, PriorityIcon } from "@/components/app/work-items";
import { Avatar } from "@/components/ui/display";
import { ActionMessage } from "@/components/ui/feedback";
import { cn } from "@/lib/cn";
import type { Label } from "@/lib/labels/logic";
import { STATUS_LABEL } from "@/lib/dashboard/logic";
import { canChangeTaskStatus, isSubmissionLocked, type Actor } from "@/lib/auth/permissions";
import { BOARD_COLUMNS, neighbourColumn, type BoardStatus } from "@/lib/tasks/board";

import { Mark } from "../dashboard/rows";

import { moveTaskAction } from "./actions";

export type BoardCardView = {
  id: string;
  key: string;
  title: string;
  status: BoardStatus;
  priority: "low" | "medium" | "high" | "urgent";
  dueDate: string | null;
  projectName: string;
  assigneeName: string | null;
  assigneeId: string | null;
  /** The viewer may move this card at all (owners, admins, its assignee). */
  canMove: boolean;
  labels: Label[];
  checklist?: { done: number; total: number };
};

type Move = { id: string; to: BoardStatus };

/**
 * Kanban by status. Each card a person may change has "move left/right"
 * buttons (keyboard and screen-reader friendly) and can also be dragged to
 * another column. Moves show immediately (optimistic) and are saved through
 * the same server action and permission checks as the task page; a refused
 * move snaps back with the reason. Which columns a card may go to follows the
 * same rule as the server (permission model v2): nobody drops a card on Done
 * or moves it out of Done (that is Approve and Reopen on the task page);
 * owners and admins otherwise anywhere, the assignee only along the work steps.
 * Submitted work is locked for the assignee: no grip, no buttons, no dragging.
 */
export function TaskBoard({ cards, counts, today, actor }: { cards: BoardCardView[]; counts: Record<BoardStatus, number>; today: string; actor: Actor }) {
  const mayMove = (c: BoardCardView, to: BoardStatus) =>
    c.canMove && to !== c.status && canChangeTaskStatus(actor, { assigneeId: c.assigneeId, reporterId: null }, c.status, to);
  const [shown, applyMove] = useOptimistic(cards, (state: BoardCardView[], m: Move) =>
    state.map((c) => (c.id === m.id ? { ...c, status: m.to } : c)),
  );
  const [, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<BoardStatus | null>(null);

  const move = (card: BoardCardView, to: BoardStatus) => {
    if (card.status === to || !card.canMove) return;
    if (!mayMove(card, to)) {
      setError(`${card.key}: ${to === "done" ? (actor.role === "owner" || actor.role === "admin" ? "tasks are completed by approving them. Open the task to review it." : "submit it for review; a reviewer approves it.") : card.status === "done" ? "open the task and use Reopen to reopen it." : `you can't move it to ${STATUS_LABEL[to]}.`}`);
      return;
    }
    setError(null);
    start(async () => {
      applyMove({ id: card.id, to });
      const r = await moveTaskAction(card.id, to);
      if (r.ok) setAnnounce(`Moved ${card.key} to ${STATUS_LABEL[to]}.`);
      else {
        setError(`${card.key}: ${r.error ?? "Couldn't move the task."}`);
        setAnnounce(`Couldn't move ${card.key}.`);
      }
    });
  };

  const onDrop = (e: DragEvent, to: BoardStatus) => {
    e.preventDefault();
    setOver(null);
    const card = shown.find((c) => c.id === (dragId ?? e.dataTransfer.getData("text/plain")));
    setDragId(null);
    if (card) move(card, to);
  };

  return (
    <div className="space-y-3">
      <p className="sr-only" role="status" aria-live="polite">{announce}</p>
      {error && <ActionMessage state={{ error }} />}
      {/* Columns scroll sideways on narrow screens instead of squashing. */}
      <div className="pj-board tk-board">
          {BOARD_COLUMNS.map((col) => {
            const colCards = shown.filter((c) => c.status === col);
            // Counts come from the server; adjust for optimistic moves in or out.
            const delta = colCards.length - cards.filter((c) => c.status === col).length;
            const total = counts[col] + delta;
            return (
              <section
                key={col}
                aria-label={`${STATUS_LABEL[col]}, ${total} ${total === 1 ? "task" : "tasks"}`}
                onDragOver={(e) => {
                  if (!dragId) return;
                  e.preventDefault();
                  setOver(col);
                }}
                onDragLeave={() => setOver((o) => (o === col ? null : o))}
                onDrop={(e) => onDrop(e, col)}
                className={cn("pj-col", over === col && "tk-over")}
              >
                <h2><StatusDot status={col} /> {STATUS_LABEL[col]}<span>{total}</span></h2>
                <ul>
                  {colCards.map((c) => {
                    const l = neighbourColumn(c.status, -1);
                    const r = neighbourColumn(c.status, 1);
                    const left = l && mayMove(c, l) ? l : null;
                    const right = r && mayMove(c, r) ? r : null;
                    const movable = c.canMove && !isSubmissionLocked(actor, c);
                    return (
                      <li
                        key={c.id}
                        draggable={movable}
                        onDragStart={(e) => {
                          setDragId(c.id);
                          e.dataTransfer.setData("text/plain", c.id);
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        onDragEnd={() => {
                          setDragId(null);
                          setOver(null);
                        }}
                        className={cn("pj-bc tk-in", dragId === c.id && "opacity-50")}
                      >
                        <div className="pj-bt">
                          <span className="mr-1 mt-0.5"><PriorityIcon priority={c.priority} /></span>
                          <Link href={`/tasks/${c.id}`} draggable={false} className={movable ? "cursor-grab active:cursor-grabbing" : undefined}>{c.title}</Link>
                        </div>
                        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-muted">
                          <span className="tabular-nums">{c.key}</span>
                          <Mark task={c} today={today} />
                          <ChecklistBadge progress={c.checklist} />
                        </p>
                        {c.labels.length > 0 && <LabelChips labels={c.labels} max={2} />}
                        <div className="flex min-h-7 items-center justify-between gap-2 text-[12.5px] text-muted">
                          <span className="flex min-w-0 items-center gap-1.5">
                            {c.assigneeName && <Avatar name={c.assigneeName} seed={c.assigneeId ?? undefined} size="sm" className="size-[18px] text-[8px]" />}
                            <span className="truncate">{c.assigneeName ?? "Unassigned"}</span>
                          </span>
                          {movable && (
                            <span className="flex shrink-0 gap-1">
                              <button
                                type="button"
                                disabled={!left}
                                onClick={() => left && move(c, left)}
                                aria-label={left ? `Move ${c.key} to ${STATUS_LABEL[left]}` : l ? `${c.key} can't move to ${STATUS_LABEL[l]}` : `${c.key} is in the first column`}
                                className="tk-mv"
                              >
                                <ChevronLeft className="size-4" aria-hidden />
                              </button>
                              <button
                                type="button"
                                disabled={!right}
                                onClick={() => right && move(c, right)}
                                aria-label={right ? `Move ${c.key} to ${STATUS_LABEL[right]}` : r ? `${c.key} can't move to ${STATUS_LABEL[r]}` : `${c.key} is in the last column`}
                                className="tk-mv"
                              >
                                <ChevronRight className="size-4" aria-hidden />
                              </button>
                            </span>
                          )}
                        </div>
                      </li>
                    );
                  })}
                  {colCards.length === 0 && <li className="pj-none">No tasks</li>}
                </ul>
                {total > colCards.length && (
                  <p className="pj-cut">
                    Showing {colCards.length} of {total}. Use the list or search to find the rest.
                  </p>
                )}
              </section>
            );
          })}
      </div>
    </div>
  );
}

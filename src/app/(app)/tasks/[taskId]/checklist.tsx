"use client";

import { ArrowDown, ArrowUp, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { useActionState, useOptimistic, useState, useTransition } from "react";

import { ProgressBar } from "@/components/app/work-items";
import { Button } from "@/components/ui/button";
import { ActionMessage } from "@/components/ui/feedback";
import { Input } from "@/components/ui/field";
import { Menu, menuItemClass } from "@/components/ui/menu";
import { cn } from "@/lib/cn";
import { CHECKLIST_BODY_MAX, CHECKLIST_MAX_ITEMS, checklistProgress } from "@/lib/checklists/logic";

import {
  addChecklistItemAction,
  deleteChecklistItemAction,
  moveChecklistItemAction,
  renameChecklistItemAction,
  setChecklistItemDoneAction,
  type ChecklistState,
} from "./checklist-actions";

export type ChecklistItemView = {
  id: string;
  body: string;
  isDone: boolean;
  completedAt: string | null;
  completedByName: string | null;
};

type Change = { id: string; done?: boolean; removed?: boolean; body?: string };

const fmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function ItemRow({
  item, index, count, canEdit, canTick, onToggle, onRename, onMove, onDelete,
}: {
  item: ChecklistItemView;
  index: number;
  count: number;
  /** Add, rename, reorder, delete: owners and admins. */
  canEdit: boolean;
  /** Tick and untick: also the task's assignee. */
  canTick: boolean;
  onToggle: (item: ChecklistItemView) => void;
  onRename: (item: ChecklistItemView, body: string) => void;
  onMove: (item: ChecklistItemView, dir: "up" | "down") => void;
  onDelete: (item: ChecklistItemView) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.body);
  const inputId = `check-${item.id}`;

  return (
    <li className="flex items-start gap-3 py-2">
      <input
        id={inputId}
        type="checkbox"
        checked={item.isDone}
        disabled={!canTick}
        onChange={() => onToggle(item)}
        className="mt-0.5 size-5 shrink-0 cursor-pointer rounded accent-accent disabled:cursor-default"
      />
      <div className="min-w-0 flex-1">
        {editing ? (
          <form
            className="flex flex-col gap-2 sm:flex-row"
            onSubmit={(e) => {
              e.preventDefault();
              onRename(item, draft);
              setEditing(false);
            }}
          >
            <Input
              aria-label="Item text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={CHECKLIST_BODY_MAX}
              autoFocus
              className="h-9"
            />
            <div className="flex gap-2">
              <Button type="submit" size="sm">Save</Button>
              <Button size="sm" variant="ghost" onClick={() => { setDraft(item.body); setEditing(false); }}>Cancel</Button>
            </div>
          </form>
        ) : (
          <>
            <label htmlFor={inputId} className={cn("block cursor-pointer text-sm wrap-anywhere", item.isDone ? "text-muted line-through" : "text-fg")}>
              {item.body}
            </label>
            {item.isDone && item.completedAt && (
              <p className="mt-0.5 text-xs text-subtle">
                Done{item.completedByName ? ` by ${item.completedByName}` : ""} · {fmt.format(new Date(item.completedAt))}
              </p>
            )}
          </>
        )}
      </div>
      {canEdit && !editing && (
        <Menu
          label={`Actions for "${item.body}"`}
          trigger={<span className="inline-flex size-8 items-center justify-center rounded-lg text-muted hover:bg-surface-hover"><MoreHorizontal className="size-4" aria-hidden /></span>}
          className="shrink-0"
        >
          <button type="button" role="menuitem" className={menuItemClass} onClick={() => { setDraft(item.body); setEditing(true); }}>
            <Pencil aria-hidden /> Rename
          </button>
          <button type="button" role="menuitem" className={menuItemClass} disabled={index === 0} onClick={() => onMove(item, "up")}>
            <ArrowUp aria-hidden /> Move up
          </button>
          <button type="button" role="menuitem" className={menuItemClass} disabled={index === count - 1} onClick={() => onMove(item, "down")}>
            <ArrowDown aria-hidden /> Move down
          </button>
          <button type="button" role="menuitem" className={cn(menuItemClass, "text-danger [&_svg]:text-danger")} onClick={() => onDelete(item)}>
            <Trash2 aria-hidden /> Delete
          </button>
        </Menu>
      )}
    </li>
  );
}

/**
 * A task's checklist: progress and items. Owners and admins shape it (add,
 * rename, reorder, delete); the assignee ticks items off (permission model v2).
 */
export function Checklist({ taskId, items, canEdit, canTick = canEdit }: { taskId: string; items: ChecklistItemView[]; canEdit: boolean; canTick?: boolean }) {
  // Changes show at once; the server's answer (refresh) replaces them, or the
  // error explains why they went back.
  const [view, apply] = useOptimistic(items, (state: ChecklistItemView[], c: Change) =>
    c.removed
      ? state.filter((i) => i.id !== c.id)
      : state.map((i) => (i.id === c.id ? { ...i, isDone: c.done ?? i.isDone, body: c.body ?? i.body } : i)),
  );
  const [error, setError] = useState<string | null>(null);
  const [, start] = useTransition();
  const [addState, addAction, adding] = useActionState(async (prev: ChecklistState, fd: FormData) => {
    const r = await addChecklistItemAction(prev, fd);
    setError(null);
    return r;
  }, undefined);

  const act = (change: Change, call: () => Promise<ChecklistState>) =>
    start(async () => {
      setError(null);
      apply(change);
      const r = await call();
      if (r?.error) setError(r.error);
    });

  const done = view.filter((i) => i.isDone).length;
  const progress = checklistProgress(done, view.length);
  const full = view.length >= CHECKLIST_MAX_ITEMS;

  return (
    <div className="space-y-4">
      {view.length > 0 ? (
        <div className="flex items-center gap-3">
          <ProgressBar value={progress.percent} label="Checklist progress" />
          <span className="shrink-0 text-xs font-medium tabular-nums text-muted">
            {done} of {view.length} done
          </span>
        </div>
      ) : (
        <p className="text-sm text-muted">
          {canEdit ? "Break the task into steps for the person doing it." : "No checklist yet."}
        </p>
      )}

      {error && <ActionMessage state={{ error }} />}

      {view.length > 0 && (
        <ul className="divide-y divide-line">
          {view.map((item, i) => (
            <ItemRow
              key={item.id}
              item={item}
              index={i}
              count={view.length}
              canEdit={canEdit}
              canTick={canTick}
              onToggle={(it) => act({ id: it.id, done: !it.isDone }, () => setChecklistItemDoneAction(it.id, !it.isDone))}
              onRename={(it, body) => body.trim() !== it.body && act({ id: it.id, body: body.trim() }, () => renameChecklistItemAction(it.id, body))}
              onMove={(it, dir) => act({ id: it.id }, () => moveChecklistItemAction(it.id, dir))}
              onDelete={(it) => act({ id: it.id, removed: true }, () => deleteChecklistItemAction(it.id))}
            />
          ))}
        </ul>
      )}

      {canEdit && (
        <form action={addAction} className="space-y-2">
          <input type="hidden" name="taskId" value={taskId} />
          <div className="flex gap-2">
            <Input
              // A new key after each successful add clears the field.
              key={addState?.ok ? `added-${view.length}` : "draft"}
              name="body"
              aria-label="New checklist item"
              placeholder={full ? `A checklist can have up to ${CHECKLIST_MAX_ITEMS} items` : "Add an item"}
              defaultValue={addState?.error ? addState.values?.body : ""}
              maxLength={CHECKLIST_BODY_MAX}
              disabled={full}
              className="h-9"
            />
            <Button type="submit" size="sm" variant="secondary" disabled={adding || full}>
              {adding ? "Adding…" : "Add"}
            </Button>
          </div>
          {addState?.error && <ActionMessage state={addState} />}
        </form>
      )}
    </div>
  );
}

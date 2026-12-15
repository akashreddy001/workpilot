"use client";

import { Tag } from "lucide-react";
import Link from "next/link";
import { useOptimistic, useState, useTransition } from "react";

import { LabelChip } from "@/components/app/label-chip";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ActionMessage } from "@/components/ui/feedback";
import { cn } from "@/lib/cn";
import { DOT_CLASS, LABELS_PER_TASK, type Label } from "@/lib/labels/logic";

import { setTaskLabelAction } from "./checklist-actions";

/** A task's labels, and (for people who can edit the task) a dialog to change them. */
export function TaskLabels({
  taskId, labels, allLabels, canEdit, canManage,
}: {
  taskId: string;
  labels: Label[];
  allLabels: Label[];
  canEdit: boolean;
  canManage: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, start] = useTransition();
  const [onTask, apply] = useOptimistic(
    new Set(labels.map((l) => l.id)),
    (state: Set<string>, c: { id: string; on: boolean }) => {
      const next = new Set(state);
      if (c.on) next.add(c.id);
      else next.delete(c.id);
      return next;
    },
  );
  const current = allLabels.filter((l) => onTask.has(l.id));

  const toggle = (label: Label, on: boolean) =>
    start(async () => {
      setError(null);
      apply({ id: label.id, on });
      const r = await setTaskLabelAction(taskId, label.id, on);
      if (r?.error) setError(r.error);
    });

  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5 py-1.5">
      {current.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {current.map((l) => <LabelChip key={l.id} label={l} className="text-xs" />)}
        </div>
      ) : (
        <span className="sr-only">No labels.</span>
      )}
      {error && !open && <ActionMessage state={{ error }} />}
      {canEdit && (
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
          <Tag aria-hidden /> Edit labels
        </Button>
      )}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Labels on this task"
        description={`Changes are saved straight away. Up to ${LABELS_PER_TASK} labels per task.`}
        footer={<Button variant="secondary" onClick={() => setOpen(false)}>Done</Button>}
      >
        {error && <ActionMessage state={{ error }} className="mb-3" />}
        {allLabels.length === 0 ? (
          <p className="text-sm text-muted">
            This workspace has no labels yet.{" "}
            {canManage ? (
              <Link href="/labels" className="font-medium text-accent hover:underline">Create labels</Link>
            ) : (
              "Ask a manager to create some."
            )}
          </p>
        ) : (
          <ul className="max-h-80 space-y-1 overflow-y-auto">
            {allLabels.map((l) => {
              const checked = onTask.has(l.id);
              const atLimit = !checked && onTask.size >= LABELS_PER_TASK;
              return (
                <li key={l.id}>
                  <label className={cn("flex items-center gap-3 rounded-lg px-2 py-2 text-sm hover:bg-surface-hover", atLimit ? "opacity-50" : "cursor-pointer")}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={atLimit}
                      onChange={(e) => toggle(l, e.target.checked)}
                      className="size-4 shrink-0 accent-accent"
                    />
                    <span className={cn("size-2.5 shrink-0 rounded-full", DOT_CLASS[l.color])} aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-fg" title={l.name}>{l.name}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        {canManage && allLabels.length > 0 && (
          <p className="mt-3 text-sm">
            <Link href="/labels" className="font-medium text-accent hover:underline">Manage labels</Link>
          </p>
        )}
      </Dialog>
    </div>
  );
}

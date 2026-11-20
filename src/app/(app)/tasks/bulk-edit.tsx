"use client";

import { CheckSquare, Loader2, Trash2, X } from "lucide-react";
import { createContext, useContext, useMemo, useState, useTransition, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ActionMessage } from "@/components/ui/feedback";
import { Input, Select } from "@/components/ui/field";
import { cn } from "@/lib/cn";
import { PRIORITY_LABEL, STATUS_LABEL } from "@/lib/dashboard/logic";

import { bulkUpdateTasksAction, type BulkActionResult } from "./actions";

const STATUSES = ["todo", "in_progress", "in_review", "done", "cancelled"] as const;
const PRIORITIES = ["urgent", "high", "medium", "low"] as const;
type Field = "status" | "assignee" | "priority" | "dueDate";
const FIELD_LABEL: Record<Field, string> = { status: "Status", assignee: "Assignee", priority: "Priority", dueDate: "Due date" };

type Item = { id: string; key: string; selectable: boolean };

type Ctx = {
  selecting: boolean;
  selected: Set<string>;
  toggle: (id: string) => void;
};
const BulkContext = createContext<Ctx | null>(null);

/** A row's checkbox; only shown while selecting, and only for tasks the person may change. */
export function BulkCheckbox({ id, label, selectable }: { id: string; label: string; selectable: boolean }) {
  const ctx = useContext(BulkContext);
  if (!ctx?.selecting) return null;
  if (!selectable) return <span className="size-4 shrink-0" aria-hidden title="You can't change this task" />;
  return (
    <input
      type="checkbox"
      className="relative z-10 size-4 shrink-0 cursor-pointer accent-[var(--color-accent)]"
      checked={ctx.selected.has(id)}
      onChange={() => ctx.toggle(id)}
      aria-label={`Select ${label}`}
    />
  );
}

/**
 * Bulk edit for the task list: "Select" shows checkboxes, then one change
 * (status, assignee, priority, due date, or delete for admins) applies to
 * every selected task. The server checks each task like a single edit and
 * names any it skipped.
 */
export function BulkEdit({
  items,
  members,
  canAssignOthers,
  canDelete,
  children,
}: {
  items: Item[];
  /** Assignee choices: everyone active for managers+, just "me" for employees. */
  members: { userId: string; name: string }[];
  canAssignOthers: boolean;
  canDelete: boolean;
  children: ReactNode;
}) {
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [field, setField] = useState<Field>("status");
  const [value, setValue] = useState<string>("in_progress");
  const [result, setResult] = useState<BulkActionResult | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pending, start] = useTransition();

  const selectable = useMemo(() => items.filter((i) => i.selectable), [items]);
  const keyOf = useMemo(() => new Map(items.map((i) => [i.id, i.key])), [items]);
  // Selections of rows no longer on the page (after a change or a filter) drop out.
  const chosen = [...selected].filter((id) => keyOf.has(id));

  const ctx = useMemo<Ctx>(
    () => ({
      selecting,
      selected,
      toggle: (id) =>
        setSelected((s) => {
          const next = new Set(s);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        }),
    }),
    [selecting, selected],
  );

  const chooseField = (f: Field) => {
    setField(f);
    setValue(f === "status" ? "in_progress" : f === "priority" ? "high" : f === "assignee" ? (members[0]?.userId ?? "") : "");
  };

  const apply = (change: Record<string, unknown>) => {
    setResult(null);
    start(async () => {
      const r = await bulkUpdateTasksAction({ ids: chosen, change });
      setResult(r);
      if (r.updated?.length) setSelected((s) => new Set([...s].filter((id) => !r.updated!.includes(id))));
    });
  };

  const submit = () => {
    if (field === "assignee") apply({ field, value: value === "" ? null : value });
    else if (field === "dueDate") apply({ field, value: value === "" ? null : value });
    else apply({ field, value });
  };

  if (!selecting) {
    return (
      <BulkContext.Provider value={ctx}>
        {selectable.length > 0 && (
          <div className="flex justify-end">
            <Button variant="secondary" size="sm" onClick={() => { setSelecting(true); setResult(null); }}>
              <CheckSquare aria-hidden /> Select
            </Button>
          </div>
        )}
        {children}
      </BulkContext.Provider>
    );
  }

  const n = chosen.length;
  return (
    <BulkContext.Provider value={ctx}>
      <section aria-label="Bulk edit" className="space-y-3 rounded-xl border border-accent/40 bg-accent-soft/40 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium" aria-live="polite">
            {n} {n === 1 ? "task" : "tasks"} selected
          </p>
          <Button variant="ghost" size="sm" onClick={() => setSelected(new Set(selectable.map((i) => i.id)))}>
            Select all on this page
          </Button>
          {n > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
              Clear
            </Button>
          )}
          <Button variant="ghost" size="sm" className="ml-auto" onClick={() => { setSelecting(false); setSelected(new Set()); setResult(null); }}>
            <X aria-hidden /> Done
          </Button>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="sm:w-40">
            <label htmlFor="bulk-field" className="mb-1 block text-xs font-medium text-muted">Change</label>
            <Select id="bulk-field" value={field} onChange={(e) => chooseField(e.target.value as Field)}>
              {(Object.keys(FIELD_LABEL) as Field[]).map((f) => (
                <option key={f} value={f}>{FIELD_LABEL[f]}</option>
              ))}
            </Select>
          </div>
          <div className="min-w-0 flex-1">
            <label htmlFor="bulk-value" className="mb-1 block text-xs font-medium text-muted">
              {field === "dueDate" ? "New due date (leave empty to remove it)" : `New ${FIELD_LABEL[field].toLowerCase()}`}
            </label>
            {field === "status" && (
              <Select id="bulk-value" value={value} onChange={(e) => setValue(e.target.value)}>
                {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
              </Select>
            )}
            {field === "priority" && (
              <Select id="bulk-value" value={value} onChange={(e) => setValue(e.target.value)}>
                {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
              </Select>
            )}
            {field === "assignee" && (
              <Select id="bulk-value" value={value} onChange={(e) => setValue(e.target.value)}>
                {members.map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}
                {canAssignOthers && <option value="">Unassigned</option>}
              </Select>
            )}
            {field === "dueDate" && (
              <Input id="bulk-value" type="date" value={value} onChange={(e) => setValue(e.target.value)} />
            )}
          </div>
          <div className="flex gap-2">
            <Button onClick={submit} disabled={n === 0 || pending}>
              {pending && <Loader2 className="animate-spin" aria-hidden />}
              Apply to {n}
            </Button>
            {canDelete && (
              <Button variant="secondary" onClick={() => setConfirmDelete(true)} disabled={n === 0 || pending} aria-label={`Delete ${n} selected tasks`}>
                <Trash2 aria-hidden /> <span className="sr-only sm:not-sr-only">Delete</span>
              </Button>
            )}
          </div>
        </div>
        {!canAssignOthers && field === "assignee" && (
          <p className="text-xs text-muted">You can take unassigned tasks for yourself. Managers and admins can assign anyone.</p>
        )}

        {result && <ActionMessage state={result.ok ? { ok: true, message: result.message } : { error: result.error }} />}
        {result?.skipped && result.skipped.length > 0 && (
          <details className="rounded-lg bg-surface px-3 py-2 text-sm" open={result.skipped.length <= 5}>
            <summary className="cursor-pointer font-medium">Skipped ({result.skipped.length})</summary>
            <ul className="mt-1 space-y-0.5 text-muted">
              {result.skipped.map((s) => (
                <li key={s.id}>
                  <span className="font-mono text-fg">{keyOf.get(s.id) ?? "A task"}</span>: {s.reason}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      <div className={cn(pending && "opacity-70")}>{children}</div>

      <Dialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`Delete ${n} ${n === 1 ? "task" : "tasks"}?`}
        description="Their comments, checklists and attached files are deleted too. This can't be undone."
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmDelete(false);
                apply({ field: "delete" });
              }}
            >
              <Trash2 aria-hidden /> Delete {n}
            </Button>
          </>
        }
      />
    </BulkContext.Provider>
  );
}

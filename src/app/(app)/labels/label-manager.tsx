"use client";

import { Pencil, Trash2 } from "lucide-react";
import { useActionState, useState } from "react";

import { LabelChip } from "@/components/app/label-chip";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ActionMessage } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/field";
import { cn } from "@/lib/cn";
import { COLOR_NAME, DOT_CLASS, LABEL_COLORS, LABEL_NAME_MAX, type LabelColor } from "@/lib/labels/logic";

import { createLabelAction, deleteLabelAction, updateLabelAction, type LabelState } from "./actions";

/** The 10 colours as radio swatches (keyboard: arrow keys move between them). */
function ColorPicker({ name, value, onChange, idPrefix }: { name: string; value: LabelColor; onChange: (c: LabelColor) => void; idPrefix: string }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium text-fg">Colour</legend>
      <div className="flex flex-wrap gap-2">
        {LABEL_COLORS.map((c) => (
          <label key={c} htmlFor={`${idPrefix}-${c}`} className="cursor-pointer" title={COLOR_NAME[c]}>
            <input
              id={`${idPrefix}-${c}`}
              type="radio"
              name={name}
              value={c}
              checked={value === c}
              onChange={() => onChange(c)}
              className="peer sr-only"
            />
            <span
              className={cn(
                "block size-7 rounded-full ring-2 ring-transparent ring-offset-2 ring-offset-surface transition peer-checked:ring-fg peer-focus-visible:ring-[var(--ring)]",
                DOT_CLASS[c],
              )}
            />
            <span className="sr-only">{COLOR_NAME[c]}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function CreateLabelForm() {
  const [state, action, pending] = useActionState(createLabelAction, undefined);
  const [color, setColor] = useState<LabelColor>("blue");
  const [name, setName] = useState("");
  // Clear the name after a successful create.
  const [lastOk, setLastOk] = useState<LabelState>(undefined);
  if (state?.ok && state !== lastOk) {
    setLastOk(state);
    setName("");
  }
  return (
    <form action={action} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
        <Field id="label-name" label="New label">
          <Input id="label-name" name="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={LABEL_NAME_MAX} placeholder="e.g. Bug, Design, Client" />
        </Field>
        <Button type="submit" disabled={pending || !name.trim()}>{pending ? "Creating…" : "Create label"}</Button>
      </div>
      <ColorPicker name="color" value={color} onChange={setColor} idPrefix="new" />
      {name.trim() && (
        <p className="flex items-center gap-2 text-sm text-muted">
          Preview: <LabelChip label={{ name: name.trim(), color }} />
        </p>
      )}
      <ActionMessage state={state} />
    </form>
  );
}

export function LabelRowControls({ label }: { label: { id: string; name: string; color: LabelColor; tasks: number } }) {
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [color, setColor] = useState<LabelColor>(label.color);
  const [editState, editAction, saving] = useActionState(async (prev: LabelState, fd: FormData) => {
    const r = await updateLabelAction(prev, fd);
    if (r?.ok) setEditOpen(false);
    return r;
  }, undefined);
  const [deleteState, deleteAction, deleting] = useActionState(deleteLabelAction, undefined);

  return (
    <div className="flex shrink-0 gap-1">
      <Button size="sm" variant="ghost" onClick={() => { setColor(label.color); setEditOpen(true); }} aria-label={`Edit ${label.name}`}>
        <Pencil aria-hidden /> <span className="hidden sm:inline">Edit</span>
      </Button>
      <Button size="sm" variant="ghost" className="text-danger hover:bg-danger-soft hover:text-danger" onClick={() => setDeleteOpen(true)} aria-label={`Delete ${label.name}`}>
        <Trash2 aria-hidden /> <span className="hidden sm:inline">Delete</span>
      </Button>

      {/* Dialogs are only rendered while open: with 100 labels, rendering them all
          (each with a 10-colour picker) made this page ~1.4 MB of HTML. */}
      {editOpen && (
      <Dialog
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title={`Edit ${label.name}`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditOpen(false)}>Cancel</Button>
            <Button type="submit" form={`edit-${label.id}`} disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          </>
        }
      >
        <form id={`edit-${label.id}`} action={editAction} className="space-y-4">
          <input type="hidden" name="id" value={label.id} />
          <Field id={`name-${label.id}`} label="Name">
            <Input id={`name-${label.id}`} name="name" defaultValue={editState?.values?.name ?? label.name} maxLength={LABEL_NAME_MAX} />
          </Field>
          <ColorPicker name="color" value={color} onChange={setColor} idPrefix={`edit-${label.id}`} />
          <ActionMessage state={editState} />
        </form>
      </Dialog>
      )}

      {deleteOpen && (
      <Dialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title={`Delete ${label.name}?`}
        description={
          label.tasks > 0
            ? `It will be removed from ${label.tasks} ${label.tasks === 1 ? "task" : "tasks"}. The tasks themselves stay.`
            : "No tasks use it."
        }
        footer={
          <form action={deleteAction} className="contents">
            <input type="hidden" name="id" value={label.id} />
            <Button variant="secondary" onClick={() => setDeleteOpen(false)}>Cancel</Button>
            <Button type="submit" variant="danger" disabled={deleting}>{deleting ? "Deleting…" : "Delete"}</Button>
          </form>
        }
      >
        <ActionMessage state={deleteState} />
      </Dialog>
      )}
    </div>
  );
}

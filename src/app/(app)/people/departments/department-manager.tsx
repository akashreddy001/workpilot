"use client";

import { Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ActionMessage } from "@/components/ui/feedback";
import { Input } from "@/components/ui/field";

import {
  createDepartmentAction,
  deleteDepartmentAction,
  renameDepartmentAction,
} from "../actions";

type Dept = { id: string; name: string; memberCount: number };

export function CreateDepartmentForm() {
  const [state, action, pending] = useActionState(createDepartmentAction, undefined);
  return (
    <form action={action} className="space-y-3">
      <div className="flex gap-2">
        <label htmlFor="new-department" className="sr-only">New department name</label>
        {/* Keyed on the result so a failed submit keeps the typed name and a successful one clears it. */}
        <Input
          key={state?.error ? `err-${state.values?.name}` : "ok"}
          id="new-department"
          name="name"
          defaultValue={state?.error ? state.values?.name : ""}
          placeholder="New department, e.g. Engineering"
          maxLength={80}
          required
          invalid={state?.error}
          autoFocus={Boolean(state?.error)}
        />
        <Button type="submit" disabled={pending}>
          <Plus aria-hidden />
          {pending ? "Adding…" : "Add"}
        </Button>
      </div>
      <ActionMessage state={state} />
    </form>
  );
}

export function DepartmentRowControls({ dept }: { dept: Dept }) {
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [renameState, renameAction, renaming] = useActionState(async (p: Parameters<typeof renameDepartmentAction>[0], fd: FormData) => {
    const r = await renameDepartmentAction(p, fd);
    if (r?.ok) setEditing(false);
    return r;
  }, undefined);
  const [deleteState, deleteAction, deleting] = useActionState(deleteDepartmentAction, undefined);

  return (
    <div className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:px-6">
      {editing ? (
        <form action={renameAction} className="flex flex-1 items-center gap-2">
          <input type="hidden" name="id" value={dept.id} />
          <label htmlFor={`rename-${dept.id}`} className="sr-only">Department name</label>
          <Input id={`rename-${dept.id}`} name="name" defaultValue={dept.name} maxLength={80} autoFocus required />
          <Button type="submit" size="sm" disabled={renaming} aria-label="Save name">
            <Check aria-hidden />
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(false)} aria-label="Cancel rename">
            <X aria-hidden />
          </Button>
        </form>
      ) : (
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-medium text-fg">{dept.name}</p>
          <p className="text-xs text-muted">
            {dept.memberCount} active {dept.memberCount === 1 ? "member" : "members"}
          </p>
        </div>
      )}
      {!editing && (
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
            <Pencil aria-hidden /> Rename
          </Button>
          <Button size="sm" variant="ghost" className="text-danger hover:bg-danger-soft hover:text-danger" onClick={() => setConfirm(true)}>
            <Trash2 aria-hidden /> Delete
          </Button>
        </div>
      )}
      <ActionMessage state={renameState?.error ? renameState : undefined} className="sm:basis-full" />
      <Dialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={`Delete "${dept.name}"?`}
        description={
          dept.memberCount > 0
            ? `${dept.memberCount} ${dept.memberCount === 1 ? "person is" : "people are"} in this department. They'll stay in the workspace with no department.`
            : "No one is in this department."
        }
        footer={
          <form action={deleteAction} className="contents">
            <input type="hidden" name="id" value={dept.id} />
            <Button variant="secondary" onClick={() => setConfirm(false)}>Cancel</Button>
            <Button type="submit" variant="danger" disabled={deleting}>
              {deleting ? "Deleting…" : "Delete department"}
            </Button>
          </form>
        }
      >
        <ActionMessage state={deleteState} />
      </Dialog>
    </div>
  );
}

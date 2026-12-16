"use client";

import { Pencil } from "lucide-react";
import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ActionMessage } from "@/components/ui/feedback";
import { Field, Input, Textarea } from "@/components/ui/field";

import { deleteTaskAction, updateTaskDetailsAction } from "../actions";
import { MoreMenu } from "./panel-controls";

type Priority = "low" | "medium" | "high" | "urgent";

// ---------- Title and description ----------

export function DetailsEditor({
  taskId,
  task,
  canEdit,
  children,
}: {
  taskId: string;
  task: { title: string; description: string | null; priority: Priority; dueDate: string | null };
  canEdit: boolean;
  /** The read-only view, rendered on the server. */
  children: React.ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [state, action, pending] = useActionState(async (p: Parameters<typeof updateTaskDetailsAction>[0], fd: FormData) => {
    const r = await updateTaskDetailsAction(p, fd);
    if (r?.ok) setEditing(false);
    return r;
  }, undefined);
  const v = { ...task, description: task.description ?? "", dueDate: task.dueDate ?? "", ...(state?.values ?? {}) };
  const err = state?.fieldErrors ?? {};

  if (!editing) {
    return (
      <div className="mb-5">
        {children}
        {canEdit && (
          <Button variant="ghost" size="sm" className="-ml-2 mt-1" onClick={() => setEditing(true)}>
            <Pencil aria-hidden /> Edit details
          </Button>
        )}
      </div>
    );
  }
  return (
    <form key={JSON.stringify(state?.values ?? {})} action={action} className="mb-5 space-y-4" noValidate>
      <input type="hidden" name="taskId" value={taskId} />
      <Field id="title" label="Title" error={err.title}>
        <Input id="title" name="title" defaultValue={v.title} maxLength={200} invalid={err.title} autoFocus />
      </Field>
      <Field id="description" label="Description" error={err.description}>
        <Textarea id="description" name="description" defaultValue={v.description} rows={6} maxLength={5000} invalid={err.description} />
      </Field>
      {/* Changed from the panel's menus; saved here unchanged. */}
      <input type="hidden" name="priority" value={v.priority} />
      <input type="hidden" name="dueDate" value={v.dueDate} />
      <ActionMessage state={state?.error ? state : undefined} />
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
        <Button variant="secondary" onClick={() => setEditing(false)}>Cancel</Button>
      </div>
    </form>
  );
}

// ---------- Delete ----------

/** The panel's "More actions" menu, with the delete confirmation it opens. */
export function TaskMenu({ projectId, label, canDelete, ...menu }: { taskId: string; projectId: string; label: string; canDelete: boolean; canReview: boolean; canReopen: boolean; inSheet: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(deleteTaskAction, undefined);
  return (
    <>
      <MoreMenu {...menu} onDelete={canDelete ? () => setOpen(true) : undefined} />
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={`Delete ${label}?`}
        description="The task and all of its comments will be permanently deleted. This can't be undone."
        footer={
          <form action={action} className="contents">
            <input type="hidden" name="taskId" value={menu.taskId} />
            <input type="hidden" name="projectId" value={projectId} />
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="danger" disabled={pending}>{pending ? "Deleting…" : "Delete task"}</Button>
          </form>
        }
      >
        <ActionMessage state={state} />
      </Dialog>
    </>
  );
}

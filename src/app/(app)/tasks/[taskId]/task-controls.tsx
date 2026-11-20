"use client";

import { ArrowRight, Hand, Pencil, Trash2 } from "lucide-react";
import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ActionMessage } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/field";

import {
  assignTaskAction,
  claimTaskAction,
  deleteTaskAction,
  setTaskStatusAction,
  updateTaskDetailsAction,
} from "../actions";

type Status = "todo" | "in_progress" | "in_review" | "done" | "cancelled";
type Priority = "low" | "medium" | "high" | "urgent";

const STATUS_OPTIONS: { value: Status; label: string }[] = [
  { value: "todo", label: "To do" },
  { value: "in_progress", label: "In progress" },
  { value: "in_review", label: "In review" },
  { value: "done", label: "Done" },
  { value: "cancelled", label: "Cancelled" },
];
const PRIORITY_OPTIONS: { value: Priority; label: string }[] = [
  { value: "urgent", label: "Urgent" },
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
];

// ---------- Status ----------

/**
 * Status changes, as the server allows them for this person (permission
 * model v2): owners and admins get a picker with every allowed status; the
 * assignee gets one button per work step (start, submit for review, back one
 * step). `steps` and `options` come from allowedStatuses() on the server,
 * which the server action checks again.
 */
export function StatusControl({
  taskId,
  status,
  steps,
  options,
  note,
}: {
  taskId: string;
  status: Status;
  /** Buttons, the first one primary. */
  steps: { to: Status; label: string }[];
  /** Picker choices (owners and admins), or null for no picker. */
  options: Status[] | null;
  /** Why something isn't offered (e.g. completing your own task). */
  note?: string;
}) {
  const [state, action, pending] = useActionState(setTaskStatusAction, undefined);
  return (
    <div className="space-y-2">
      {steps.map((step, i) => (
        <form key={step.to} action={action}>
          <input type="hidden" name="taskId" value={taskId} />
          <input type="hidden" name="status" value={step.to} />
          <Button type="submit" variant={i === 0 ? "primary" : "secondary"} className="w-full" disabled={pending}>
            {step.label}
            {i === 0 && <ArrowRight aria-hidden />}
          </Button>
        </form>
      ))}
      {options && options.length > 1 && (
        /* Keyed so the select shows the saved status after each update. */
        <form key={status} action={action} className="flex gap-2">
          <input type="hidden" name="taskId" value={taskId} />
          <label htmlFor="status-select" className="sr-only">Status</label>
          <Select id="status-select" name="status" defaultValue={status}>
            {STATUS_OPTIONS.filter((s) => options.includes(s.value)).map((s) => (
              <option key={s.value} value={s.value}>{s.label}</option>
            ))}
          </Select>
          <Button type="submit" variant="secondary" disabled={pending}>Set</Button>
        </form>
      )}
      {note && <p className="text-xs text-muted">{note}</p>}
      <ActionMessage state={state?.error ? state : undefined} />
    </div>
  );
}

// ---------- Assignee ----------

export function AssigneeControl({
  taskId,
  assigneeId,
  members,
  canAssignAny,
  canClaim,
}: {
  taskId: string;
  assigneeId: string | null;
  members: { userId: string; name: string }[];
  canAssignAny: boolean;
  canClaim: boolean;
}) {
  const [assignState, assign, assigning] = useActionState(assignTaskAction, undefined);
  const [claimState, claim, claiming] = useActionState(claimTaskAction, undefined);
  return (
    <div className="space-y-2">
      {canAssignAny && (
        <form key={assigneeId ?? "none"} action={assign} className="flex gap-2">
          <input type="hidden" name="taskId" value={taskId} />
          <label htmlFor="assignee-select" className="sr-only">Assignee</label>
          <Select id="assignee-select" name="assigneeId" defaultValue={assigneeId ?? ""}>
            <option value="">Unassigned</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>{m.name}</option>
            ))}
          </Select>
          <Button type="submit" variant="secondary" disabled={assigning}>Assign</Button>
        </form>
      )}
      {canClaim && (
        <form action={claim}>
          <input type="hidden" name="taskId" value={taskId} />
          <Button type="submit" variant="secondary" className="w-full" disabled={claiming}>
            <Hand aria-hidden />
            {claiming ? "Taking…" : "Take this task"}
          </Button>
        </form>
      )}
      <ActionMessage state={assignState?.error ? assignState : claimState?.error ? claimState : undefined} />
    </div>
  );
}

// ---------- Title / description / priority / due date ----------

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
      <div className="group relative">
        {children}
        {canEdit && (
          <Button variant="ghost" size="sm" className="mt-3" onClick={() => setEditing(true)}>
            <Pencil aria-hidden /> Edit details
          </Button>
        )}
      </div>
    );
  }
  return (
    <form key={JSON.stringify(state?.values ?? {})} action={action} className="space-y-4" noValidate>
      <input type="hidden" name="taskId" value={taskId} />
      <Field id="title" label="Title" error={err.title}>
        <Input id="title" name="title" defaultValue={v.title} maxLength={200} invalid={err.title} autoFocus />
      </Field>
      <Field id="description" label="Description" error={err.description}>
        <Textarea id="description" name="description" defaultValue={v.description} rows={6} maxLength={5000} invalid={err.description} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="priority" label="Priority">
          <Select id="priority" name="priority" defaultValue={v.priority}>
            {PRIORITY_OPTIONS.map((p) => (
              <option key={p.value} value={p.value}>{p.label}</option>
            ))}
          </Select>
        </Field>
        <Field id="dueDate" label="Due date" error={err.dueDate}>
          <Input id="dueDate" name="dueDate" type="date" defaultValue={v.dueDate} invalid={err.dueDate} />
        </Field>
      </div>
      <ActionMessage state={state?.error ? state : undefined} />
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
        <Button variant="secondary" onClick={() => setEditing(false)}>Cancel</Button>
      </div>
    </form>
  );
}

// ---------- Delete ----------

export function DeleteTask({ taskId, projectId, label }: { taskId: string; projectId: string; label: string }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(deleteTaskAction, undefined);
  return (
    <>
      <Button variant="ghost" size="sm" className="text-danger hover:bg-danger-soft hover:text-danger" onClick={() => setOpen(true)}>
        <Trash2 aria-hidden /> Delete task
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={`Delete ${label}?`}
        description="The task and all of its comments will be permanently deleted. This can't be undone."
        footer={
          <form action={action} className="contents">
            <input type="hidden" name="taskId" value={taskId} />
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

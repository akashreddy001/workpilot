"use client";

import { Plus } from "lucide-react";
import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ActionMessage } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/field";

import { createTaskAction } from "../../tasks/actions";

/**
 * "New task" button + dialog. Managers can assign to anyone active;
 * employees can leave it unassigned or take it themselves.
 */
export function NewTask({
  projectId,
  projectKey,
  assigneeOptions,
}: {
  projectId: string;
  projectKey: string;
  assigneeOptions: { userId: string; name: string }[];
}) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(createTaskAction, undefined);
  const v = state?.values ?? {};
  const err = state?.fieldErrors ?? {};
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus aria-hidden /> New task
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={`New task in ${projectKey}`} className="max-w-xl">
        <form key={JSON.stringify(v)} action={action} className="space-y-4" noValidate>
          <input type="hidden" name="projectId" value={projectId} />
          <Field id="new-title" label="Title" error={err.title}>
            <Input id="new-title" name="title" defaultValue={v.title} maxLength={200} placeholder="What needs doing?" invalid={err.title} autoFocus />
          </Field>
          <Field id="new-description" label="Description" error={err.description}>
            <Textarea id="new-description" name="description" defaultValue={v.description} rows={4} maxLength={5000} placeholder="Details, links, acceptance criteria…" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field id="new-priority" label="Priority">
              <Select id="new-priority" name="priority" defaultValue={v.priority ?? "medium"}>
                <option value="urgent">Urgent</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </Select>
            </Field>
            <Field id="new-assignee" label="Assignee" error={err.assigneeId}>
              <Select id="new-assignee" name="assigneeId" defaultValue={v.assigneeId ?? ""} invalid={err.assigneeId}>
                <option value="">Unassigned</option>
                {assigneeOptions.map((m) => (
                  <option key={m.userId} value={m.userId}>{m.name}</option>
                ))}
              </Select>
            </Field>
            <Field id="new-due" label="Due date" error={err.dueDate}>
              <Input id="new-due" name="dueDate" type="date" defaultValue={v.dueDate} invalid={err.dueDate} />
            </Field>
          </div>
          <ActionMessage state={state?.error ? state : undefined} />
          <div className="flex flex-col-reverse gap-2 border-t border-line pt-4 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={pending}>{pending ? "Creating…" : "Create task"}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

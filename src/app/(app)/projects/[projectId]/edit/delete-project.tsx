"use client";

import { Trash2 } from "lucide-react";
import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ActionMessage } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/field";

import { deleteProjectAction } from "../../actions";

/** Delete with a typed confirmation (the project key), since it can't be undone. */
export function DeleteProject({ projectId, projectKey, taskCount }: { projectId: string; projectKey: string; taskCount: number }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(deleteProjectAction, undefined);
  return (
    <>
      <Button variant="danger" onClick={() => setOpen(true)}>
        <Trash2 aria-hidden /> Delete project
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={`Delete ${projectKey}?`}
        description={`This permanently deletes the project${taskCount > 0 ? ` and its ${taskCount} ${taskCount === 1 ? "task" : "tasks"}, including all comments` : ""}. This can't be undone.`}
      >
        <form action={action} className="space-y-4">
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="expectedKey" value={projectKey} />
          <Field id="confirmKey" label={`Type ${projectKey} to confirm`} error={state?.fieldErrors?.confirmKey}>
            <Input id="confirmKey" name="confirmKey" autoComplete="off" className="font-mono uppercase" invalid={state?.fieldErrors?.confirmKey} />
          </Field>
          <ActionMessage state={state?.error ? { error: state.error } : undefined} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="danger" disabled={pending}>
              {pending ? "Deleting…" : "Delete permanently"}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

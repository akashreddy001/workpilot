"use client";

import { AlertTriangle, Trash2 } from "lucide-react";
import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ActionMessage } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/field";

import { deleteWorkspaceAction, updateSettingsAction } from "./actions";

export function GeneralSettingsForm({ name, slug }: { name: string; slug: string }) {
  const [state, action, pending] = useActionState(updateSettingsAction, undefined);
  const v = { name, slug, ...(state?.values ?? {}) };
  const err = state?.fieldErrors ?? {};
  return (
    // Keyed on the saved values (and failed input) so the form shows the
    // current data after each submit (React resets forms to old defaults).
    <form key={`${name}|${slug}|${JSON.stringify(state?.values ?? {})}`} action={action} className="space-y-5" noValidate>
      <Field id="ws-name" label="Workspace name" error={err.name}>
        <Input id="ws-name" name="name" defaultValue={v.name} maxLength={80} invalid={err.name} />
      </Field>
      <Field id="ws-slug" label="Workspace URL" hint="Lowercase letters, numbers and hyphens." error={err.slug}>
        <div className="flex rounded-xl border border-transparent bg-surface-2 transition-[background-color,border-color,box-shadow] duration-200 focus-within:border-accent focus-within:bg-surface focus-within:ring-4 focus-within:ring-[var(--ring)]">
          <span className="flex items-center pl-3.5 text-sm text-muted">workpilot/</span>
          <input
            id="ws-slug"
            name="slug"
            defaultValue={v.slug}
            maxLength={48}
            aria-invalid={err.slug ? true : undefined}
            aria-describedby={err.slug ? "ws-slug-error" : "ws-slug-hint"}
            className="block w-full min-w-0 rounded-r-xl bg-transparent py-2 pl-0.5 pr-3 text-sm text-fg outline-none"
          />
        </div>
      </Field>
      <ActionMessage state={state?.ok || state?.error ? state : undefined} />
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save changes"}</Button>
      </div>
    </form>
  );
}

export function DeleteWorkspace({
  workspaceName,
  counts,
}: {
  workspaceName: string;
  counts: { members: number; projects: number; tasks: number };
}) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(deleteWorkspaceAction, undefined);
  const [typed, setTyped] = useState("");
  const matches = typed.trim() === workspaceName.trim();
  return (
    <>
      <Button variant="danger" onClick={() => setOpen(true)}>
        <Trash2 aria-hidden /> Delete workspace
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={`Delete ${workspaceName}?`}
        description="This permanently deletes the workspace for everyone. It can't be undone."
      >
        <div className="mb-4 flex gap-3 rounded-lg bg-danger-soft p-3 text-sm text-danger">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>
            {counts.members} {counts.members === 1 ? "member loses" : "members lose"} access, and {counts.projects}{" "}
            {counts.projects === 1 ? "project" : "projects"} with {counts.tasks} {counts.tasks === 1 ? "task" : "tasks"} (and
            all comments, departments and invitations) will be deleted. People&apos;s accounts are kept.
          </p>
        </div>
        <form action={action} className="space-y-4">
          <Field id="confirmName" label={`Type ${workspaceName} to confirm`} error={state?.fieldErrors?.confirmName}>
            <Input
              id="confirmName"
              name="confirmName"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              invalid={state?.fieldErrors?.confirmName}
            />
          </Field>
          <ActionMessage state={state?.error ? state : undefined} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            {/* Disabled until the name matches; the server checks again. */}
            <Button type="submit" variant="danger" disabled={pending || !matches}>
              {pending ? "Deleting…" : "Delete this workspace"}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

"use client";

import { useActionState, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ActionMessage } from "@/components/ui/feedback";
import { Field, Textarea } from "@/components/ui/field";

import type { AdminActionState } from "./actions";

/**
 * A button that opens a dialog asking for a reason (stored in the audit log),
 * then submits a Super Admin action with the given hidden fields.
 */
export function ReasonDialog({
  action: serverAction,
  hidden,
  triggerLabel,
  triggerVariant = "secondary",
  title,
  description,
  confirmLabel,
  danger = false,
  icon,
}: {
  action: (prev: AdminActionState, fd: FormData) => Promise<AdminActionState>;
  hidden: Record<string, string>;
  triggerLabel: string;
  triggerVariant?: "primary" | "secondary" | "ghost" | "danger";
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  icon?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(async (prev: AdminActionState, fd: FormData) => {
    const r = await serverAction(prev, fd);
    if (r?.ok) setOpen(false);
    return r;
  }, undefined);
  return (
    <>
      <Button variant={triggerVariant} size="sm" onClick={() => setOpen(true)}>
        {icon}
        {triggerLabel}
      </Button>
      {state?.ok && <span role="status" className="sr-only">{state.message}</span>}
      <Dialog open={open} onClose={() => setOpen(false)} title={title} description={description}>
        <form key={JSON.stringify(state?.values ?? {})} action={action} className="space-y-4">
          {Object.entries(hidden).map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <Field id="reason" label="Reason" hint="Kept permanently in the audit log." error={state?.fieldErrors?.reason}>
            <Textarea id="reason" name="reason" rows={3} maxLength={500} defaultValue={state?.values?.reason} invalid={state?.fieldErrors?.reason} hasHint autoFocus />
          </Field>
          <ActionMessage state={state?.error ? state : undefined} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant={danger ? "danger" : "primary"} disabled={pending}>
              {pending ? "Working…" : confirmLabel}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

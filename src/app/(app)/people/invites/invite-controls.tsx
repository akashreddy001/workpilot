"use client";

import { Check, Copy, Link2, RotateCw, Send, XCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useState } from "react";

import { ROLE_LABEL } from "@/components/app/nav";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ActionMessage } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/field";
import type { INVITABLE_ROLES } from "@/lib/invites/schemas";

import { createInviteAction, renewInviteAction, revokeInviteAction, type InviteFormState } from "./actions";

type Option = { value: string; label: string };

/** The one-time invite link, with a copy button. */
function LinkReveal({ link }: { link: NonNullable<NonNullable<InviteFormState>["link"]> }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked: the field is selectable as a fallback.
    }
  };
  return (
    <div role="status" className="space-y-2 rounded-xl border border-success/30 bg-success-soft p-4 animate-fade-in">
      <p className="flex items-center gap-2 text-sm font-medium text-success">
        <Link2 className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 wrap-anywhere">
          {link.emailed ? `Invitation emailed to ${link.email}.` : `Invitation created for ${link.email}.`}
        </span>
      </p>
      {!link.emailed && (
        <p className="text-sm wrap-anywhere text-fg">
          {link.note} Send this link to them yourself. It works once, for {link.email} only, and expires in 7 days.
          You won&apos;t be able to see it again.
        </p>
      )}
      <div className="flex gap-2">
        <label htmlFor="invite-link" className="sr-only">Invitation link</label>
        <Input id="invite-link" readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
        <Button type="button" variant="secondary" onClick={copy} aria-label="Copy invitation link">
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          <span className="hidden sm:inline">{copied ? "Copied" : "Copy"}</span>
        </Button>
      </div>
    </div>
  );
}

export function InviteForm({ departments, roles }: { departments: Option[]; /** Roles this person may invite as (admins: manager or employee; owners also admin). */ roles: (typeof INVITABLE_ROLES)[number][] }) {
  const [state, action, pending] = useActionState(createInviteAction, undefined);
  const v = state?.fieldErrors || state?.error ? state.values : undefined;
  const fe = state?.fieldErrors ?? {};

  return (
    <div className="space-y-4">
      {/* Re-keyed after each result: success clears the form, errors keep what was typed. */}
      <form key={state?.ok ? `ok-${state.link?.url}` : JSON.stringify(v ?? {})} action={action} className="grid gap-4 @md:grid-cols-2" noValidate>
        <Field id="invite-email" label="Email address" error={fe.email} className="@md:col-span-2">
          <Input
            id="invite-email"
            name="email"
            type="email"
            autoComplete="off"
            placeholder="name@company.com"
            defaultValue={v?.email}
            invalid={fe.email}
            maxLength={320}
            required
          />
        </Field>
        <Field id="invite-role" label="Role" error={fe.role}>
          <Select id="invite-role" name="role" defaultValue={v?.role ?? "member"} invalid={fe.role}>
            {roles.map((r) => (
              <option key={r} value={r}>{ROLE_LABEL[r]}</option>
            ))}
          </Select>
        </Field>
        <Field id="invite-dept" label="Department" error={fe.departmentId}>
          <Select id="invite-dept" name="departmentId" defaultValue={v?.departmentId ?? ""} invalid={fe.departmentId}>
            <option value="">No department</option>
            {departments.map((d) => (
              <option key={d.value} value={d.value}>{d.label}</option>
            ))}
          </Select>
        </Field>
        <Field id="invite-title" label="Job title" hint="Optional" error={fe.jobTitle} className="@md:col-span-2">
          <Input id="invite-title" name="jobTitle" defaultValue={v?.jobTitle} maxLength={120} invalid={fe.jobTitle} hasHint />
        </Field>
        <div className="@md:col-span-2">
          <Button type="submit" disabled={pending}>
            <Send aria-hidden />
            {pending ? "Creating…" : "Create invitation"}
          </Button>
        </div>
      </form>
      {state?.error && <ActionMessage state={{ error: state.error }} />}
      {state?.link && <LinkReveal link={state.link} />}
    </div>
  );
}

export function InviteRowActions({ inviteId, email }: { inviteId: string; email: string }) {
  const [open, setOpen] = useState<"renew" | "revoke" | null>(null);
  const close = () => setOpen(null);
  return (
    <div className="flex gap-1">
      <Button size="sm" variant="ghost" onClick={() => setOpen("renew")}>
        <RotateCw aria-hidden /> New link
      </Button>
      <Button size="sm" variant="ghost" className="text-danger hover:bg-danger-soft hover:text-danger" onClick={() => setOpen("revoke")}>
        <XCircle aria-hidden /> Revoke
      </Button>
      {/* Mounted only while open, so each opening starts fresh. */}
      {open === "renew" && <RenewDialog inviteId={inviteId} email={email} onClose={close} />}
      {open === "revoke" && <RevokeDialog inviteId={inviteId} email={email} onClose={close} />}
    </div>
  );
}

function RenewDialog({ inviteId, email, onClose: close }: { inviteId: string; email: string; onClose: () => void }) {
  const router = useRouter();
  const [state, action, pending] = useActionState(renewInviteAction, undefined);
  const onClose = () => {
    close();
    if (state?.link) router.refresh(); // show the renewed invite in the list
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`New link for ${email}`}
      description="The current link stops working and a new one, valid for 7 days, is created."
      footer={
        state?.link ? (
          <Button variant="secondary" onClick={onClose}>Done</Button>
        ) : (
          <form action={action} className="contents">
            <input type="hidden" name="inviteId" value={inviteId} />
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={pending}>{pending ? "Creating…" : "Create new link"}</Button>
          </form>
        )
      }
    >
      {state?.link ? <LinkReveal link={state.link} /> : <ActionMessage state={state} />}
    </Dialog>
  );
}

function RevokeDialog({ inviteId, email, onClose }: { inviteId: string; email: string; onClose: () => void }) {
  const [state, action, pending] = useActionState(async (p: InviteFormState, fd: FormData) => {
    const r = await revokeInviteAction(p, fd);
    if (r?.ok) onClose();
    return r;
  }, undefined);
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Revoke the invitation for ${email}?`}
      description="The link stops working right away. You can invite them again later."
      footer={
        <form action={action} className="contents">
          <input type="hidden" name="inviteId" value={inviteId} />
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="danger" disabled={pending}>{pending ? "Revoking…" : "Revoke invitation"}</Button>
        </form>
      }
    >
      <ActionMessage state={state?.error ? state : undefined} />
    </Dialog>
  );
}

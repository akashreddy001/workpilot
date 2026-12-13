"use client";

import { KeyRound, LogOut, MonitorSmartphone } from "lucide-react";
import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ActionMessage } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/field";

import {
  changePasswordAction,
  setEmailNotificationsAction,
  signOutEverywhereAction,
  signOutOthersAction,
  updateNameAction,
} from "./actions";

export function NameForm({ name }: { name: string }) {
  const [state, action, pending] = useActionState(updateNameAction, undefined);
  const value = state?.values?.name ?? name;
  const err = state?.fieldErrors?.name;
  return (
    // Keyed so the field shows the saved name after success and keeps typed text on errors.
    <form key={`${name}|${state?.values?.name ?? ""}`} action={action} className="space-y-4" noValidate>
      <Field id="account-name" label="Full name" hint="Shown to people in your workspace." error={err}>
        <Input id="account-name" name="name" defaultValue={value} maxLength={80} autoComplete="name" invalid={err} hasHint />
      </Field>
      <ActionMessage state={state?.ok || state?.error ? state : undefined} />
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save name"}</Button>
      </div>
    </form>
  );
}

export function EmailNotificationsForm({ on }: { on: boolean }) {
  const [state, action, pending] = useActionState(setEmailNotificationsAction, undefined);
  return (
    <form key={String(on)} action={action} className="space-y-4">
      <label htmlFor="email-notifications" className="flex items-start gap-3 text-sm text-fg">
        <input
          id="email-notifications"
          name="emailNotifications"
          type="checkbox"
          defaultChecked={on}
          className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[var(--color-accent)]"
          aria-describedby="email-notifications-hint"
        />
        <span>
          Email me about my tasks
          <span id="email-notifications-hint" className="mt-0.5 block text-xs text-muted">
            When a task is assigned to you, you&apos;re mentioned, work is submitted for your review, or your work is
            approved, sent back or reopened. Comments and due dates stay in WorkPilot.
          </span>
        </span>
      </label>
      <ActionMessage state={state?.ok || state?.error ? state : undefined} />
      <div className="flex justify-end">
        <Button type="submit" variant="secondary" disabled={pending}>{pending ? "Saving…" : "Save email setting"}</Button>
      </div>
    </form>
  );
}

export function PasswordForm() {
  const [state, action, pending] = useActionState(changePasswordAction, undefined);
  const fe = state?.fieldErrors ?? {};
  return (
    // Passwords are never sent back; the form clears after every submit.
    <form key={JSON.stringify(state ?? {})} action={action} className="space-y-4" noValidate>
      <Field id="pw-current" label="Current password" error={fe.current}>
        <Input id="pw-current" name="current" type="password" autoComplete="current-password" invalid={fe.current} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="pw-new" label="New password" hint="At least 8 characters." error={fe.password}>
          <Input id="pw-new" name="password" type="password" autoComplete="new-password" invalid={fe.password} hasHint />
        </Field>
        <Field id="pw-confirm" label="Confirm new password" error={fe.confirm}>
          <Input id="pw-confirm" name="confirm" type="password" autoComplete="new-password" invalid={fe.confirm} />
        </Field>
      </div>
      <ActionMessage state={state?.ok || state?.error ? state : undefined} />
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          <KeyRound aria-hidden />
          {pending ? "Changing…" : "Change password"}
        </Button>
      </div>
    </form>
  );
}

export function SessionControls({ sessions }: { sessions: number }) {
  const [state, othersAction, pendingOthers] = useActionState(signOutOthersAction, undefined);
  const [confirm, setConfirm] = useState(false);
  const others = Math.max(0, sessions - 1);
  return (
    <div className="space-y-4">
      <p className="flex items-center gap-2 text-sm text-fg">
        <MonitorSmartphone className="size-4 text-muted" aria-hidden />
        {others === 0
          ? "You're only signed in on this device."
          : `You're signed in on this device and ${others} other ${others === 1 ? "device" : "devices"}.`}
      </p>
      <ActionMessage state={state} />
      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
        <form action={othersAction}>
          <Button type="submit" variant="secondary" disabled={pendingOthers || others === 0} className="w-full sm:w-auto">
            {pendingOthers ? "Signing out…" : "Sign out other devices"}
          </Button>
        </form>
        <Button variant="danger" onClick={() => setConfirm(true)}>
          <LogOut aria-hidden /> Sign out everywhere
        </Button>
      </div>
      <Dialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Sign out everywhere?"
        description="You'll be signed out on every device, including this one, and will need to sign in again."
        footer={
          <form action={signOutEverywhereAction} className="contents">
            <Button variant="secondary" onClick={() => setConfirm(false)}>Cancel</Button>
            <Button type="submit" variant="danger">Sign out everywhere</Button>
          </form>
        }
      />
    </div>
  );
}

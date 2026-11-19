"use client";

import { useActionState } from "react";

import { Field, FormAlert, SubmitButton } from "@/app/(auth)/ui";

import { resetPasswordAction } from "./actions";

export function ResetPasswordForm() {
  const [state, action, pending] = useActionState(resetPasswordAction, undefined);
  return (
    <form key={JSON.stringify(state ?? {})} action={action} className="space-y-4" noValidate>
      {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
      <Field label="New password" name="password" type="password" autoComplete="new-password" error={state?.fieldErrors?.password} />
      <Field label="Confirm new password" name="confirm" type="password" autoComplete="new-password" error={state?.fieldErrors?.confirm} />
      <SubmitButton pending={pending}>{pending ? "Saving…" : "Set new password"}</SubmitButton>
    </form>
  );
}

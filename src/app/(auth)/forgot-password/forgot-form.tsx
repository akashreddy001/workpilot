"use client";

import { useActionState } from "react";

import { requestPasswordReset } from "../actions";
import { Field, FormAlert, SubmitButton } from "../ui";

export function ForgotPasswordForm() {
  const [state, action, pending] = useActionState(requestPasswordReset, undefined);
  if (state?.message) return <FormAlert tone="success">{state.message}</FormAlert>;
  return (
    <form action={action} className="space-y-4" noValidate>
      {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
      <Field label="Email" name="email" type="email" autoComplete="email" defaultValue={state?.email} error={state?.fieldErrors?.email} />
      <SubmitButton pending={pending}>{pending ? "Sending…" : "Send reset link"}</SubmitButton>
    </form>
  );
}

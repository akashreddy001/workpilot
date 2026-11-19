"use client";

import { useActionState } from "react";

import { resendConfirmation } from "./actions";
import { Field, FormAlert, SubmitButton } from "./ui";

/**
 * Asks Supabase to send the sign-up confirmation email again.
 * With `email`, it's a single button for that address (after sign-up, or when
 * sign-in says the email isn't confirmed). Without, it asks for the address.
 * The email is posted in the form body, never put in a URL.
 */
export function ResendConfirmationForm({ email, next = "/dashboard" }: { email?: string; next?: string }) {
  const [state, action, pending] = useActionState(resendConfirmation, undefined);

  if (state?.message) return <FormAlert tone="success">{state.message}</FormAlert>;

  return (
    <form action={action} className="space-y-4" noValidate>
      <input type="hidden" name="next" value={state?.next ?? next} />
      {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
      {email ? (
        <input type="hidden" name="email" value={email} />
      ) : (
        <Field label="Email" name="email" type="email" autoComplete="email" defaultValue={state?.email} error={state?.fieldErrors?.email} />
      )}
      <SubmitButton pending={pending} variant={email ? "secondary" : "primary"}>
        {pending ? "Sending…" : email ? "Send the confirmation email again" : "Send confirmation email"}
      </SubmitButton>
    </form>
  );
}

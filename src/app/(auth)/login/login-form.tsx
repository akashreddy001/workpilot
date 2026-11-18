"use client";

import { useSearchParams } from "next/navigation";
import { useActionState } from "react";

import { login } from "../actions";
import { Field, FormAlert, SubmitButton } from "../ui";

export function LoginForm() {
  const params = useSearchParams();
  const next = params.get("next") ?? "/dashboard";
  const sessionEnded = params.get("notice") === "session-ended";
  const [state, action, pending] = useActionState(login, undefined);

  return (
    <form action={action} className="space-y-4" noValidate>
      <input type="hidden" name="next" value={next} />
      {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
      {!state?.error && sessionEnded && (
        <FormAlert tone="error">Your session has ended. Please sign in again.</FormAlert>
      )}
      <Field
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        defaultValue={state?.email}
        error={state?.fieldErrors?.email}
      />
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete="current-password"
        error={state?.fieldErrors?.password}
      />
      <SubmitButton pending={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </SubmitButton>
    </form>
  );
}

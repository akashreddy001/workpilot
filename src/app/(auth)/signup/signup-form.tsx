"use client";

import { useSearchParams } from "next/navigation";
import { useActionState } from "react";

import { signup } from "../actions";
import { ResendConfirmationForm } from "../resend-form";
import { Field, FormAlert, SubmitButton } from "../ui";

export function SignupForm() {
  const next = useSearchParams().get("next") ?? "/dashboard";
  const [state, action, pending] = useActionState(signup, undefined);

  if (state?.message) {
    return (
      <div className="space-y-4">
        <FormAlert tone="success">{state.message}</FormAlert>
        {state.email && (
          <div className="border-t border-zinc-200 pt-4 dark:border-zinc-800">
            <p className="mb-3 text-sm text-zinc-600 dark:text-zinc-400">
              Nothing after a few minutes? Check your spam folder, then:
            </p>
            <ResendConfirmationForm email={state.email} next={state.next ?? next} />
          </div>
        )}
      </div>
    );
  }

  return (
    <form action={action} className="space-y-4" noValidate>
      <input type="hidden" name="next" value={next} />
      {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
      <Field
        label="Full name"
        name="name"
        autoComplete="name"
        defaultValue={state?.name}
        error={state?.fieldErrors?.name}
      />
      <Field
        label="Work email"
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
        autoComplete="new-password"
        error={state?.fieldErrors?.password}
      />
      <SubmitButton pending={pending}>
        {pending ? "Creating account…" : "Create account"}
      </SubmitButton>
    </form>
  );
}

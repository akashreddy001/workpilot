"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useActionState } from "react";

import { login } from "../actions";
import { ResendConfirmationForm } from "../resend-form";
import { Field, FormAlert, SubmitButton } from "../ui";

const NOTICES: Record<string, { tone: "error" | "success"; text: string }> = {
  "session-ended": { tone: "error", text: "Your session has ended. Please sign in again." },
  "signed-out-everywhere": { tone: "success", text: "You've been signed out on all your devices." },
  "password-reset": { tone: "success", text: "Your password was changed. Sign in with the new one." },
};

export function LoginForm() {
  const params = useSearchParams();
  const next = params.get("next") ?? "/dashboard";
  const notice = NOTICES[params.get("notice") ?? ""];
  const [state, action, pending] = useActionState(login, undefined);

  return (
    <>
      <form action={action} className="space-y-4" noValidate>
        <input type="hidden" name="next" value={next} />
        {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
        {!state?.error && notice && <FormAlert tone={notice.tone}>{notice.text}</FormAlert>}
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
        <p className="-mt-2 text-right text-sm">
          <Link href="/forgot-password" className="text-zinc-600 underline-offset-2 hover:underline dark:text-zinc-400">
            Forgot password?
          </Link>
        </p>
        <SubmitButton pending={pending}>
          {pending ? "Signing in…" : "Sign in"}
        </SubmitButton>
      </form>
      {/* A separate form: forms can't be nested. */}
      {state?.needsConfirmation && state.email && (
        <div className="mt-4 border-t border-zinc-200 pt-4 dark:border-zinc-800">
          <p className="mb-3 text-sm text-zinc-600 dark:text-zinc-400">Didn’t get the email, or the link expired?</p>
          <ResendConfirmationForm key={state.email} email={state.email} next={state.next ?? next} />
        </div>
      )}
    </>
  );
}

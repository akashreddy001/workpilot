"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useActionState, useEffect, useState } from "react";

import { login } from "../actions";
import { ResendConfirmationForm } from "../resend-form";
import { PasswordField, Spinner } from "../password-field";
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
  const router = useRouter();

  // Count answers, so a second refusal plays the same motion again.
  const [answer, setAnswer] = useState({ state, n: 0 });
  if (answer.state !== state) setAnswer({ state, n: answer.n + 1 });

  const signedIn = Boolean(state?.signedIn);
  const line = signedIn ? "success" : state?.error || state?.fieldErrors?.password ? "error" : "idle";

  // Green first, then open the app. Only reached after the server signed in.
  const target = state?.signedIn ? state.next : undefined;
  useEffect(() => {
    if (!target) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const t = window.setTimeout(() => router.replace(target), calm ? 0 : 450);
    return () => window.clearTimeout(t);
  }, [target, router]);

  return (
    <>
      <form action={action} className="space-y-4" noValidate>
        <input type="hidden" name="next" value={next} />
        {state?.error && (
          <div key={answer.n} className="ui-rise">
            <FormAlert tone="error">{state.error}</FormAlert>
          </div>
        )}
        {!state?.error && !signedIn && notice && <FormAlert tone={notice.tone}>{notice.text}</FormAlert>}
        {signedIn && <p role="status" className="sr-only">Signed in. Opening WorkPilot…</p>}
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          defaultValue={state?.email}
          error={state?.fieldErrors?.email}
        />
        <PasswordField error={state?.fieldErrors?.password} line={line} attempt={answer.n} />
        <p className="-mt-2 text-right text-sm">
          <Link href="/forgot-password" className="text-muted underline-offset-2 hover:underline">
            Forgot password?
          </Link>
        </p>
        <SubmitButton pending={pending || signedIn} spinner={<Spinner />}>
          {pending || signedIn ? "Signing in…" : "Sign in"}
        </SubmitButton>
        {target && (
          <noscript>
            <p className="text-center text-sm">
              <a href={target} className="underline">Continue to WorkPilot</a>
            </p>
          </noscript>
        )}
      </form>
      {/* A separate form: forms can't be nested. */}
      {state?.needsConfirmation && state.email && (
        <div className="mt-4 border-t border-line pt-4">
          <p className="mb-3 text-sm text-muted">Didn’t get the email, or the link expired?</p>
          <ResendConfirmationForm key={state.email} email={state.email} next={state.next ?? next} />
        </div>
      )}
    </>
  );
}

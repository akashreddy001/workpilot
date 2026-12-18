"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { startTransition, useActionState, useCallback, useEffect, useState } from "react";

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
  // The last refusal is kept so its message can fold away instead of vanishing.
  const [answer, setAnswer] = useState({ state, n: 0, lastError: state?.error });
  if (answer.state !== state) setAnswer({ state, n: answer.n + 1, lastError: state?.error ?? answer.lastError });

  // The refusal's message waits until the dots have been thrown out.
  const [errorShown, setErrorShown] = useState(0);
  // Once shown, it stays put for later refusals, so the field never moves under the dots.
  const showError = Boolean(state?.error) && errorShown > 0;

  const signedIn = Boolean(state?.signedIn);
  const outcome =
    answer.n === 0 || pending
      ? null
      : signedIn
        ? ({ kind: "success", n: answer.n } as const)
        : state?.error || state?.fieldErrors?.password
          ? ({ kind: "error", n: answer.n } as const)
          : null;

  // The checkmark first, then open the app. Only reached after the server signed in.
  const target = state?.signedIn ? state.next : undefined;
  const open = useCallback(() => {
    if (target) router.replace(target);
  }, [target, router]);
  // Should the animation be cut short, open the app anyway.
  useEffect(() => {
    if (!target) return;
    // Load the app while the checkmark plays, so it can open without a wait.
    router.prefetch(target);
    const t = window.setTimeout(() => router.replace(target), 4000);
    return () => window.clearTimeout(t);
  }, [target, router]);

  // Submit without the automatic form reset, so the dots stay until they have fallen.
  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending || signedIn) return;
    const data = new FormData(e.currentTarget);
    startTransition(() => action(data));
  };

  return (
    <>
      <form action={action} onSubmit={submit} className="space-y-4" noValidate>
        <input type="hidden" name="next" value={next} />
        {answer.lastError && (
          <div
            className="ui-fold"
            // On success the space is kept (hidden), so the field doesn't move under the dots.
            data-open={Boolean(showError) || signedIn}
            data-hold={signedIn || undefined}
            aria-hidden={!showError || undefined}
          >
            <div key={errorShown} className="ui-rise">
              <FormAlert tone="error">{state?.error ?? answer.lastError}</FormAlert>
            </div>
        </div>
        )}
        {!answer.lastError && !signedIn && notice && <FormAlert tone={notice.tone}>{notice.text}</FormAlert>}
        {signedIn && <p role="status" className="sr-only">Signed in. Opening WorkPilot…</p>}
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          defaultValue={state?.email}
          error={state?.fieldErrors?.email}
        />
        <PasswordField
          error={state?.fieldErrors?.password}
          outcome={outcome}
          onSuccessShown={open}
          onErrorShown={setErrorShown}
        />
        <p className="-mt-2 text-right text-sm">
          <Link href="/forgot-password" className="text-muted underline-offset-2 hover:underline">
            Forgot password?
          </Link>
        </p>
        <div className="ui-keep">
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
        </div>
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

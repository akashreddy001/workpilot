"use client";

import { useSearchParams } from "next/navigation";
import { useActionState, useState } from "react";

import { controlClass } from "@/components/ui/field";
import { cn } from "@/lib/cn";

import { signup } from "../actions";
import { PasswordToggleButton } from "../password-toggle";
import { ResendConfirmationForm } from "../resend-form";
import { Field, FormAlert, SubmitButton } from "../ui";

export function SignupForm() {
  const next = useSearchParams().get("next") ?? "/dashboard";
  const [state, action, pending] = useActionState(signup, undefined);
  const [showPassword, setShowPassword] = useState(false);

  if (state?.message) {
    return (
      <div className="space-y-4">
        <FormAlert tone="success">{state.message}</FormAlert>
        {state.email && (
          <div className="border-t border-line pt-4">
            <p className="mb-3 text-sm text-muted">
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
      <div>
        <label htmlFor="password" className="block text-sm font-medium text-fg">
          Password
        </label>
        <div className="relative mt-1.5">
          <input
            id="password"
            name="password"
            type={showPassword ? "text" : "password"}
            autoComplete="new-password"
            aria-invalid={state?.fieldErrors?.password ? true : undefined}
            aria-describedby={state?.fieldErrors?.password ? "password-error" : undefined}
            className={cn(controlClass, "h-11 pr-11")}
          />
          <PasswordToggleButton
            visible={showPassword}
            onToggle={() => setShowPassword((v) => !v)}
            disabled={pending}
          />
        </div>
        {state?.fieldErrors?.password && (
          <p id="password-error" className="mt-1 text-sm text-danger">
            {state.fieldErrors.password}
          </p>
        )}
      </div>
      <SubmitButton pending={pending}>
        {pending ? "Creating account…" : "Create account"}
      </SubmitButton>
    </form>
  );
}

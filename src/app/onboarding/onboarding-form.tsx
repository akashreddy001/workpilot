"use client";

import { useActionState, useState } from "react";

import { FormAlert, SubmitButton } from "@/app/(auth)/ui";
import { controlClass } from "@/components/ui/field";
import { cn } from "@/lib/cn";

import { createWorkspace } from "./actions";

function toSlug(value: string) {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
}

export function OnboardingForm() {
  const [state, action, pending] = useActionState(createWorkspace, undefined);
  const [name, setName] = useState(state?.name ?? "");
  const [slug, setSlug] = useState(state?.slug ?? "");
  const [slugEdited, setSlugEdited] = useState(false);

  return (
    <form action={action} className="space-y-4" noValidate>
      {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}

      <div>
        <label htmlFor="name" className="block text-sm font-medium text-fg">
          Workspace name
        </label>
        <input
          id="name"
          name="name"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (!slugEdited) setSlug(toSlug(e.target.value));
          }}
          placeholder="Acme Inc."
          autoComplete="organization"
          aria-invalid={state?.fieldErrors?.name ? true : undefined}
          aria-describedby={state?.fieldErrors?.name ? "name-error" : undefined}
          className={cn(controlClass, "mt-1.5 h-11")}
        />
        {state?.fieldErrors?.name && (
          <p id="name-error" className="mt-1 text-sm text-danger">
            {state.fieldErrors.name}
          </p>
        )}
      </div>

      <div>
        <label htmlFor="slug" className="block text-sm font-medium text-fg">
          Workspace URL
        </label>
        <div className="mt-1.5 flex h-11 rounded-xl border border-transparent bg-surface-2 transition-[background-color,border-color,box-shadow] duration-200 focus-within:border-accent focus-within:bg-surface focus-within:ring-4 focus-within:ring-[var(--ring)]">
          <span className="flex items-center pl-3.5 text-sm text-muted">
            workpilot/
          </span>
          <input
            id="slug"
            name="slug"
            value={slug}
            onChange={(e) => {
              setSlugEdited(true);
              setSlug(e.target.value.toLowerCase());
            }}
            placeholder="acme"
            aria-invalid={state?.fieldErrors?.slug ? true : undefined}
            aria-describedby={state?.fieldErrors?.slug ? "slug-error" : undefined}
            className="block w-full min-w-0 rounded-r-xl bg-transparent pl-0.5 pr-3 text-sm text-fg outline-none"
          />
        </div>
        {state?.fieldErrors?.slug && (
          <p id="slug-error" className="mt-1 text-sm text-danger">
            {state.fieldErrors.slug}
          </p>
        )}
      </div>

      <SubmitButton pending={pending}>
        {pending ? "Creating workspace…" : "Create workspace"}
      </SubmitButton>
    </form>
  );
}

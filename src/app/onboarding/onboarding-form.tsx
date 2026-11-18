"use client";

import { useActionState, useState } from "react";

import { FormAlert, SubmitButton } from "@/app/(auth)/ui";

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
        <label htmlFor="name" className="block text-sm font-medium text-zinc-800 dark:text-zinc-200">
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
          className="mt-1 block w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10 aria-invalid:border-red-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50"
        />
        {state?.fieldErrors?.name && (
          <p id="name-error" className="mt-1 text-sm text-red-600 dark:text-red-400">
            {state.fieldErrors.name}
          </p>
        )}
      </div>

      <div>
        <label htmlFor="slug" className="block text-sm font-medium text-zinc-800 dark:text-zinc-200">
          Workspace URL
        </label>
        <div className="mt-1 flex rounded-md border border-zinc-300 focus-within:border-zinc-900 focus-within:ring-2 focus-within:ring-zinc-900/10 dark:border-zinc-700">
          <span className="flex items-center rounded-l-md bg-zinc-100 px-3 text-sm text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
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
            className="block w-full min-w-0 rounded-r-md bg-white px-3 py-2 text-sm text-zinc-900 outline-none dark:bg-zinc-950 dark:text-zinc-50"
          />
        </div>
        {state?.fieldErrors?.slug && (
          <p id="slug-error" className="mt-1 text-sm text-red-600 dark:text-red-400">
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

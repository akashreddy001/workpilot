import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/cn";

export const controlClass =
  "block w-full rounded-xl border border-transparent bg-surface-2 px-3.5 text-sm text-fg transition-[background-color,border-color,box-shadow] duration-200 placeholder:text-subtle hover:bg-surface-hover focus:border-accent focus:bg-surface focus:outline-none focus:ring-4 focus:ring-[var(--ring)] aria-invalid:border-danger disabled:cursor-not-allowed disabled:opacity-60";

/** Label + control + hint/error, with the right aria wiring. */
export function Field({
  id,
  label,
  hint,
  error,
  children,
  className,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <label htmlFor={id} className="block text-sm font-medium text-fg">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-sm text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function describedBy(id: string | undefined, error?: string, hint?: boolean) {
  if (!id) return undefined;
  if (error) return `${id}-error`;
  if (hint) return `${id}-hint`;
  return undefined;
}

type ControlExtras = { invalid?: string; hasHint?: boolean };

export function Input({
  className,
  invalid,
  hasHint,
  id,
  ...props
}: ComponentProps<"input"> & ControlExtras) {
  return (
    <input
      id={id}
      aria-invalid={invalid ? true : undefined}
      aria-describedby={describedBy(id, invalid, hasHint)}
      className={cn(controlClass, "h-10 pointer-coarse:h-11", className)}
      {...props}
    />
  );
}

export function Textarea({
  className,
  invalid,
  hasHint,
  id,
  ...props
}: ComponentProps<"textarea"> & ControlExtras) {
  return (
    <textarea
      id={id}
      aria-invalid={invalid ? true : undefined}
      aria-describedby={describedBy(id, invalid, hasHint)}
      className={cn(controlClass, "min-h-24 py-2", className)}
      {...props}
    />
  );
}

export function Select({
  className,
  invalid,
  hasHint,
  id,
  children,
  ...props
}: ComponentProps<"select"> & ControlExtras) {
  return (
    <select
      id={id}
      aria-invalid={invalid ? true : undefined}
      aria-describedby={describedBy(id, invalid, hasHint)}
      className={cn(controlClass, "h-10 pr-8 pointer-coarse:h-11", className)}
      {...props}
    >
      {children}
    </select>
  );
}

import { CircleAlert, CircleCheck } from "lucide-react";

import { cn } from "@/lib/cn";

/** Inline result of a form action (success or error), announced to screen readers. */
export function ActionMessage({
  state,
  className,
}: {
  state: { ok?: boolean; error?: string; message?: string } | undefined;
  className?: string;
}) {
  if (!state?.error && !state?.message) return null;
  const error = Boolean(state.error);
  return (
    <p
      role={error ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2 rounded-lg px-3 py-2 text-sm animate-fade-in [&_svg]:mt-0.5 [&_svg]:size-4 [&_svg]:shrink-0",
        error ? "bg-danger-soft text-danger" : "bg-success-soft text-success",
        className,
      )}
    >
      {error ? <CircleAlert aria-hidden /> : <CircleCheck aria-hidden />}
      <span className="min-w-0 wrap-anywhere">{state.error ?? state.message}</span>
    </p>
  );
}

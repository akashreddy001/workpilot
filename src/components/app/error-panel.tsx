"use client";

import { RotateCw, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";

/** The reference shown to users: the server error's digest (matches the log line), never its message. */
export function errorReference(error: unknown): string | null {
  return error instanceof Error && typeof (error as { digest?: unknown }).digest === "string"
    ? (error as Error & { digest: string }).digest
    : null;
}

export function ErrorPanel({ error, retry }: { error: unknown; retry: () => void }) {
  const ref = errorReference(error);
  return (
    <div role="alert" className="mx-auto max-w-lg rounded-xl border border-line bg-surface p-6 text-center shadow-sm sm:p-8">
      <span className="mx-auto inline-flex size-11 items-center justify-center rounded-xl bg-danger-soft text-danger">
        <TriangleAlert className="size-5" aria-hidden />
      </span>
      <h1 className="mt-4 text-lg font-semibold text-fg">Something went wrong</h1>
      <p className="mt-1 text-sm text-muted">This page couldn&apos;t load. Your work is saved. Try again, and if it keeps happening, send this reference to your admin.</p>
      {ref && (
        <p className="mt-3 text-xs text-subtle">
          Reference: <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-fg">{ref}</code>
        </p>
      )}
      <div className="mt-5 flex justify-center gap-2">
        <Button onClick={() => retry()}>
          <RotateCw aria-hidden /> Try again
        </Button>
        <a href="/dashboard" className="inline-flex items-center rounded-lg px-3 text-sm font-medium text-muted hover:text-fg">Go to dashboard</a>
      </div>
    </div>
  );
}

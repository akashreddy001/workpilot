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
    <div role="alert" className="ui-card mx-auto max-w-lg p-6 text-center sm:p-8">
      <TriangleAlert className="mx-auto size-7 text-danger" strokeWidth={1.8} aria-hidden />
      <h1 className="mt-3 text-[21px] font-semibold tracking-[-0.02em] text-fg">Something went wrong</h1>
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
        <a href="/dashboard" className="td-tbtn">Go to Today</a>
      </div>
    </div>
  );
}

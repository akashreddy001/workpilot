"use client";

import { ErrorPanel } from "@/components/app/error-panel";

// Errors inside the app keep the sidebar; only the page area shows this.
export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="py-10">
      <ErrorPanel error={error} retry={retry} />
    </div>
  );
}

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { signOut } from "@/app/(auth)/actions";
import { requireUser } from "@/lib/auth/dal";
import { getUserWorkspaces, isUserSuspended } from "@/lib/workspaces";

export const metadata: Metadata = { title: "Access suspended · WorkPilot" };

async function SuspendedReason() {
  const user = await requireUser();
  const [accountSuspended, memberships] = await Promise.all([
    isUserSuspended(user.id),
    getUserWorkspaces(user.id),
  ]);

  // Nothing is actually suspended: send them back.
  if (!accountSuspended && memberships.some((m) => m.active)) redirect("/dashboard");
  if (!accountSuspended && memberships.length === 0) redirect("/onboarding");

  const workspaceSuspended = memberships.some(
    (m) => m.inactiveReason === "workspace_suspended",
  );

  const message = accountSuspended
    ? "Your WorkPilot account has been suspended."
    : workspaceSuspended
      ? "Your workspace has been suspended."
      : "Your access to this workspace has been suspended by a workspace admin.";

  return (
    <>
      <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{message}</p>
      <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
        {accountSuspended || workspaceSuspended
          ? "Contact WorkPilot support if you think this is a mistake."
          : "Contact your workspace owner or admin to restore access."}
      </p>
    </>
  );
}

export default function SuspendedPage() {
  return (
    <main className="flex flex-1 items-center justify-center bg-zinc-50 px-4 py-12 dark:bg-zinc-950">
      <div className="w-full max-w-sm rounded-xl border border-zinc-200 bg-white p-6 text-center shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-50">
          Access suspended
        </h1>
        <Suspense fallback={<div className="h-16" />}>
          <SuspendedReason />
        </Suspense>
        <form action={signOut} className="mt-6">
          <button
            type="submit"
            className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            Sign out
          </button>
        </form>
      </div>
    </main>
  );
}

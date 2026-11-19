import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { signOut } from "@/app/(auth)/actions";
import { requireUser } from "@/lib/auth/dal";
import { WORKSPACE_CREATION_CLOSED_MESSAGE } from "@/lib/security/workspace-creation";
import { getUserWorkspaces, isUserSuspended, isWorkspaceCreationOpen } from "@/lib/workspaces";

import { OnboardingForm } from "./onboarding-form";

export const metadata: Metadata = { title: "Create your workspace · WorkPilot" };

// Users who already belong to a workspace (even a suspended one) skip
// onboarding; suspended accounts can't create workspaces.
async function OnboardingGate() {
  const user = await requireUser();
  const [suspended, memberships, open] = await Promise.all([
    isUserSuspended(user.id),
    getUserWorkspaces(user.id),
    isWorkspaceCreationOpen(),
  ]);
  if (suspended) redirect("/suspended");
  if (memberships.length > 0) redirect("/dashboard");
  if (!open) {
    return (
      <div role="status" className="rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-sm text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800/50 dark:text-zinc-300">
        <p className="font-medium text-zinc-900 dark:text-zinc-50">You’re signed in, but not part of a workspace yet.</p>
        <p className="mt-1">{WORKSPACE_CREATION_CLOSED_MESSAGE}</p>
        <form action={signOut} className="mt-3">
          Signed in with the wrong account?{" "}
          <button type="submit" className="font-medium text-zinc-900 underline dark:text-zinc-50">Sign out</button>
        </form>
      </div>
    );
  }
  return <OnboardingForm />;
}

export default function OnboardingPage() {
  return (
    <main className="flex flex-1 items-center justify-center bg-zinc-50 px-4 py-12 dark:bg-zinc-950">
      <div className="w-full max-w-md">
        <p className="mb-8 text-center text-lg font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          WorkPilot
        </p>
        <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-50">
            Create your workspace
          </h1>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            A workspace holds your team’s projects and tasks. You’ll be its
            owner and can invite admins and employees later.
          </p>
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            Joining an existing team instead? Open the invitation link you were sent.
          </p>
          <div className="mt-6">
            <Suspense fallback={<div className="h-52" />}>
              <OnboardingGate />
            </Suspense>
          </div>
        </div>
      </div>
    </main>
  );
}

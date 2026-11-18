import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { requireUser } from "@/lib/auth/dal";
import { getUserWorkspaces, isUserSuspended } from "@/lib/workspaces";

import { OnboardingForm } from "./onboarding-form";

export const metadata: Metadata = { title: "Create your workspace · WorkPilot" };

// Users who already belong to a workspace (even a suspended one) skip
// onboarding; suspended accounts can't create workspaces.
async function OnboardingGate() {
  const user = await requireUser();
  const [suspended, memberships] = await Promise.all([
    isUserSuspended(user.id),
    getUserWorkspaces(user.id),
  ]);
  if (suspended) redirect("/suspended");
  if (memberships.length > 0) redirect("/dashboard");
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

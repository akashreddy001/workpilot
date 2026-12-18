import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { SignOutForm } from "@/app/(auth)/sign-out-form";
import { Brand } from "@/app/(auth)/ui";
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
      <div role="status" className="rounded-2xl bg-surface-2 p-4 text-sm text-muted">
        <p className="font-medium text-fg">You’re signed in, but not part of a workspace yet.</p>
        <p className="mt-1">{WORKSPACE_CREATION_CLOSED_MESSAGE}</p>
        <SignOutForm className="mt-3">
          Signed in with the wrong account?{" "}
          <button type="submit" className="font-medium text-accent underline">Sign out</button>
        </SignOutForm>
      </div>
    );
  }
  return <OnboardingForm />;
}

export default function OnboardingPage() {
  return (
    <main className="ui-solo">
      <Brand />
      <div className="ui-sheet">
        <h1>Create your workspace</h1>
        <p>A workspace holds your team’s projects and tasks. You’ll be its owner and can invite admins and employees later.</p>
        <p className="mt-2 text-sm text-muted">Joining an existing team instead? Open the invitation link you were sent.</p>
        <div className="mt-6">
          <Suspense fallback={<div className="h-52" />}>
            <OnboardingGate />
          </Suspense>
        </div>
      </div>
    </main>
  );
}

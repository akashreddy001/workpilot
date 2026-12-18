import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { SignOutForm } from "@/app/(auth)/sign-out-form";
import { Button } from "@/components/ui/button";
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
      <p className="mt-2 text-sm text-muted">{message}</p>
      <p className="mt-2 text-sm text-muted">
        {accountSuspended || workspaceSuspended
          ? "Contact WorkPilot support if you think this is a mistake."
          : "Contact your workspace owner or admin to restore access."}
      </p>
    </>
  );
}

export default function SuspendedPage() {
  return (
    <main className="ui-solo">
      <div className="ui-sheet text-center">
        <h1>Access suspended</h1>
        <Suspense fallback={<div className="h-16" />}>
          <SuspendedReason />
        </Suspense>
        <SignOutForm className="mt-6">
          <Button type="submit">Sign out</Button>
        </SignOutForm>
      </div>
    </main>
  );
}

import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { signOut } from "@/app/(auth)/actions";
import { db } from "@/db";
import { users } from "@/db/schema";
import { requireUser } from "@/lib/auth/dal";
import { getUserWorkspaces } from "@/lib/workspaces";

export const metadata: Metadata = { title: "Dashboard · WorkPilot" };

const ROLE_LABEL = { owner: "Owner", admin: "Admin", member: "Employee" } as const;

async function DashboardContent() {
  const sessionUser = await requireUser();
  const [profile, memberships] = await Promise.all([
    db.query.users.findFirst({ where: eq(users.id, sessionUser.id) }),
    getUserWorkspaces(sessionUser.id),
  ]);

  // Everyone needs a workspace before anything else works.
  if (memberships.length === 0) redirect("/onboarding");
  const workspace = memberships[0];

  const displayName = profile?.name ?? profile?.email ?? sessionUser.email;

  return (
    <>
      <p className="text-sm font-medium text-zinc-500 dark:text-zinc-400">
        {workspace.name}{" "}
        <span className="ml-1 rounded-full bg-zinc-200 px-2 py-0.5 text-xs text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
          {ROLE_LABEL[workspace.role]}
        </span>
      </p>
      <h1 className="mt-2 text-2xl font-semibold text-zinc-900 dark:text-zinc-50">
        Welcome, {displayName}
      </h1>
      <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
        You’re signed in as {sessionUser.email}.
      </p>
      {!profile && (
        <p className="mt-4 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
          Your WorkPilot profile hasn’t been created yet. Check that the
          auth-link migration has been applied.
        </p>
      )}
    </>
  );
}

export default function DashboardPage() {
  return (
    <div className="flex flex-1 flex-col bg-zinc-50 dark:bg-zinc-950">
      <header className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <span className="font-semibold text-zinc-900 dark:text-zinc-50">
            WorkPilot
          </span>
          <form action={signOut}>
            <button
              type="submit"
              className="rounded-md px-3 py-1.5 text-sm font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Sign out
            </button>
          </form>
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl px-4 py-10">
        <Suspense
          fallback={
            <div className="h-16 animate-pulse rounded-md bg-zinc-200 dark:bg-zinc-800" />
          }
        >
          <DashboardContent />
        </Suspense>
      </main>
    </div>
  );
}

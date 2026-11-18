import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { Suspense } from "react";

import { signOut } from "@/app/(auth)/actions";
import { db } from "@/db";
import { users } from "@/db/schema";
import {
  canCreateProject,
  canDeleteProject,
  canDeleteTask,
  canDeleteWorkspace,
  canInviteMembers,
  canUpdateTask,
  canUpdateWorkspace,
  type Actor,
} from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";

export const metadata: Metadata = { title: "Dashboard · WorkPilot" };

const ROLE_LABEL = {
  owner: "Owner",
  admin: "Admin",
  manager: "Manager",
  member: "Employee",
} as const;

function accessList(actor: Actor) {
  return [
    { label: "View projects, tasks and comments", allowed: true },
    { label: "Create tasks and comment", allowed: true },
    {
      label: canUpdateTask(actor, { assigneeId: null, reporterId: null })
        ? "Edit and assign any task"
        : "Edit tasks assigned to or reported by you",
      allowed: true,
    },
    { label: "Create and edit projects", allowed: canCreateProject(actor) },
    {
      label: "Delete projects and tasks",
      allowed: canDeleteProject(actor) && canDeleteTask(actor),
    },
    { label: "Invite and manage members", allowed: canInviteMembers(actor) },
    { label: "Edit workspace settings", allowed: canUpdateWorkspace(actor) },
    { label: "Delete the workspace", allowed: canDeleteWorkspace(actor) },
  ];
}

async function DashboardContent() {
  // Redirects to /onboarding when the user has no workspace yet.
  const { user: sessionUser, actor, workspace } = await requireActiveWorkspace();
  const profile = await db.query.users.findFirst({
    where: eq(users.id, sessionUser.id),
  });

  const displayName = profile?.name ?? profile?.email ?? sessionUser.email;

  return (
    <>
      <p className="text-sm font-medium text-zinc-500 dark:text-zinc-400">
        {workspace.name}{" "}
        <span className="ml-1 rounded-full bg-zinc-200 px-2 py-0.5 text-xs text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
          {ROLE_LABEL[actor.role]}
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
      <section
        aria-labelledby="access-heading"
        className="mt-8 max-w-md rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900"
      >
        <h2
          id="access-heading"
          className="text-sm font-semibold text-zinc-900 dark:text-zinc-50"
        >
          Your access as {ROLE_LABEL[actor.role].toLowerCase()}
        </h2>
        <ul className="mt-3 space-y-2 text-sm">
          {accessList(actor).map((item) => (
            <li key={item.label} className="flex items-start gap-2">
              <span
                aria-hidden
                className={
                  item.allowed
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-zinc-400 dark:text-zinc-600"
                }
              >
                {item.allowed ? "✓" : "—"}
              </span>
              <span
                className={
                  item.allowed
                    ? "text-zinc-800 dark:text-zinc-200"
                    : "text-zinc-400 line-through dark:text-zinc-600"
                }
              >
                <span className="sr-only">
                  {item.allowed ? "Allowed: " : "Not allowed: "}
                </span>
                {item.label}
              </span>
            </li>
          ))}
        </ul>
      </section>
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

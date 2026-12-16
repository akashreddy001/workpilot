import { eq } from "drizzle-orm";
import { Suspense, type ReactNode } from "react";

import { AppFrame } from "@/components/app/app-frame";
import { ROLE_LABEL, navFor, tabsFor } from "@/components/app/nav";
import { Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { users } from "@/db/schema";
import { isSuperAdmin } from "@/lib/auth/platform";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { canCreateAnyTask } from "@/lib/tasks/create-options";
import { countUnread, syncDueSoon } from "@/lib/notifications/queries";

import "./shell.css";
import "./panel.css";

// Loads who the user is and what they can see, then renders the app frame.
// Redirects to /login, /onboarding or /suspended when needed.
async function Frame({ children, panel }: { children: ReactNode; panel: ReactNode }) {
  const { user, actor, workspace } = await requireActiveWorkspace();
  // Due-soon reminders are created lazily, before counting unread.
  await syncDueSoon(user.id, workspace.id);
  const [{ profile, unread, canCreate }, superAdmin] = await Promise.all([
    // Runs as the user under RLS (users_select allows reading your own row).
    withRls(user, async (tx) => {
      const [[row], unread, canCreate] = await Promise.all([
        tx.select({ name: users.name }).from(users).where(eq(users.id, user.id)).limit(1),
        countUnread(tx, user.id, workspace.id),
        canCreateAnyTask(tx, actor, workspace.id),
      ]);
      return { profile: row, unread, canCreate };
    }),
    isSuperAdmin(user.id),
  ]);

  const tabs = tabsFor(actor.role);
  const nav = navFor(actor.role, superAdmin);
  return (
    <AppFrame
      workspace={{ name: workspace.name, roleLabel: ROLE_LABEL[actor.role] }}
      user={{
        id: user.id,
        name: profile?.name || user.email || "You",
        email: user.email ?? "",
      }}
      tabs={tabs}
      nav={{ ...nav, workspace: nav.workspace.filter((i) => !tabs.some((x) => x.href === i.href)) }}
      unread={unread}
      canCreate={canCreate}
      panel={panel}
    >
      {children}
    </AppFrame>
  );
}

function FrameSkeleton() {
  return (
    <div className="min-h-dvh bg-bg">
      <div className="h-[58px]" />
      <div>
        <div className="mx-auto max-w-6xl space-y-4 px-4 py-8 sm:px-6 lg:px-8">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-4 w-80" />
          <div className="grid gap-4 pt-4 sm:grid-cols-2 lg:grid-cols-4">
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
          </div>
        </div>
      </div>
    </div>
  );
}

export default function AppLayout({ children, panel }: { children: ReactNode; panel: ReactNode }) {
  return (
    <Suspense fallback={<FrameSkeleton />}>
      <Frame panel={panel}>{children}</Frame>
    </Suspense>
  );
}

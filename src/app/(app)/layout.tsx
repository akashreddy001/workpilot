import { eq } from "drizzle-orm";
import { Suspense, type ReactNode } from "react";

import { AppFrame } from "@/components/app/app-frame";
import { ROLE_LABEL, navFor } from "@/components/app/nav";
import { Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { users } from "@/db/schema";
import { isSuperAdmin } from "@/lib/auth/platform";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { countUnread, syncDueSoon } from "@/lib/notifications/queries";

// Loads who the user is and what they can see, then renders the app frame.
// Redirects to /login, /onboarding or /suspended when needed.
async function Frame({ children }: { children: ReactNode }) {
  const { user, actor, workspace } = await requireActiveWorkspace();
  // Due-soon reminders are created lazily, before counting unread.
  await syncDueSoon(user.id, workspace.id);
  const [{ profile, unread }, superAdmin] = await Promise.all([
    // Runs as the user under RLS (users_select allows reading your own row).
    withRls(user, async (tx) => {
      const [[row], unread] = await Promise.all([
        tx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, user.id)).limit(1),
        countUnread(tx, user.id, workspace.id),
      ]);
      return { profile: row, unread };
    }),
    isSuperAdmin(user.id),
  ]);

  return (
    <AppFrame
      workspace={{ name: workspace.name, roleLabel: ROLE_LABEL[actor.role] }}
      user={{
        id: user.id,
        name: profile?.name || profile?.email || user.email || "You",
        email: profile?.email ?? user.email ?? "",
      }}
      nav={navFor(actor.role, superAdmin)}
      unread={unread}
    >
      {children}
    </AppFrame>
  );
}

function FrameSkeleton() {
  return (
    <div className="min-h-dvh bg-bg">
      <div className="fixed inset-y-0 left-0 hidden w-64 border-r border-line bg-surface-2/60 p-4 lg:block">
        <Skeleton className="h-7 w-32" />
        <Skeleton className="mt-6 h-14 w-full" />
        <div className="mt-6 space-y-2">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      </div>
      <div className="h-14 border-b border-line bg-surface lg:hidden" />
      <div className="lg:pl-64">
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

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<FrameSkeleton />}>
      <Frame>{children}</Frame>
    </Suspense>
  );
}

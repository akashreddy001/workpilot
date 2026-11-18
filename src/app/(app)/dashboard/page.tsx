import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { Suspense } from "react";

import { ROLE_LABEL } from "@/components/app/nav";
import { withRls } from "@/db/rls";
import { users } from "@/db/schema";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { dashboardVariant, firstName, todayIso } from "@/lib/dashboard/logic";

import { AdminDashboard } from "./admin-dashboard";
import { EmployeeDashboard } from "./employee-dashboard";
import { ManagerDashboard } from "./manager-dashboard";
import { DashboardSkeleton } from "./sections";

export const metadata: Metadata = { title: "Dashboard · WorkPilot" };

async function Dashboard() {
  // Memoized per request (the app layout resolved it already).
  const { user, actor, workspace } = await requireActiveWorkspace();
  const profile = await withRls(user, async (tx) => {
    const [row] = await tx
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    return row;
  });

  const props = {
    user,
    workspace: { id: workspace.id, name: workspace.name },
    firstName: firstName(profile?.name, profile?.email ?? user.email),
    roleLabel: ROLE_LABEL[actor.role],
    // Due dates are calendar dates; "today" is the UTC date.
    today: todayIso(),
  };

  switch (dashboardVariant(actor.role)) {
    case "admin":
      return <AdminDashboard {...props} />;
    case "manager":
      return <ManagerDashboard {...props} />;
    default:
      return <EmployeeDashboard {...props} />;
  }
}

export default function DashboardPage() {
  return (
    <Suspense fallback={<DashboardSkeleton />}>
      <Dashboard />
    </Suspense>
  );
}

import { AlertTriangle, Building2, FolderKanban, ListChecks, ShieldAlert, Users } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";

import { Badge, Card, CardHeader, EmptyState, PageHeader, Skeleton, Stat } from "@/components/ui/display";
import { getPlatformStats, listAuditLog } from "@/lib/admin/queries";
import { AUDIT_ACTION_LABEL, auditQuerySchema } from "@/lib/admin/schemas";
import { requireSuperAdmin } from "@/lib/auth/platform";

import { fmtDateTime } from "./list-controls";

// No page title: a static <title> would reveal the console to non-admins
// (it is sent before the requireSuperAdmin check). The root title applies.

async function Overview() {
  await requireSuperAdmin();
  const [stats, recent] = await Promise.all([getPlatformStats(), listAuditLog(auditQuerySchema.parse({}))]);

  return (
    <div className="space-y-8">
      <PageHeader title="Platform overview" description="Every workspace and account on WorkPilot." />
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Stat label="Workspaces" value={stats.workspaces} icon={Building2} tone="accent" hint={`${stats.suspendedWorkspaces} suspended`} />
        <Stat label="Users" value={stats.users} icon={Users} tone="info" hint={`${stats.suspendedUsers} suspended`} />
        <Stat label="Projects" value={stats.projects} icon={FolderKanban} tone="neutral" />
        <Stat label="Tasks" value={stats.tasks} icon={ListChecks} tone="neutral" />
      </div>

      {stats.ownerlessWorkspaces > 0 && (
        <Card className="flex items-start gap-3 border-warning/40 bg-warning-soft p-4 text-sm text-warning">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>
            {stats.ownerlessWorkspaces} {stats.ownerlessWorkspaces === 1 ? "workspace has" : "workspaces have"} no active owner.
            Open it under <Link href="/admin/workspaces" className="font-medium underline">Workspaces</Link> and use ownership recovery.
          </p>
        </Card>
      )}

      <Card>
        <CardHeader title="Recent admin activity" description="Latest entries in the audit log." action={<Link href="/admin/audit" className="text-sm font-medium text-accent hover:underline">View all</Link>} />
        {recent.rows.length === 0 ? (
          <EmptyState icon={ShieldAlert} title="No admin activity yet" description="Every Super Admin action will be recorded here." className="py-10" />
        ) : (
          <ul className="divide-y divide-line">
            {recent.rows.slice(0, 8).map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 text-sm">
                <Badge tone={e.action.endsWith("suspend") && !e.action.endsWith("unsuspend") ? "danger" : e.action === "workspace.view" ? "neutral" : "accent"}>
                  {AUDIT_ACTION_LABEL[e.action as keyof typeof AUDIT_ACTION_LABEL] ?? e.action}
                </Badge>
                <span className="text-fg">{e.workspaceName ?? e.targetEmail ?? "—"}</span>
                <span className="ml-auto text-xs text-muted">{e.actorEmail} · {fmtDateTime(e.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

export default function AdminOverviewPage() {
  return (
    <Suspense fallback={<div className="space-y-6"><Skeleton className="h-8 w-56" /><Skeleton className="h-28 rounded-xl" /><Skeleton className="h-64 rounded-xl" /></div>}>
      <Overview />
    </Suspense>
  );
}

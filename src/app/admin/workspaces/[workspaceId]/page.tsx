import { ArrowLeft, Ban, Crown, Eye, RotateCcw } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { ROLE_LABEL } from "@/components/app/nav";
import { Badge, Card, CardHeader, Skeleton } from "@/components/ui/display";
import { recordWorkspaceView } from "@/lib/admin/mutations";
import { getWorkspaceForAdmin } from "@/lib/admin/queries";
import { requireSuperAdmin } from "@/lib/auth/platform";
import { uuid } from "@/lib/people/schemas";

import { recoverOwnershipAction, workspaceSuspensionAction } from "../../actions";
import { fmtDate, fmtDateTime } from "../../list-controls";
import { ReasonDialog } from "../../reason-dialog";

// No page title: a static <title> would reveal the console to non-admins
// (it is sent before the requireSuperAdmin check). The root title applies.

async function WorkspaceDetail({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  if (!uuid.safeParse(workspaceId).success) notFound();
  const admin = await requireSuperAdmin();
  const data = await getWorkspaceForAdmin(workspaceId);
  if (!data) notFound();
  // Support access to a customer's workspace is always on the record.
  await recordWorkspaceView(admin, workspaceId);
  const { workspace: ws, members, counts } = data;
  const activeOwners = members.filter((m) => m.role === "owner" && m.status === "active").length;

  return (
    <div className="space-y-6">
      <Link href="/admin/workspaces" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" aria-hidden /> Workspaces
      </Link>

      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight text-fg">{ws.name}</h1>
            {ws.suspendedAt ? <Badge tone="danger">Suspended</Badge> : <Badge tone="success">Active</Badge>}
          </div>
          <p className="mt-1 text-sm text-muted">
            workpilot/{ws.slug} · created {fmtDate(ws.createdAt)} · {counts.projects} projects · {counts.tasks} tasks ({counts.openTasks} open)
          </p>
          <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-subtle">
            <Eye className="size-3.5" aria-hidden /> This visit was recorded in the audit log. You have read-only access to its contents.
          </p>
        </div>
        {ws.suspendedAt ? (
          <ReasonDialog
            action={workspaceSuspensionAction}
            hidden={{ workspaceId: ws.id, suspend: "0" }}
            triggerLabel="Reactivate workspace"
            triggerVariant="primary"
            icon={<RotateCcw aria-hidden />}
            title={`Reactivate ${ws.name}?`}
            description="Members regain access immediately."
            confirmLabel="Reactivate"
          />
        ) : (
          <ReasonDialog
            action={workspaceSuspensionAction}
            hidden={{ workspaceId: ws.id, suspend: "1" }}
            triggerLabel="Suspend workspace"
            triggerVariant="danger"
            icon={<Ban aria-hidden />}
            title={`Suspend ${ws.name}?`}
            description="Every member immediately loses access. Data is kept and you can reactivate it later."
            confirmLabel="Suspend workspace"
            danger
          />
        )}
      </div>

      {ws.suspendedAt && (
        <Card className="border-danger/30 bg-danger-soft p-4 text-sm text-danger">
          Suspended {fmtDateTime(ws.suspendedAt)}{ws.suspendedReason ? `: ${ws.suspendedReason}` : ""}
        </Card>
      )}
      {activeOwners === 0 && (
        <Card className="border-warning/40 bg-warning-soft p-4 text-sm text-warning">
          This workspace has no active owner. Use &ldquo;Make owner&rdquo; on a member below to recover ownership.
        </Card>
      )}

      <Card className="overflow-hidden">
        <CardHeader title="Members" description={`${members.length} in total, ${activeOwners} active ${activeOwners === 1 ? "owner" : "owners"}.`} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <caption className="sr-only">Members</caption>
            <thead className="border-b border-line bg-surface-2/60 text-xs text-muted">
              <tr>
                <th scope="col" className="px-5 py-3 font-medium">Person</th>
                <th scope="col" className="px-5 py-3 font-medium">Role</th>
                <th scope="col" className="px-5 py-3 font-medium">Status</th>
                <th scope="col" className="px-5 py-3 font-medium">Joined</th>
                <th scope="col" className="px-5 py-3 font-medium"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {members.map((m) => {
                const isActiveOwner = m.role === "owner" && m.status === "active";
                return (
                  <tr key={m.userId}>
                    <td className="px-5 py-3">
                      <p className="font-medium wrap-anywhere text-fg">{m.name}</p>
                      <p className="text-xs wrap-anywhere text-muted">{m.email}</p>
                    </td>
                    <td className="px-5 py-3">{ROLE_LABEL[m.role]}</td>
                    <td className="px-5 py-3">
                      {m.status === "suspended" ? <Badge tone="danger">Suspended here</Badge> : <Badge tone="success">Active</Badge>}
                      {m.userSuspendedAt && <Badge tone="danger" className="ml-1">Account suspended</Badge>}
                    </td>
                    <td className="px-5 py-3 text-muted">{fmtDate(m.joinedAt)}</td>
                    <td className="px-5 py-3 text-right">
                      {!isActiveOwner && (
                        <ReasonDialog
                          action={recoverOwnershipAction}
                          hidden={{ workspaceId: ws.id, userId: m.userId }}
                          triggerLabel="Make owner"
                          triggerVariant="ghost"
                          icon={<Crown aria-hidden />}
                          title={`Make ${m.name} an owner?`}
                          description="Ownership recovery: they become an active owner of this workspace (reactivating their membership if needed). Use only when the workspace has lost its owner or the owner is locked out."
                          confirmLabel="Make owner"
                        />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

export default function AdminWorkspacePage(props: PageProps<"/admin/workspaces/[workspaceId]">) {
  return (
    <Suspense fallback={<div className="space-y-6"><Skeleton className="h-4 w-24" /><Skeleton className="h-10 w-72" /><Skeleton className="h-80 rounded-xl" /></div>}>
      <WorkspaceDetail params={props.params} />
    </Suspense>
  );
}

import { Ban, RotateCcw, Users } from "lucide-react";
import { Suspense } from "react";

import { Avatar, Badge, Card, EmptyState, PageHeader, Skeleton } from "@/components/ui/display";
import { ADMIN_PAGE_SIZE, listUsersForAdmin } from "@/lib/admin/queries";
import { adminListQuerySchema } from "@/lib/admin/schemas";
import { requireSuperAdmin } from "@/lib/auth/platform";

import { userSuspensionAction } from "../actions";
import { AdminSearch, Pager, fmtDate } from "../list-controls";
import { ReasonDialog } from "../reason-dialog";

// No page title: a static <title> would reveal the console to non-admins
// (it is sent before the requireSuperAdmin check). The root title applies.

async function UsersList({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const admin = await requireSuperAdmin();
  const raw = Object.fromEntries(Object.entries(await searchParams).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const query = adminListQuerySchema.parse(raw);
  const { rows, total } = await listUsersForAdmin(query);

  return (
    <div className="space-y-6">
      <PageHeader title="Users" description="Suspending an account blocks it from every workspace. Each change needs a reason and is audited." />
      <AdminSearch q={query.q} status={query.status} placeholder="Search by name or email" />
      <Card className="overflow-hidden">
        {rows.length === 0 ? (
          <EmptyState icon={Users} title="No users match" />
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((u) => {
              const name = u.name || u.email;
              const self = u.id === admin.id;
              return (
                <li key={u.id} className="flex flex-col gap-3 px-5 py-3 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <Avatar name={name} seed={u.id} />
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
                        <span className="min-w-0 truncate" title={name}>{name}</span>
                        {u.isPlatformAdmin && <Badge tone="accent">Super Admin</Badge>}
                        {self && <Badge>You</Badge>}
                        {u.suspendedAt && <Badge tone="danger">Suspended</Badge>}
                      </p>
                      <p className="text-xs wrap-anywhere text-muted">
                        {u.email} · {u.workspaces} {u.workspaces === 1 ? "workspace" : "workspaces"} · joined {fmtDate(u.createdAt)}
                      </p>
                      {u.suspendedAt && u.suspendedReason && <p className="mt-0.5 text-xs text-danger">Reason: {u.suspendedReason}</p>}
                    </div>
                  </div>
                  <div className="shrink-0">
                    {u.suspendedAt ? (
                      <ReasonDialog
                        action={userSuspensionAction}
                        hidden={{ userId: u.id, suspend: "0" }}
                        triggerLabel="Reactivate"
                        icon={<RotateCcw aria-hidden />}
                        title={`Reactivate ${name}?`}
                        description="They regain access to their workspaces (where their membership is active)."
                        confirmLabel="Reactivate"
                      />
                    ) : !self && !u.isPlatformAdmin ? (
                      <ReasonDialog
                        action={userSuspensionAction}
                        hidden={{ userId: u.id, suspend: "1" }}
                        triggerLabel="Suspend"
                        triggerVariant="ghost"
                        icon={<Ban aria-hidden />}
                        title={`Suspend ${name}?`}
                        description="They immediately lose access to every workspace. Their data is kept. They can still sign in but will only see a suspension notice."
                        confirmLabel="Suspend account"
                        danger
                      />
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      <Pager base="/admin/users" params={{ q: query.q, status: query.status === "all" ? undefined : query.status }} page={query.page} total={total} pageSize={ADMIN_PAGE_SIZE} />
    </div>
  );
}

export default function AdminUsersPage(props: PageProps<"/admin/users">) {
  return (
    <Suspense fallback={<div className="space-y-6"><Skeleton className="h-8 w-40" /><Skeleton className="h-10" /><Skeleton className="h-80 rounded-xl" /></div>}>
      <UsersList searchParams={props.searchParams} />
    </Suspense>
  );
}

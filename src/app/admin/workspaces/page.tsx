import { Building2 } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";

import { Badge, Card, EmptyState, PageHeader, Skeleton } from "@/components/ui/display";
import { ADMIN_PAGE_SIZE, listWorkspacesForAdmin } from "@/lib/admin/queries";
import { adminListQuerySchema } from "@/lib/admin/schemas";
import { requireSuperAdmin } from "@/lib/auth/platform";

import { AdminSearch, Pager, fmtDate } from "../list-controls";

// No page title: a static <title> would reveal the console to non-admins
// (it is sent before the requireSuperAdmin check). The root title applies.

async function Workspaces({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSuperAdmin();
  const raw = Object.fromEntries(Object.entries(await searchParams).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const query = adminListQuerySchema.parse(raw);
  const { rows, total } = await listWorkspacesForAdmin(query);

  return (
    <div className="space-y-6">
      <PageHeader title="Workspaces" description="Opening a workspace is recorded in the audit log." />
      <AdminSearch q={query.q} status={query.status} placeholder="Search by name or URL" />
      <Card className="overflow-hidden">
        {rows.length === 0 ? (
          <EmptyState icon={Building2} title="No workspaces match" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <caption className="sr-only">Workspaces</caption>
              <thead className="border-b border-line bg-surface-2/60 text-xs text-muted">
                <tr>
                  <th scope="col" className="px-5 py-3 font-medium">Workspace</th>
                  <th scope="col" className="px-5 py-3 font-medium">Owners</th>
                  <th scope="col" className="px-5 py-3 font-medium">Members</th>
                  <th scope="col" className="px-5 py-3 font-medium">Projects</th>
                  <th scope="col" className="px-5 py-3 font-medium">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((w) => (
                  <tr key={w.id} className="relative hover:bg-surface-hover/60">
                    <td className="px-5 py-3">
                      {/* prefetch off: opening a workspace writes an audit entry. */}
                      <Link href={`/admin/workspaces/${w.id}`} prefetch={false} className="font-medium text-fg after:absolute after:inset-0 hover:underline">
                        {w.name}
                      </Link>
                      <p className="text-xs text-muted">workpilot/{w.slug}</p>
                    </td>
                    <td className="px-5 py-3">
                      {w.owners ?? <Badge tone="warning">No active owner</Badge>}
                    </td>
                    <td className="px-5 py-3 tabular-nums">{w.members}</td>
                    <td className="px-5 py-3 tabular-nums">{w.projects}</td>
                    <td className="px-5 py-3 text-muted">
                      {fmtDate(w.createdAt)}
                      {w.suspendedAt && <Badge tone="danger" className="ml-2">Suspended</Badge>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Pager base="/admin/workspaces" params={{ q: query.q, status: query.status === "all" ? undefined : query.status }} page={query.page} total={total} pageSize={ADMIN_PAGE_SIZE} />
    </div>
  );
}

export default function AdminWorkspacesPage(props: PageProps<"/admin/workspaces">) {
  return (
    <Suspense fallback={<div className="space-y-6"><Skeleton className="h-8 w-48" /><Skeleton className="h-10" /><Skeleton className="h-80 rounded-xl" /></div>}>
      <Workspaces searchParams={props.searchParams} />
    </Suspense>
  );
}

import { ShieldAlert } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";

import { Badge, Card, EmptyState, PageHeader, Skeleton } from "@/components/ui/display";
import { ADMIN_PAGE_SIZE, listAuditLog } from "@/lib/admin/queries";
import { AUDIT_ACTIONS, AUDIT_ACTION_LABEL, auditQuerySchema } from "@/lib/admin/schemas";
import { requireSuperAdmin } from "@/lib/auth/platform";
import { cn } from "@/lib/cn";

import { Pager, fmtDateTime } from "../list-controls";

// No page title: a static <title> would reveal the console to non-admins
// (it is sent before the requireSuperAdmin check). The root title applies.

async function Audit({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSuperAdmin();
  const raw = Object.fromEntries(Object.entries(await searchParams).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const query = auditQuerySchema.parse(raw);
  const { rows, total } = await listAuditLog(query);

  return (
    <div className="space-y-6">
      <PageHeader title="Audit log" description="Every Super Admin action, newest first. Entries can't be edited or deleted." />
      <nav aria-label="Filter by action" className="flex flex-wrap gap-2">
        {[undefined, ...AUDIT_ACTIONS].map((a) => {
          const active = query.action === a;
          return (
            <Link
              key={a ?? "all"}
              href={a ? `/admin/audit?action=${a}` : "/admin/audit"}
              aria-current={active ? "page" : undefined}
              className={cn(
                "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                active ? "border-accent bg-accent-soft text-accent-soft-fg" : "border-line text-muted hover:border-line-strong hover:text-fg",
              )}
            >
              {a ? AUDIT_ACTION_LABEL[a] : "All actions"}
            </Link>
          );
        })}
      </nav>
      <Card className="overflow-hidden">
        {rows.length === 0 ? (
          <EmptyState icon={ShieldAlert} title="No entries" description="Super Admin actions will be recorded here." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <caption className="sr-only">Audit log</caption>
              <thead className="border-b border-line bg-surface-2/60 text-xs text-muted">
                <tr>
                  <th scope="col" className="px-5 py-3 font-medium">When (UTC)</th>
                  <th scope="col" className="px-5 py-3 font-medium">Admin</th>
                  <th scope="col" className="px-5 py-3 font-medium">Action</th>
                  <th scope="col" className="px-5 py-3 font-medium">Target</th>
                  <th scope="col" className="px-5 py-3 font-medium">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((e) => (
                  <tr key={e.id} className="align-top">
                    <td className="whitespace-nowrap px-5 py-3 text-muted">{fmtDateTime(e.createdAt)}</td>
                    <td className="px-5 py-3">{e.actorEmail}</td>
                    <td className="px-5 py-3">
                      <Badge tone={e.action.endsWith(".suspend") ? "danger" : e.action === "workspace.view" ? "neutral" : "accent"}>
                        {AUDIT_ACTION_LABEL[e.action as keyof typeof AUDIT_ACTION_LABEL] ?? e.action}
                      </Badge>
                    </td>
                    <td className="px-5 py-3">
                      {e.workspaceId && (
                        <p>
                          {e.workspaceName ? (
                            <Link href={`/admin/workspaces/${e.workspaceId}`} prefetch={false} className="hover:underline">{e.workspaceName}</Link>
                          ) : (
                            <span className="text-subtle">Deleted workspace</span>
                          )}
                        </p>
                      )}
                      {e.targetUserId && <p className="text-xs text-muted">{e.targetEmail ?? "Deleted user"}</p>}
                    </td>
                    <td className="max-w-xs px-5 py-3 text-muted">{e.reason ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Pager base="/admin/audit" params={{ action: query.action }} page={query.page} total={total} pageSize={ADMIN_PAGE_SIZE} />
    </div>
  );
}

export default function AdminAuditPage(props: PageProps<"/admin/audit">) {
  return (
    <Suspense fallback={<div className="space-y-6"><Skeleton className="h-8 w-40" /><Skeleton className="h-80 rounded-xl" /></div>}>
      <Audit searchParams={props.searchParams} />
    </Suspense>
  );
}

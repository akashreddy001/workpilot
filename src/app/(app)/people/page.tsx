import { Building2, ChevronLeft, ChevronRight, Download, MailPlus, SearchX, Users } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { ROLE_LABEL } from "@/components/app/nav";
import { ButtonLink, buttonClass } from "@/components/ui/button";
import { Avatar, Badge, Card, EmptyState, PageHeader, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { canInviteMembers, canManageDepartments, canViewMembers, isAdmin } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { cn } from "@/lib/cn";
import { PAGE_SIZE, listDepartments, listMembers, type MemberRow } from "@/lib/people/queries";
import { directoryQuerySchema } from "@/lib/people/schemas";

import { DirectoryFilters } from "./directory-filters";

export const metadata: Metadata = { title: "People · WorkPilot" };

function pageHref(params: Record<string, string | undefined>, page: number) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v && k !== "page") qs.set(k, v);
  if (page > 1) qs.set("page", String(page));
  const s = qs.toString();
  return s ? `/people?${s}` : "/people";
}

function RoleBadge({ role }: { role: MemberRow["role"] }) {
  return <Badge tone={role === "owner" || role === "admin" ? "accent" : "neutral"}>{ROLE_LABEL[role]}</Badge>;
}

async function Directory({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const flat = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const query = directoryQuerySchema.parse(flat);
  const { user, actor, workspace } = await requireActiveWorkspace();
  // Employees have no directory (phase 3); the database would return only their own row.
  if (!canViewMembers(actor)) notFound();
  const admin = isAdmin(actor);

  const { result, depts } = await withRls(user, async (tx) => {
    const [result, depts] = await Promise.all([
      listMembers(tx, workspace.id, query, { includeSuspended: admin }),
      listDepartments(tx, workspace.id),
    ]);
    return { result, depts };
  });

  const pages = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
  const filtered = Boolean(query.q || query.department || query.role || (admin && query.status !== "active"));
  const from = result.total === 0 ? 0 : (query.page - 1) * PAGE_SIZE + 1;
  const to = Math.min(query.page * PAGE_SIZE, result.total);

  return (
    <div className="space-y-6">
      <PageHeader
        title="People"
        description={admin ? `Everyone in ${workspace.name}.` : "Your department, and the workspace's owners and admins."}
        actions={
          <>
            {isAdmin(actor) && (
              // A plain <a download>: the route checks the role again and returns a file.
              <a href="/people/export" download className={buttonClass("secondary")}>
                <Download aria-hidden /> Export CSV
              </a>
            )}
            <ButtonLink href="/people/departments" variant="secondary">
              <Building2 aria-hidden />
              {canManageDepartments(actor) ? "Manage departments" : "Departments"}
            </ButtonLink>
            {canInviteMembers(actor) && (
              <ButtonLink href="/people/invites">
                <MailPlus aria-hidden />
                Invite people
              </ButtonLink>
            )}
          </>
        }
      />

      <DirectoryFilters
        departments={depts.map((d) => ({ value: d.id, label: d.name }))}
        showStatus={admin}
      />

      <Card className="overflow-hidden">
        {result.rows.length === 0 ? (
          filtered ? (
            <EmptyState icon={SearchX} title="No one matches" description="Try a different search or clear the filters." />
          ) : (
            <EmptyState icon={Users} title="No members yet" />
          )
        ) : (
          <>
            {/* Table from md up */}
            <table className="hidden w-full text-left text-sm md:table">
              <caption className="sr-only">Workspace members</caption>
              <thead className="border-b border-line bg-surface-2/60 text-xs font-medium text-muted">
                <tr>
                  <th scope="col" className="px-5 py-3 font-medium">Name</th>
                  <th scope="col" className="px-5 py-3 font-medium">Department</th>
                  <th scope="col" className="px-5 py-3 font-medium">Role</th>
                  <th scope="col" className="px-5 py-3 font-medium">Joined</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {result.rows.map((m) => (
                  <tr key={m.userId} className="group relative transition-colors hover:bg-surface-hover/60">
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-3">
                        <Avatar name={m.name} seed={m.userId} />
                        <div className="min-w-0">
                          <Link
                            href={`/people/${m.userId}`}
                            className="font-medium text-fg after:absolute after:inset-0 focus-visible:outline-none group-focus-within:underline"
                          >
                            {m.name}
                          </Link>
                          <p className="truncate text-xs text-muted">{m.jobTitle ?? m.email ?? m.departmentName ?? ""}</p>
                        </div>
                        {m.status === "suspended" && <Badge tone="danger">Suspended</Badge>}
                      </div>
                    </td>
                    <td className={cn("px-5 py-3", m.departmentName ? "text-fg" : "text-subtle")}>
                      {m.departmentName ?? "—"}
                    </td>
                    <td className="px-5 py-3"><RoleBadge role={m.role} /></td>
                    <td className="px-5 py-3 text-muted tabular-nums">
                      {m.joinedAt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* Cards below md */}
            <ul className="divide-y divide-line md:hidden">
              {result.rows.map((m) => (
                <li key={m.userId}>
                  <Link href={`/people/${m.userId}`} className="flex items-center gap-3 px-4 py-3 hover:bg-surface-hover/60">
                    <Avatar name={m.name} seed={m.userId} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-fg">{m.name}</p>
                      <p className="truncate text-xs text-muted">
                        {[m.jobTitle, m.departmentName].filter(Boolean).join(" · ") || m.email || ""}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <RoleBadge role={m.role} />
                      {m.status === "suspended" && <Badge tone="danger">Suspended</Badge>}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>

      {result.total > 0 && (
        <nav aria-label="Pagination" className="flex items-center justify-between text-sm text-muted">
          <p>
            Showing <span className="font-medium text-fg">{from}–{to}</span> of{" "}
            <span className="font-medium text-fg">{result.total}</span>
          </p>
          {pages > 1 && (
            <div className="flex gap-2">
              {query.page > 1 ? (
                <ButtonLink href={pageHref(flat, query.page - 1)} variant="secondary" size="sm">
                  <ChevronLeft aria-hidden /> Previous
                </ButtonLink>
              ) : null}
              {query.page < pages ? (
                <ButtonLink href={pageHref(flat, query.page + 1)} variant="secondary" size="sm">
                  Next <ChevronRight aria-hidden />
                </ButtonLink>
              ) : null}
            </div>
          )}
        </nav>
      )}
    </div>
  );
}

function DirectorySkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-8 w-40" />
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-96 w-full rounded-xl" />
    </div>
  );
}

export default function PeoplePage(props: PageProps<"/people">) {
  return (
    <Suspense fallback={<DirectorySkeleton />}>
      <Directory searchParams={props.searchParams} />
    </Suspense>
  );
}

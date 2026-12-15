import { MoreHorizontal } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { ROLE_LABEL } from "@/components/app/nav";
import { Avatar, Skeleton } from "@/components/ui/display";
import { Menu, menuItemClass } from "@/components/ui/menu";
import { withRls } from "@/db/rls";
import { canInviteMembers, canManageDepartments, canViewMembers, isAdmin } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { todayIso } from "@/lib/dashboard/logic";
import { getProfile } from "@/lib/dashboard/today-queries";
import { PAGE_SIZE, listDepartments, listMembers } from "@/lib/people/queries";
import { directoryQuerySchema } from "@/lib/people/schemas";
import { listWorkload } from "@/lib/projects/board";

import { DirectoryFilters } from "./directory-filters";
import "../dashboard/today.css";
import "../projects/projects.css";

export const metadata: Metadata = { title: "Team · WorkPilot" };

function pageHref(params: Record<string, string | undefined>, page: number) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v && k !== "page") qs.set(k, v);
  if (page > 1) qs.set("page", String(page));
  const s = qs.toString();
  return s ? `/people?${s}` : "/people";
}

async function Directory({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const flat = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const query = directoryQuerySchema.parse(flat);
  const { user, actor, workspace } = await requireActiveWorkspace();
  // Employees have no directory (phase 3); the database would return only their own row.
  if (!canViewMembers(actor)) notFound();
  const admin = isAdmin(actor);

  const { result, depts, work, department } = await withRls(user, async (tx) => {
    const [result, depts, work, profile] = await Promise.all([
      listMembers(tx, workspace.id, query, { includeSuspended: admin }),
      listDepartments(tx, workspace.id),
      listWorkload(tx, workspace.id, todayIso()),
      getProfile(tx, workspace.id, user.id),
    ]);
    return { result, depts, work, department: profile.department };
  });

  const pages = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
  const filters = [query.q, query.department, query.role, admin && query.status !== "active"].filter(Boolean).length;
  const from = result.total === 0 ? 0 : (query.page - 1) * PAGE_SIZE + 1;
  const to = Math.min(query.page * PAGE_SIZE, result.total);

  return (
    <>
      <div className="td-head">
        <div>
          <h1>Team</h1>
          {/* Managers also see the owners and admins, so they know who to turn to. */}
          <p className="td-lead">{admin ? workspace.name : `${department ?? "No department"}, with the workspace’s owners and admins`}</p>
        </div>
        <div className="pj-acts">
          <DirectoryFilters departments={depts.map((d) => ({ value: d.id, label: d.name }))} showStatus={admin} active={filters} />
          {canInviteMembers(actor) && <Link href="/people/invites" className="td-btn sec">Invite<span className="sr-only"> people</span></Link>}
          <Menu label="More" trigger={<span className="wp-more"><MoreHorizontal aria-hidden /></span>}>
            <Link href="/people/departments" role="menuitem" className={menuItemClass}>{canManageDepartments(actor) ? "Manage departments" : "Departments"}</Link>
            {/* A plain <a download>: the route checks the role again and returns a file. */}
            {admin && <a href="/people/export" download role="menuitem" className={menuItemClass}>Export CSV</a>}
          </Menu>
        </div>
      </div>

      {result.rows.length === 0 ? (
        <div className="pj-empty">
          {filters > 0 ? <><b>No one matches</b>Try a different search or clear the filters.</> : <b>No members yet</b>}
        </div>
      ) : (
        <ul className="td-list" aria-label="Team members">
          {result.rows.map((m) => {
            const { open, late } = work.byUser[m.userId] ?? { open: 0, late: 0 };
            return (
              <li key={m.userId} className="td-row tm-row">
                <Avatar name={m.name} seed={m.userId} className="size-9!" />
                <div className="td-main">
                  <Link href={`/people/${m.userId}`} className="td-t">{m.name}</Link>
                  <p className="td-m">
                    <span>
                      {[ROLE_LABEL[m.role], m.status === "suspended" && "Suspended", `${open} open`].filter(Boolean).join(" · ")}
                      {late > 0 && <span className="tm-late">· {late} past due</span>}
                    </span>
                  </p>
                </div>
                <div className="td-r"><span className="td-bar" aria-hidden><i style={{ width: `${(open / work.busiest) * 100}%` }} /></span></div>
              </li>
            );
          })}
        </ul>
      )}

      {pages > 1 && (
        <nav aria-label="Pagination" className="tm-pages">
          <p>{from}–{to} of {result.total}</p>
          <div className="pj-acts">
            {query.page > 1 && <Link href={pageHref(flat, query.page - 1)} className="td-btn sec sm">Previous</Link>}
            {query.page < pages && <Link href={pageHref(flat, query.page + 1)} className="td-btn sec sm">Next</Link>}
          </div>
        </nav>
      )}
    </>
  );
}

function DirectorySkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading the team">
      <div className="space-y-2.5 pb-6 pt-2"><Skeleton className="h-9 w-32" /><Skeleton className="h-5 w-48" /></div>
      <Skeleton className="h-96 w-full rounded-2xl" />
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

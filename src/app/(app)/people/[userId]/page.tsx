import { ArrowLeft, Briefcase, Building2, CalendarDays, CircleCheck, FolderKanban, Mail } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { ROLE_LABEL } from "@/components/app/nav";
import { ItemList, ProjectRow, TaskRow } from "@/components/app/work-items";
import { Avatar, Badge, Card, CardHeader, EmptyState, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import {
  assignableRoles,
  canChangeMemberRole,
  canEditMemberProfile,
  canRemoveMember,
  canSetMemberStatus,
} from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { todayIso } from "@/lib/dashboard/logic";
import { getProjectHealth, listOpenTasks } from "@/lib/dashboard/queries";
import { getMember, listDepartments } from "@/lib/people/queries";
import { uuid } from "@/lib/people/schemas";

import { MemberAdmin } from "./member-admin";

export const metadata: Metadata = { title: "Profile · WorkPilot" };

async function Profile({ params }: { params: Promise<{ userId: string }> }) {
  const { userId } = await params;
  if (!uuid.safeParse(userId).success) notFound();

  const { user, actor, workspace } = await requireActiveWorkspace();
  const today = todayIso();
  const data = await withRls(user, async (tx) => {
    const member = await getMember(tx, workspace.id, userId);
    if (!member) return null;
    const [tasks, projects, departments] = await Promise.all([
      listOpenTasks(tx, workspace.id, today, { kind: "assignedTo", userId }, 8),
      getProjectHealth(tx, workspace.id, today, { ownerId: userId, limit: 6 }),
      listDepartments(tx, workspace.id),
    ]);
    return { member, tasks, projects, departments };
  });
  // Not a member of this workspace (or hidden by RLS): don't reveal anything.
  if (!data) notFound();
  const { member, tasks, projects, departments } = data;

  const target = { userId: member.userId, role: member.role };
  const isSelf = member.userId === user.id;
  // Roles this actor may set for this person (already permission-checked).
  const roles = assignableRoles(actor).filter((r) => r !== member.role && canChangeMemberRole(actor, target, r));
  const can = {
    editProfile: canEditMemberProfile(actor, target),
    changeRole: roles.length > 0,
    setStatus: canSetMemberStatus(actor, target),
    remove: !isSelf && canRemoveMember(actor, target),
  };
  const showAdmin = can.editProfile || can.changeRole || can.setStatus || can.remove;
  const roleHint = isSelf
    ? "You can't change your own role. Another admin or owner can."
    : member.role === "owner"
      ? "Only an owner can change or remove another owner."
      : member.role === "admin" && actor.role !== "owner"
        ? "Only the owner can change, suspend or remove an admin."
        : undefined;

  const joined = member.joinedAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

  return (
    <div className="space-y-6">
      <Link href="/people" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" aria-hidden /> People
      </Link>

      <Card className="overflow-hidden">
        <div className="h-20 bg-gradient-to-r from-accent/15 via-accent/5 to-transparent" aria-hidden />
        <div className="-mt-10 px-5 pb-5 sm:px-6">
          <Avatar name={member.name} seed={member.userId} size="lg" className="size-20 text-2xl ring-4 ring-surface" />
          <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0">
              <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold tracking-tight text-fg">
                <span className="min-w-0 wrap-anywhere">{member.name}</span>
                {isSelf && <Badge>You</Badge>}
              </h1>
              <p className="mt-1 text-sm text-muted">{member.jobTitle ?? "No job title"}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Badge tone={member.role === "owner" || member.role === "admin" ? "accent" : "neutral"}>
                {ROLE_LABEL[member.role]}
              </Badge>
              {member.status === "suspended" ? <Badge tone="danger">Suspended</Badge> : <Badge tone="success">Active</Badge>}
            </div>
          </div>
          <dl className="mt-5 grid gap-3 border-t border-line pt-5 text-sm sm:grid-cols-3">
            {/* min-w-0 lets the grid cell shrink, so a long address is cut with "…" instead of overflowing. */}
            {/* Emails only for owners/admins and on your own profile (private.visible_email). */}
            {member.email && (
              <div className="flex min-w-0 items-center gap-2 text-muted">
                <Mail className="size-4 shrink-0" aria-hidden />
                <dt className="sr-only">Email</dt>
                <dd className="min-w-0 truncate">
                  <a href={`mailto:${member.email}`} title={member.email} className="text-fg hover:underline">{member.email}</a>
                </dd>
              </div>
            )}
            <div className="flex min-w-0 items-center gap-2 text-muted">
              <Building2 className="size-4 shrink-0" aria-hidden />
              <dt className="sr-only">Department</dt>
              <dd className={member.departmentName ? "min-w-0 wrap-anywhere text-fg" : ""}>{member.departmentName ?? "No department"}</dd>
            </div>
            <div className="flex items-center gap-2 text-muted">
              <CalendarDays className="size-4 shrink-0" aria-hidden />
              <dt className="sr-only">Joined</dt>
              <dd>Joined {joined}</dd>
            </div>
          </dl>
        </div>
      </Card>

      <div className="grid gap-6 xl:grid-cols-3">
        <div className={showAdmin ? "space-y-6 xl:col-span-2" : "space-y-6 xl:col-span-3"}>
          <Card>
            <CardHeader title="Open tasks" description={`Assigned to ${isSelf ? "you" : member.name}.`} />
            {tasks.length === 0 ? (
              <EmptyState icon={CircleCheck} title="No open tasks" className="py-10" />
            ) : (
              <ItemList>
                {tasks.map((t) => (
                  <TaskRow key={t.id} task={t} today={today} showAssignee={false} />
                ))}
              </ItemList>
            )}
          </Card>
          <Card>
            <CardHeader title="Projects owned" description="Active and on-hold projects." />
            {projects.length === 0 ? (
              <EmptyState icon={FolderKanban} title="Not the owner of any projects" className="py-10" />
            ) : (
              <ItemList>
                {projects.map((p) => (
                  <ProjectRow key={p.id} project={p} today={today} />
                ))}
              </ItemList>
            )}
          </Card>
        </div>

        {showAdmin && (
          <aside aria-label="Manage member">
            <MemberAdmin
              member={member}
              departments={departments.map((d) => ({ id: d.id, name: d.name }))}
              can={can}
              assignableRoles={roles}
              roleHint={roleHint}
            />
          </aside>
        )}
      </div>

      {!showAdmin && (
        <p className="flex items-center gap-2 text-xs text-subtle">
          <Briefcase className="size-3.5" aria-hidden />
          Profiles are managed by workspace admins.
        </p>
      )}
    </div>
  );
}

function ProfileSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-4 w-20" />
      <Skeleton className="h-56 w-full rounded-xl" />
      <div className="grid gap-6 xl:grid-cols-3">
        <Skeleton className="h-64 rounded-xl xl:col-span-2" />
        <Skeleton className="h-64 rounded-xl" />
      </div>
    </div>
  );
}

export default function MemberPage(props: PageProps<"/people/[userId]">) {
  return (
    <Suspense fallback={<ProfileSkeleton />}>
      <Profile params={props.params} />
    </Suspense>
  );
}

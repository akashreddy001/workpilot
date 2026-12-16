import { ChevronLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { ROLE_LABEL } from "@/components/app/nav";
import { Avatar, Skeleton } from "@/components/ui/display";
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
import { getProjectHealth } from "@/lib/dashboard/queries";
import { getMember, listDepartments } from "@/lib/people/queries";
import { uuid } from "@/lib/people/schemas";
import { listPersonWork } from "@/lib/projects/board";

import { Group } from "../../dashboard/rows";
import { MemberAdmin } from "./member-admin";
import "../../dashboard/today.css";
import "../../projects/projects.css";

export const metadata: Metadata = { title: "Profile · WorkPilot" };

async function Profile({ params }: { params: Promise<{ userId: string }> }) {
  const { userId } = await params;
  if (!uuid.safeParse(userId).success) notFound();

  const { user, actor, workspace } = await requireActiveWorkspace();
  const today = todayIso();
  const data = await withRls(user, async (tx) => {
    const member = await getMember(tx, workspace.id, userId);
    if (!member) return null;
    const [work, projects, departments] = await Promise.all([
      listPersonWork(tx, workspace.id, userId),
      getProjectHealth(tx, workspace.id, today, { ownerId: userId, limit: 6 }),
      listDepartments(tx, workspace.id),
    ]);
    return { member, work, projects, departments };
  });
  // Not a member of this workspace (or hidden by RLS): don't reveal anything.
  if (!data) notFound();
  const { member, work, projects, departments } = data;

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

  const viewer = { me: user.id, today };

  return (
    <>
      <Link href="/people" className="pj-back"><ChevronLeft aria-hidden /> Team</Link>
      <div className="pj-head">
        <Avatar name={member.name} seed={member.userId} size="lg" className="size-14! text-xl!" />
        <div>
          <p className="td-eyebrow">
            {[member.departmentName, ROLE_LABEL[member.role], member.status === "suspended" && "Suspended", isSelf && "You"].filter(Boolean).join(" · ")}
          </p>
          <h1>{member.name}</h1>
        </div>
      </div>

      <div className="td-cols mt-2">
        <div className="td-stack">
          <Group title="Open" list={work.open} {...viewer} />
          <Group title="Done" list={work.done} {...viewer} />
          {work.open.total + work.done.total === 0 && (
            <div className="pj-empty"><b>No tasks yet</b>{isSelf ? "Tasks assigned to you appear here." : "Tasks assigned to them appear here."}</div>
          )}
        </div>
        <aside className="td-rail mt-7" aria-label="About this person">
          <section className="td-card">
            <h2>Details</h2>
            <dl className="pj-dl px-0.5">
              {/* Emails only for owners/admins and on your own profile (private.visible_email). */}
              {member.email && <div><dt>Email</dt><dd className="truncate"><a href={`mailto:${member.email}`} title={member.email}>{member.email}</a></dd></div>}
              <div><dt>Job title</dt><dd>{member.jobTitle ?? "None"}</dd></div>
              <div><dt>Department</dt><dd>{member.departmentName ?? "None"}</dd></div>
              <div><dt>Joined</dt><dd>{joined}</dd></div>
            </dl>
          </section>
          {projects.length > 0 && (
            <section className="td-card">
              <h2>Projects owned</h2>
              <ul>
                {projects.map((p) => (
                  <li key={p.id}><Link href={`/projects/${p.id}`} className="td-rrow"><span className="min-w-0 flex-1 truncate">{p.name}</span></Link></li>
                ))}
              </ul>
            </section>
          )}
          {showAdmin && (
            <MemberAdmin
              member={member}
              departments={departments.map((d) => ({ id: d.id, name: d.name }))}
              can={can}
              assignableRoles={roles}
              roleHint={roleHint}
            />
          )}
        </aside>
      </div>
    </>
  );
}

function ProfileSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading">
      <Skeleton className="h-5 w-20" />
      <Skeleton className="mb-9 mt-5 h-14 w-80 max-w-full" />
      <div className="td-cols">
        <Skeleton className="h-64 rounded-2xl" />
        <Skeleton className="h-64 rounded-2xl" />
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

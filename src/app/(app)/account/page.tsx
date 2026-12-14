import type { Metadata } from "next";
import { Suspense } from "react";

import { ROLE_LABEL } from "@/components/app/nav";
import { Avatar, Badge, Card, CardHeader, PageHeader, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { countLiveSessions, getOwnEmailPreferences, getOwnProfile } from "@/lib/account/account";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { canLeaveWorkspace, canStepDown } from "@/lib/auth/permissions";
import { getMember, listOtherActiveOwners } from "@/lib/people/queries";

import { EmailPreferencesForm, NameForm, PasswordForm, SessionControls } from "./account-forms";
import { LeaveWorkspace, OwnershipHandover } from "./membership";

export const metadata: Metadata = { title: "Your account · WorkPilot" };

const fmt = new Intl.DateTimeFormat("en", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

const NOTICES: Record<string, string> = {
  "stepped-down": "You stepped down and are now an admin of this workspace.",
};

async function Account({ searchParams }: { searchParams: Promise<{ notice?: string | string[] }> }) {
  const { notice } = await searchParams;
  const noticeText = typeof notice === "string" ? NOTICES[notice] : undefined;
  const { user, actor, workspace } = await requireActiveWorkspace();
  const isOwner = actor.role === "owner";
  const [{ profile, member, otherOwners }, sessions, emailPrefs] = await Promise.all([
    withRls(user, async (tx) => {
      const [profile, member, otherOwners] = await Promise.all([
        getOwnProfile(tx, user.id),
        getMember(tx, workspace.id, user.id),
        isOwner ? listOtherActiveOwners(tx, workspace.id, user.id) : Promise.resolve([]),
      ]);
      return { profile, member, otherOwners };
    }),
    countLiveSessions(user.id),
    getOwnEmailPreferences(user.id),
  ]);
  const displayName = profile?.name || profile?.email || user.email || "You";

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title="Your account" description="Your profile, email notifications, password and signed-in devices." />
      {noticeText && (
        <p role="status" className="rounded-md border border-success/40 bg-success-soft px-4 py-3 text-sm text-fg">
          {noticeText}
        </p>
      )}

      <Card>
        <div className="flex flex-wrap items-center gap-4 p-5 sm:p-6">
          <Avatar name={displayName} seed={user.id} size="lg" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-semibold text-fg">{displayName}</p>
            <p className="truncate text-sm text-muted">{profile?.email ?? user.email}</p>
          </div>
          {member && <Badge tone={member.role === "owner" || member.role === "admin" ? "accent" : "neutral"}>{ROLE_LABEL[member.role]}</Badge>}
        </div>
        <dl className="grid gap-x-6 gap-y-3 border-t border-line px-5 py-4 text-sm sm:grid-cols-3 sm:px-6">
          {[
            ["Workspace", workspace.name],
            ["Department", member?.departmentName ?? "None"],
            ["Job title", member?.jobTitle ?? "None"],
          ].map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-xs text-muted">{k}</dt>
              <dd className="truncate text-fg">{v}</dd>
            </div>
          ))}
        </dl>
        <p className="border-t border-line px-5 py-3 text-xs text-muted sm:px-6">
          Role, department and job title are set by your workspace admins.
          {profile?.createdAt ? ` Member of WorkPilot since ${fmt.format(profile.createdAt)}.` : ""}
        </p>
      </Card>

      <Card>
        <CardHeader title="Profile" />
        <div className="p-5 sm:p-6">
          <NameForm name={profile?.name ?? ""} />
        </div>
      </Card>

      <Card>
        <CardHeader title="Email notifications" description="Sent to the address you sign in with." />
        <div className="p-5 sm:p-6">
          <EmailPreferencesForm prefs={emailPrefs} />
        </div>
      </Card>

      <Card>
        <CardHeader title="Password" description="After a change, your other devices are signed out." />
        <div className="p-5 sm:p-6">
          <PasswordForm />
        </div>
      </Card>

      <Card>
        <CardHeader title="Signed-in devices" description="Sign out anywhere you've left WorkPilot open." />
        <div className="p-5 sm:p-6">
          <SessionControls sessions={sessions} />
        </div>
      </Card>

      <Card>
        <CardHeader title="Workspace membership" description={`Your place in ${workspace.name}.`} />
        <div className="p-5 sm:p-6">
          {canLeaveWorkspace(actor) ? (
            <LeaveWorkspace workspaceName={workspace.name} />
          ) : (
            <OwnershipHandover otherOwners={otherOwners} canStepDown={canStepDown(actor, otherOwners.length)} />
          )}
        </div>
      </Card>
    </div>
  );
}

export default function AccountPage({ searchParams }: { searchParams: Promise<{ notice?: string | string[] }> }) {
  return (
    <Suspense
      fallback={<div className="max-w-3xl space-y-6"><Skeleton className="h-8 w-48" /><Skeleton className="h-40 rounded-xl" /><Skeleton className="h-48 rounded-xl" /></div>}
    >
      <Account searchParams={searchParams} />
    </Suspense>
  );
}

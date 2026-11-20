import { ArrowLeft, MailPlus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { ROLE_LABEL } from "@/components/app/nav";
import { Badge, Card, CardHeader, EmptyState, PageHeader, Skeleton, type Tone } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { canInviteMembers, invitableRoles } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { listInvites, type InviteRow } from "@/lib/invites/queries";
import type { InviteState } from "@/lib/invites/tokens";
import { listDepartments } from "@/lib/people/queries";

import { InviteForm, InviteRowActions } from "./invite-controls";

export const metadata: Metadata = { title: "Invitations · WorkPilot" };

const STATE: Record<InviteState, { label: string; tone: Tone }> = {
  pending: { label: "Pending", tone: "info" },
  accepted: { label: "Joined", tone: "success" },
  revoked: { label: "Revoked", tone: "neutral" },
  expired: { label: "Expired", tone: "warning" },
};

const fmt = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function when(i: InviteRow) {
  switch (i.state) {
    case "pending":
      return `Expires ${fmt.format(i.expiresAt)}`;
    case "accepted":
      return `Joined ${fmt.format(i.acceptedAt!)}`;
    case "revoked":
      return `Revoked ${fmt.format(i.revokedAt!)}`;
    case "expired":
      return `Expired ${fmt.format(i.expiresAt)}`;
  }
}

async function Invitations() {
  const { user, actor, workspace } = await requireActiveWorkspace();
  if (!canInviteMembers(actor)) notFound();

  const { invites, depts } = await withRls(user, async (tx) => {
    const [invites, depts] = await Promise.all([listInvites(tx, workspace.id), listDepartments(tx, workspace.id)]);
    return { invites, depts };
  });
  const open = invites.filter((i) => i.state === "pending" || i.state === "expired");
  const past = invites.filter((i) => i.state === "accepted" || i.state === "revoked");

  return (
    <div className="space-y-6">
      <Link href="/people" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" aria-hidden /> People
      </Link>
      <PageHeader title="Invitations" description={`Invite people to join ${workspace.name}.`} />

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
        <Card className="@container">
          <CardHeader
            title="Invite someone"
            description="They sign in or create an account with this email, then join with the role you pick."
          />
          <div className="p-5">
            <InviteForm departments={depts.map((d) => ({ value: d.id, label: d.name }))} roles={invitableRoles(actor)} />
          </div>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Open invitations" description={open.length ? `${open.length} waiting` : undefined} />
            {open.length === 0 ? (
              <EmptyState icon={MailPlus} title="No open invitations" description="New invitations appear here until they're used." className="py-10" />
            ) : (
              <ul className="divide-y divide-line">
                {open.map((i) => (
                  <li key={i.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center">
                    <InviteSummary invite={i} />
                    <InviteRowActions inviteId={i.id} email={i.email} />
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {past.length > 0 && (
            <Card>
              <CardHeader title="History" />
              <ul className="divide-y divide-line">
                {past.map((i) => (
                  <li key={i.id} className="px-5 py-3">
                    <InviteSummary invite={i} />
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

function InviteSummary({ invite: i }: { invite: InviteRow }) {
  const s = STATE[i.state];
  const details = [ROLE_LABEL[i.role], i.departmentName, i.jobTitle].filter(Boolean).join(" · ");
  return (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 max-w-full truncate text-sm font-medium text-fg" title={i.email}>{i.email}</p>
        <Badge tone={s.tone}>{s.label}</Badge>
      </div>
      <p className="mt-0.5 text-xs text-muted">
        {details} · {when(i)}
        {i.invitedByName ? ` · by ${i.invitedByName}` : ""}
      </p>
    </div>
  );
}

export default function InvitationsPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-6">
          <Skeleton className="h-8 w-48" />
          <div className="grid gap-6 xl:grid-cols-[26rem_1fr]"><Skeleton className="h-96 rounded-xl" /><Skeleton className="h-64 rounded-xl" /></div>
        </div>
      }
    >
      <Invitations />
    </Suspense>
  );
}

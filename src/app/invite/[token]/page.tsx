import { Clock, MailX, ShieldAlert, Users } from "lucide-react";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Suspense } from "react";

import { ROLE_LABEL } from "@/components/app/nav";
import { ButtonLink, buttonClass } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/display";
import { getSessionUser } from "@/lib/auth/dal";
import { getInviteByToken } from "@/lib/invites/queries";
import { getUserWorkspaces } from "@/lib/workspaces";

import { AcceptForm } from "./accept-form";
import { switchAccountAction } from "./actions";

// The token is a secret in the URL: never send it on as a Referer, and keep
// the page out of search engines. The title is generic on purpose.
export const metadata: Metadata = {
  title: "Invitation · WorkPilot",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

function Shell({ icon: Icon, title, children }: { icon: typeof Users; title: string; children: ReactNode }) {
  return (
    <div className="space-y-5 text-center">
      <span className="mx-auto inline-flex size-12 items-center justify-center rounded-xl bg-accent-soft text-accent-soft-fg">
        <Icon className="size-6" aria-hidden />
      </span>
      <h1 className="text-xl font-semibold tracking-tight text-fg">{title}</h1>
      {children}
    </div>
  );
}

const Muted = ({ children }: { children: ReactNode }) => <p className="text-sm wrap-anywhere text-muted">{children}</p>;

async function Invitation({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [invite, user] = await Promise.all([getInviteByToken(token), getSessionUser()]);
  const back = encodeURIComponent(`/invite/${token}`);

  if (!invite) {
    return (
      <Shell icon={MailX} title="Invitation not found">
        <Muted>This link isn&apos;t valid. Check that you copied the whole link, or ask for a new invitation.</Muted>
      </Shell>
    );
  }

  if (invite.state !== "pending") {
    const copy = {
      accepted: ["Invitation already used", "This invitation has already been accepted."],
      revoked: ["Invitation withdrawn", "This invitation was withdrawn. Ask the person who invited you for a new one."],
      expired: ["Invitation expired", "This invitation has expired. Ask the person who invited you for a new link."],
    }[invite.state];
    return (
      <Shell icon={Clock} title={copy[0]}>
        <Muted>{copy[1]}</Muted>
        {user && <ButtonLink href="/dashboard" variant="secondary">Go to WorkPilot</ButtonLink>}
      </Shell>
    );
  }

  if (invite.workspaceSuspended) {
    return (
      <Shell icon={ShieldAlert} title="Workspace unavailable">
        <Muted>{invite.workspaceName} is suspended, so it can&apos;t accept new members right now.</Muted>
      </Shell>
    );
  }

  const intro = (
    <Muted>
      {invite.invitedByName ? <><span className="font-medium text-fg">{invite.invitedByName}</span> invited </> : "You were invited "}
      {invite.invitedByName ? "you " : ""}to join <span className="font-medium text-fg">{invite.workspaceName}</span> as{" "}
      {invite.role === "admin" ? "an" : "a"} <span className="font-medium text-fg">{ROLE_LABEL[invite.role]}</span>.
    </Muted>
  );

  if (!user) {
    return (
      <Shell icon={Users} title={`Join ${invite.workspaceName}`}>
        {intro}
        <Muted>
          Sign in or create an account with <span className="font-medium text-fg">{invite.email}</span> to accept.
        </Muted>
        <div className="flex flex-col gap-2">
          <ButtonLink href={`/signup?next=${back}`}>Create account</ButtonLink>
          <ButtonLink href={`/login?next=${back}`} variant="secondary">I already have an account</ButtonLink>
        </div>
      </Shell>
    );
  }

  if ((user.email ?? "").toLowerCase() !== invite.email) {
    return (
      <Shell icon={MailX} title="Wrong account">
        {intro}
        <Muted>
          This invitation is for <span className="font-medium text-fg">{invite.email}</span>, but you&apos;re signed in as{" "}
          <span className="font-medium text-fg">{user.email}</span>.
        </Muted>
        <form action={switchAccountAction}>
          <input type="hidden" name="token" value={token} />
          <button type="submit" className={buttonClass("primary", "md", "w-full")}>Sign in with another account</button>
        </form>
      </Shell>
    );
  }

  const memberships = await getUserWorkspaces(user.id);
  if (memberships.some((m) => m.id === invite.workspaceId)) {
    return (
      <Shell icon={Users} title="You're already a member">
        <Muted>You already belong to {invite.workspaceName}.</Muted>
        <ButtonLink href="/dashboard">Open WorkPilot</ButtonLink>
      </Shell>
    );
  }
  if (memberships.length > 0) {
    return (
      <Shell icon={ShieldAlert} title="Can't join another workspace yet">
        {intro}
        <Muted>Your account already belongs to a workspace. WorkPilot supports one workspace per account for now.</Muted>
        <ButtonLink href="/dashboard" variant="secondary">Back to WorkPilot</ButtonLink>
      </Shell>
    );
  }

  return (
    <Shell icon={Users} title={`Join ${invite.workspaceName}`}>
      {intro}
      <AcceptForm token={token} workspaceName={invite.workspaceName} />
      <p className="text-xs text-subtle">Signed in as {user.email}</p>
    </Shell>
  );
}

export default function InvitePage({ params }: PageProps<"/invite/[token]">) {
  return (
    <main className="flex flex-1 items-center justify-center bg-bg px-4 py-12">
      <div className="w-full max-w-sm">
        <p className="mb-8 text-center text-lg font-semibold tracking-tight text-fg">WorkPilot</p>
        <div className="rounded-2xl border border-line bg-surface p-6 shadow-sm sm:p-8">
          <Suspense fallback={<div className="space-y-4"><Skeleton className="mx-auto size-12 rounded-xl" /><Skeleton className="mx-auto h-6 w-48" /><Skeleton className="h-16" /></div>}>
            <Invitation params={params} />
          </Suspense>
        </div>
      </div>
    </main>
  );
}

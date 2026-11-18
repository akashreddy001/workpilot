"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";

import { withRls } from "@/db/rls";
import { getEmailSender } from "@/lib/email";
import { PermissionError } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { createInvite, renewInvite, revokeInvite } from "@/lib/invites/mutations";
import { inviteCreateSchema } from "@/lib/invites/schemas";
import { UserFacingError } from "@/lib/people/mutations";
import { FieldError } from "@/lib/projects/mutations";
import { fieldErrors } from "@/lib/projects/schemas";

export type InviteFormState =
  | {
      error?: string;
      fieldErrors?: Record<string, string>;
      values?: Record<string, string>;
      /** Shown once: the database only keeps the token's hash. */
      link?: { url: string; email: string; emailed: boolean; note?: string };
      message?: string;
      ok?: boolean;
    }
  | undefined;

const FIELDS = ["email", "role", "departmentId", "jobTitle"] as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function siteOrigin() {
  // A configured site URL wins; otherwise the request's origin (Next checks
  // that a Server Action's Origin matches the host).
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "");
  if (configured) return configured;
  return (await headers()).get("origin") ?? "http://localhost:3000";
}

function failure(error: unknown, values?: Record<string, string>): InviteFormState {
  if (error instanceof FieldError) return { fieldErrors: { [error.field]: error.message }, values };
  if (error instanceof PermissionError || error instanceof UserFacingError) return { error: error.message, values };
  console.error("invite action failed", error);
  return { error: "Something went wrong. Please try again.", values };
}

async function deliver(workspaceName: string, inviterName: string, email: string, token: string) {
  const url = `${await siteOrigin()}/invite/${token}`;
  const result = await getEmailSender().send({
    to: email,
    subject: `${inviterName} invited you to ${workspaceName} on WorkPilot`,
    text: `${inviterName} invited you to join ${workspaceName} on WorkPilot.\n\nAccept the invitation: ${url}\n\nThe link expires in 7 days.`,
  });
  return result.sent
    ? { url, email, emailed: true }
    : { url, email, emailed: false, note: result.reason };
}

export async function createInviteAction(_prev: InviteFormState, fd: FormData): Promise<InviteFormState> {
  const values = Object.fromEntries(FIELDS.map((f) => [f, String(fd.get(f) ?? "")]));
  const parsed = inviteCreateSchema.safeParse(values);
  if (!parsed.success) return { fieldErrors: fieldErrors(parsed.error), values };

  const { user, actor, workspace } = await requireActiveWorkspace();
  let token: string;
  try {
    ({ token } = await withRls(user, (tx) => createInvite(tx, actor, workspace.id, parsed.data)));
  } catch (error) {
    return failure(error, values);
  }
  refresh();
  return { ok: true, link: await deliver(workspace.name, user.email ?? "A teammate", parsed.data.email, token) };
}

export async function renewInviteAction(_prev: InviteFormState, fd: FormData): Promise<InviteFormState> {
  const id = String(fd.get("inviteId") ?? "");
  if (!UUID_RE.test(id)) return { error: "Invalid request." };
  const { user, actor, workspace } = await requireActiveWorkspace();
  let renewed: { token: string; email: string };
  try {
    renewed = await withRls(user, (tx) => renewInvite(tx, actor, workspace.id, id));
  } catch (error) {
    return failure(error);
  }
  // No refresh() here: the old row would leave the list and unmount the
  // dialog before the new link is shown. The dialog refreshes when closed.
  return { ok: true, link: await deliver(workspace.name, user.email ?? "A teammate", renewed.email, renewed.token) };
}

export async function revokeInviteAction(_prev: InviteFormState, fd: FormData): Promise<InviteFormState> {
  const id = String(fd.get("inviteId") ?? "");
  if (!UUID_RE.test(id)) return { error: "Invalid request." };
  const { user, actor, workspace } = await requireActiveWorkspace();
  try {
    await withRls(user, (tx) => revokeInvite(tx, actor, workspace.id, id));
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "Invitation revoked." };
}

"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";

import { requireUser } from "@/lib/auth/dal";
import { InviteAcceptError, acceptInvite } from "@/lib/invites/mutations";
import { isWellFormedToken } from "@/lib/invites/tokens";
import { createClient } from "@/lib/supabase/server";

export type AcceptState = { error?: string } | undefined;

export async function acceptInviteAction(_prev: AcceptState, fd: FormData): Promise<AcceptState> {
  const token = String(fd.get("token") ?? "");
  const user = await requireUser();
  try {
    await acceptInvite(user, token);
  } catch (error) {
    if (error instanceof InviteAcceptError) return { error: error.message };
    console.error("accept invite failed", error);
    return { error: "Something went wrong. Please try again." };
  }
  refresh(); // pages the browser kept no longer hold
  redirect("/dashboard");
}

/** Signed in with the wrong account: sign out and come back to this invite. */
export async function switchAccountAction(fd: FormData) {
  const token = String(fd.get("token") ?? "");
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect(isWellFormedToken(token) ? `/login?next=${encodeURIComponent(`/invite/${token}`)}` : "/login");
}

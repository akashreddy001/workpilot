"use server";

import { redirect } from "next/navigation";

import { isRecentRecovery, passwordResetSchema } from "@/lib/account/schemas";
import { requireUser } from "@/lib/auth/dal";
import { fieldErrors } from "@/lib/projects/schemas";
import { createClient } from "@/lib/supabase/server";

export type ResetState = { error?: string; fieldErrors?: Record<string, string> } | undefined;

export async function resetPasswordAction(_prev: ResetState, fd: FormData): Promise<ResetState> {
  const parsed = passwordResetSchema.safeParse({
    password: String(fd.get("password") ?? ""),
    confirm: String(fd.get("confirm") ?? ""),
  });
  if (!parsed.success) return { fieldErrors: fieldErrors(parsed.error) };

  const user = await requireUser();
  // Only a session opened from a recovery link may skip the current password.
  if (!isRecentRecovery(user.claims)) {
    return { error: "This reset link has expired or wasn't used. Request a new one, or change your password from your account page." };
  }
  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) {
    if (error.code === "weak_password") return { fieldErrors: { password: error.message } };
    if (error.code === "same_password") return { fieldErrors: { password: "Choose a password different from your old one." } };
    console.error("password reset failed", error.code);
    return { error: "Couldn't set your new password. Please try again." };
  }
  // End every session, including this recovery one: sign in fresh with the new password.
  await supabase.auth.signOut({ scope: "global" });
  redirect("/login?notice=password-reset");
}

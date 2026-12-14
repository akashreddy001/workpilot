"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";

import { withRls } from "@/db/rls";
import { setOwnEmailPreferences, updateOwnName, verifyPassword } from "@/lib/account/account";
import { displayNameSchema, passwordChangeSchema } from "@/lib/account/schemas";
import { requireUser } from "@/lib/auth/dal";
import { fieldErrors } from "@/lib/projects/schemas";
import { createClient } from "@/lib/supabase/server";

export type AccountState =
  | { ok?: boolean; message?: string; error?: string; fieldErrors?: Record<string, string>; values?: Record<string, string> }
  | undefined;

export async function updateNameAction(_prev: AccountState, fd: FormData): Promise<AccountState> {
  const typed = String(fd.get("name") ?? "");
  const parsed = displayNameSchema.safeParse(typed);
  if (!parsed.success) return { fieldErrors: { name: parsed.error.issues[0].message }, values: { name: typed } };
  const user = await requireUser();
  try {
    await withRls(user, (tx) => updateOwnName(tx, user.id, parsed.data));
  } catch (error) {
    console.error("update name failed", error);
    return { error: "Couldn't save your name. Please try again.", values: { name: typed } };
  }
  refresh();
  return { ok: true, message: "Name updated." };
}

export async function setEmailPreferencesAction(_prev: AccountState, fd: FormData): Promise<AccountState> {
  // Unchecked boxes aren't sent, so absent means off.
  const prefs = {
    taskActivity: fd.get("taskActivity") === "on",
    dueReminders: fd.get("dueReminders") === "on",
    digest: fd.get("digest") === "on",
  };
  const user = await requireUser();
  try {
    await withRls(user, (tx) => setOwnEmailPreferences(tx, user.id, prefs));
  } catch (error) {
    console.error("update email preferences failed", error);
    return { error: "Couldn't save your email settings. Please try again." };
  }
  refresh();
  const on = Object.values(prefs).some(Boolean);
  return { ok: true, message: on ? "Email settings saved." : "Email settings saved. You won't get any emails about your work." };
}

export async function changePasswordAction(_prev: AccountState, fd: FormData): Promise<AccountState> {
  const parsed = passwordChangeSchema.safeParse({
    current: String(fd.get("current") ?? ""),
    password: String(fd.get("password") ?? ""),
    confirm: String(fd.get("confirm") ?? ""),
  });
  // Never echo passwords back into the form.
  if (!parsed.success) return { fieldErrors: fieldErrors(parsed.error) };

  const user = await requireUser();
  if (!user.email) return { error: "Your account has no email address, so its password can't be changed here." };
  if (!(await verifyPassword(user.email, parsed.data.current))) {
    return { fieldErrors: { current: "That isn't your current password." } };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) {
    if (error.code === "weak_password") return { fieldErrors: { password: error.message } };
    if (error.code === "same_password") return { fieldErrors: { password: "Choose a password different from your current one." } };
    if (error.code === "reauthentication_needed") return { error: "Supabase requires re-authentication for password changes. Use “Forgot password” instead." };
    console.error("password change failed", error.code);
    return { error: "Couldn't change your password. Please try again." };
  }
  // A changed password should lock out anyone else using the old one.
  await supabase.auth.signOut({ scope: "others" });
  refresh();
  return { ok: true, message: "Password changed. You've been signed out on your other devices." };
}

export async function signOutOthersAction(): Promise<AccountState> {
  await requireUser();
  const supabase = await createClient();
  const { error } = await supabase.auth.signOut({ scope: "others" });
  if (error) return { error: "Couldn't sign out your other devices. Please try again." };
  refresh();
  return { ok: true, message: "Signed out on all your other devices." };
}

export async function signOutEverywhereAction() {
  await requireUser();
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "global" });
  redirect("/login?notice=signed-out-everywhere");
}

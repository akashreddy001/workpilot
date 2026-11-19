"use server";

import { cookies } from "next/headers";
import { refresh } from "next/cache";

import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { SETUP_DISMISSED_COOKIE } from "@/lib/dashboard/logic";

/** Hide the first-run checklist in this browser, for the current workspace. */
export async function dismissSetupAction(): Promise<void> {
  const { workspace } = await requireActiveWorkspace();
  (await cookies()).set(SETUP_DISMISSED_COOKIE, workspace.id, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
  refresh();
}

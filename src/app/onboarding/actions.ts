"use server";

import { redirect } from "next/navigation";

import { requireUser } from "@/lib/auth/dal";
import {
  SlugTakenError,
  createWorkspaceWithOwner,
  getUserWorkspaces,
  isUserSuspended,
} from "@/lib/workspaces";

export type OnboardingState =
  | {
      error?: string;
      fieldErrors?: Partial<Record<"name" | "slug", string>>;
      name?: string;
      slug?: string;
    }
  | undefined;

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$/;

export async function createWorkspace(
  _prev: OnboardingState,
  formData: FormData,
): Promise<OnboardingState> {
  const user = await requireUser();
  if (await isUserSuspended(user.id)) redirect("/suspended");

  const name = String(formData.get("name") ?? "").trim();
  const slug = String(formData.get("slug") ?? "").trim().toLowerCase();

  const fieldErrors: NonNullable<OnboardingState>["fieldErrors"] = {};
  if (name.length < 2 || name.length > 80)
    fieldErrors.name = "Use 2 to 80 characters.";
  if (!SLUG_RE.test(slug))
    fieldErrors.slug =
      "Use 3 to 48 lowercase letters, numbers or hyphens, starting and ending with a letter or number.";
  if (Object.keys(fieldErrors).length) return { fieldErrors, name, slug };

  // Phase 1: one workspace per user, created here as its owner.
  const existing = await getUserWorkspaces(user.id);
  if (existing.length > 0) redirect("/dashboard");

  try {
    await createWorkspaceWithOwner(user, { name, slug });
  } catch (error) {
    if (error instanceof SlugTakenError) {
      return {
        fieldErrors: { slug: "That URL is already taken. Try another one." },
        name,
        slug,
      };
    }
    console.error("createWorkspace failed", error);
    return { error: "Could not create the workspace. Try again.", name, slug };
  }

  redirect("/dashboard");
}

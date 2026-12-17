"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";

import { requireUser } from "@/lib/auth/dal";
import { workspaceNameSchema, workspaceSlugSchema } from "@/lib/settings/schemas";
import {
  SlugTakenError,
  WorkspaceCreationClosedError,
  AlreadyInWorkspaceError,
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


export async function createWorkspace(
  _prev: OnboardingState,
  formData: FormData,
): Promise<OnboardingState> {
  const user = await requireUser();
  if (await isUserSuspended(user.id)) redirect("/suspended");

  const name = String(formData.get("name") ?? "").trim();
  const slug = String(formData.get("slug") ?? "").trim().toLowerCase();

  // Same rules as workspace settings (src/lib/settings/schemas.ts).
  const parsedName = workspaceNameSchema.safeParse(name);
  const parsedSlug = workspaceSlugSchema.safeParse(slug);
  const fieldErrors: NonNullable<OnboardingState>["fieldErrors"] = {};
  if (!parsedName.success) fieldErrors.name = parsedName.error.issues[0].message;
  if (!parsedSlug.success) fieldErrors.slug = parsedSlug.error.issues[0].message;
  if (Object.keys(fieldErrors).length) return { fieldErrors, name, slug };

  // Phase 1: one workspace per user, created here as its owner.
  const existing = await getUserWorkspaces(user.id);
  if (existing.length > 0) redirect("/dashboard");

  try {
    await createWorkspaceWithOwner(user, { name, slug });
  } catch (error) {
    if (error instanceof WorkspaceCreationClosedError) return { error: error.message, name, slug };
    // Joined or created a workspace in another tab meanwhile: just go there.
    if (error instanceof AlreadyInWorkspaceError) redirect("/dashboard");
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

  refresh(); // pages the browser kept no longer hold
  redirect("/dashboard");
}

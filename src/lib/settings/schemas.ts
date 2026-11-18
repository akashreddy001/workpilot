import { z } from "zod";

// Workspace name and URL rules, shared by onboarding and workspace settings.

export const WORKSPACE_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$/;

export const workspaceNameSchema = z
  .string()
  .trim()
  .min(2, "Use 2 to 80 characters.")
  .max(80, "Use 2 to 80 characters.");

export const workspaceSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    WORKSPACE_SLUG_RE,
    "Use 3 to 48 lowercase letters, numbers or hyphens, starting and ending with a letter or number.",
  );

export const workspaceSettingsSchema = z.object({
  name: workspaceNameSchema,
  slug: workspaceSlugSchema,
});

export type WorkspaceSettingsInput = z.infer<typeof workspaceSettingsSchema>;

/** Deleting a workspace requires typing its exact name (ignoring surrounding spaces). */
export function deleteConfirmationMatches(typed: string, workspaceName: string): boolean {
  return typed.trim() === workspaceName.trim();
}

// Who may create a new workspace (production-readiness finding F1).
//
// WorkPilot runs as one company's private instance. Anyone can create an
// account (invited people need one), so without this rule any stranger could
// also create their own workspace on your database and storage.
//
//   NEW_WORKSPACES unset / anything else -> "first-only": a workspace can be
//       created only while none exists, so the owner sets theirs up first and
//       everyone else joins by invitation. Unknown values fail closed.
//   NEW_WORKSPACES=open -> anyone signed in may create one (development).

export type NewWorkspacesMode = "first-only" | "open";

export function newWorkspacesMode(value = process.env.NEW_WORKSPACES): NewWorkspacesMode {
  return value?.trim().toLowerCase() === "open" ? "open" : "first-only";
}

export function canCreateWorkspace(mode: NewWorkspacesMode, existingWorkspaces: number): boolean {
  return mode === "open" || existingWorkspaces === 0;
}

export const WORKSPACE_CREATION_CLOSED_MESSAGE =
  "New workspaces can't be created here. Ask your WorkPilot admin to send you an invitation.";

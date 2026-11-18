import { z } from "zod";

// Super Admin console inputs.

export const adminReasonSchema = z
  .string()
  .trim()
  .min(5, "Give a reason of at least 5 characters (it's kept in the audit log).")
  .max(500, "Use 500 characters or fewer.");

export const adminListQuerySchema = z.object({
  q: z.string().trim().max(100).catch(""),
  status: z.enum(["all", "active", "suspended"]).catch("all"),
  page: z.coerce.number().int().min(1).max(10_000).catch(1),
});
export type AdminListQuery = z.infer<typeof adminListQuerySchema>;

export const AUDIT_ACTIONS = [
  "workspace.view",
  "workspace.suspend",
  "workspace.unsuspend",
  "user.suspend",
  "user.unsuspend",
  "ownership.recover",
] as const;

export const auditQuerySchema = z.object({
  action: z.enum(AUDIT_ACTIONS).optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(10_000).catch(1),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

export const AUDIT_ACTION_LABEL: Record<(typeof AUDIT_ACTIONS)[number], string> = {
  "workspace.view": "Viewed workspace",
  "workspace.suspend": "Suspended workspace",
  "workspace.unsuspend": "Unsuspended workspace",
  "user.suspend": "Suspended user",
  "user.unsuspend": "Unsuspended user",
  "ownership.recover": "Recovered ownership",
};

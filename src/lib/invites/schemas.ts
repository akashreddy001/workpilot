import { z } from "zod";

export const INVITABLE_ROLES = ["admin", "manager", "member"] as const;

export const inviteCreateSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(320, "That email is too long.")
    .email("Enter a valid email address."),
  // Owners can't be invited (database check too); promote after they join.
  role: z.enum(INVITABLE_ROLES),
  departmentId: z
    .string()
    .trim()
    .transform((v) => (v === "" ? null : v))
    .pipe(z.string().uuid("Invalid department").nullable()),
  jobTitle: z
    .string()
    .trim()
    .max(120, "Use 120 characters or fewer.")
    .transform((v) => (v === "" ? null : v)),
});

export type InviteCreateInput = z.infer<typeof inviteCreateSchema>;

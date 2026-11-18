import { z } from "zod";

// Input validation shared by Server Actions and the data layer.

export const uuid = z.string().uuid("Invalid id");

export const roleSchema = z.enum(["owner", "admin", "manager", "member"]);

export const profileSchema = z.object({
  userId: uuid,
  departmentId: z
    .string()
    .trim()
    .transform((v) => (v === "" ? null : v))
    .pipe(uuid.nullable()),
  jobTitle: z
    .string()
    .trim()
    .max(120, "Use 120 characters or fewer.")
    .transform((v) => (v === "" ? null : v)),
});

export const roleChangeSchema = z.object({ userId: uuid, role: roleSchema });

export const statusChangeSchema = z.object({
  userId: uuid,
  status: z.enum(["active", "suspended"]),
});

export const departmentNameSchema = z
  .string()
  .trim()
  .min(1, "Enter a department name.")
  .max(80, "Use 80 characters or fewer.");

export const directoryQuerySchema = z.object({
  q: z.string().trim().max(100).catch(""),
  department: z.union([uuid, z.literal("none")]).optional().catch(undefined),
  role: roleSchema.optional().catch(undefined),
  status: z.enum(["active", "suspended", "all"]).catch("active"),
  page: z.coerce.number().int().min(1).max(10_000).catch(1),
});

export type DirectoryQuery = z.infer<typeof directoryQuerySchema>;

/** Escape LIKE wildcards so a search for "50%" or "a_b" is literal. */
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`);
}

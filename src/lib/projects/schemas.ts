import { z } from "zod";

// Project input validation, shared by Server Actions and the data layer.

const uuid = z.string().uuid("Invalid id");

export const PROJECT_STATUSES = ["active", "on_hold", "completed", "archived"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = {
  active: "Active",
  on_hold: "On hold",
  completed: "Completed",
  archived: "Archived",
};

const optionalDate = z
  .string()
  .trim()
  .transform((v) => (v === "" ? null : v))
  .pipe(
    z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a valid date.")
      .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), "Use a valid date.")
      .nullable(),
  );

export const projectInputSchema = z
  .object({
    name: z.string().trim().min(1, "Enter a project name.").max(120, "Use 120 characters or fewer."),
    // Short code used in task keys (WEB-12): letters/digits, starting with a letter.
    key: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z][A-Z0-9]{1,9}$/, "Use 2–10 letters or digits, starting with a letter."),
    description: z
      .string()
      .trim()
      .max(2000, "Use 2,000 characters or fewer.")
      .transform((v) => (v === "" ? null : v)),
    status: z.enum(PROJECT_STATUSES),
    ownerId: z
      .string()
      .trim()
      .transform((v) => (v === "" ? null : v))
      .pipe(uuid.nullable()),
    startDate: optionalDate,
    dueDate: optionalDate,
    // Phase 3: whose department's manager sees the project (owners/admins set it).
    departmentId: z
      .string()
      .trim()
      .default("")
      .transform((v) => (v === "" ? null : v))
      .pipe(uuid.nullable()),
  })
  .refine((p) => !p.startDate || !p.dueDate || p.dueDate >= p.startDate, {
    message: "The due date can't be before the start date.",
    path: ["dueDate"],
  });

export type ProjectInput = z.infer<typeof projectInputSchema>;

/** Field-level error messages from a failed parse, first message per field. */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? "form");
    out[key] ??= issue.message;
  }
  return out;
}

export const projectListQuerySchema = z.object({
  q: z.string().trim().max(100).catch(""),
  status: z.enum(["open", ...PROJECT_STATUSES, "all"]).catch("open"),
  owner: z.union([uuid, z.literal("me"), z.literal("none")]).optional().catch(undefined),
  // Phase 4.1: a department id, or "none" for projects without one.
  department: z.union([uuid, z.literal("none")]).optional().catch(undefined),
  overdue: z
    .enum(["1"])
    .optional()
    .catch(undefined)
    .transform((v) => v === "1"),
});

export type ProjectListQuery = z.infer<typeof projectListQuerySchema>;

/** Suggest a key from a name: "Website relaunch" -> "WR", "Payments" -> "PAY". */
export function suggestKey(name: string): string {
  const words = name
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9\s]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "";
  let key =
    words.length === 1 ? words[0].slice(0, 3) : words.slice(0, 4).map((w) => w[0]).join("");
  key = key.toUpperCase();
  if (!/^[A-Z]/.test(key)) key = `P${key}`;
  return key.slice(0, 10).padEnd(2, "X");
}

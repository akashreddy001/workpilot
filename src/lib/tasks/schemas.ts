import { z } from "zod";

// Task and comment input validation, shared by Server Actions and the data layer.

const uuid = z.string().uuid("Invalid id");

export const TASK_STATUSES = ["todo", "in_progress", "in_review", "done", "cancelled"] as const;
export const TASK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;

const emptyToNull = (v: string) => (v === "" ? null : v);

const optionalUuid = z.string().trim().transform(emptyToNull).pipe(uuid.nullable());

const optionalDate = z
  .string()
  .trim()
  .transform(emptyToNull)
  .pipe(
    z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a valid date.")
      .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), "Use a valid date.")
      .nullable(),
  );

const title = z.string().trim().min(1, "Enter a title.").max(200, "Use 200 characters or fewer.");
const description = z
  .string()
  .trim()
  .max(5000, "Use 5,000 characters or fewer.")
  .transform(emptyToNull);

export const taskCreateSchema = z.object({
  projectId: uuid,
  title,
  description,
  priority: z.enum(TASK_PRIORITIES),
  assigneeId: optionalUuid,
  dueDate: optionalDate,
});
export type TaskCreateInput = z.infer<typeof taskCreateSchema>;

export const taskDetailsSchema = z.object({
  title,
  description,
  priority: z.enum(TASK_PRIORITIES),
  dueDate: optionalDate,
});
export type TaskDetailsInput = z.infer<typeof taskDetailsSchema>;

export const taskStatusSchema = z.enum(TASK_STATUSES);
export const assigneeSchema = optionalUuid;

export const commentBodySchema = z
  .string()
  .trim()
  .min(1, "Write a comment first.")
  .max(5000, "Use 5,000 characters or fewer.");

/** Status a task moves to with the one-click "next step" button, if any. */
export function nextStatus(status: (typeof TASK_STATUSES)[number]):
  | { to: (typeof TASK_STATUSES)[number]; label: string }
  | null {
  switch (status) {
    case "todo":
      return { to: "in_progress", label: "Start work" };
    case "in_progress":
      return { to: "in_review", label: "Send for review" };
    case "in_review":
      return { to: "done", label: "Mark done" };
    case "done":
    case "cancelled":
      return { to: "todo", label: "Reopen" };
  }
}

/** completed_at follows the status: set when a task becomes done, cleared otherwise. */
export function completedAtFor(
  status: (typeof TASK_STATUSES)[number],
  previous: { status: string; completedAt: Date | null },
  now: Date = new Date(),
): Date | null {
  if (status !== "done") return null;
  return previous.status === "done" && previous.completedAt ? previous.completedAt : now;
}

export const taskListQuerySchema = z.object({
  view: z.enum(["mine", "reported", "unassigned", "review", "all"]).catch("mine"),
  status: z.enum(["open", "done", "all"]).catch("open"),
  priority: z.enum(TASK_PRIORITIES).optional().catch(undefined),
  q: z.string().trim().max(100).catch(""),
  // A label id (migration 0011); anything else means "any label".
  label: z.string().uuid().optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(10_000).catch(1),
});
export type TaskListQuery = z.infer<typeof taskListQuerySchema>;

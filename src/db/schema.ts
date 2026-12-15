import { relations, sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

// ---------- Enums ----------

// Workspace roles, highest first. "member" is shown as "Employee" in the app.
// See docs/roles-and-permissions.md. Super Admin is NOT here: it's a platform
// role stored in platform_admins.
export const memberRole = pgEnum("member_role", [
  "owner",
  "admin",
  "manager",
  "member",
]);

export const memberStatus = pgEnum("member_status", ["active", "suspended"]);

export const projectStatus = pgEnum("project_status", [
  "active",
  "on_hold",
  "completed",
  "archived",
]);

export const taskStatus = pgEnum("task_status", [
  "todo",
  "in_progress",
  "in_review",
  "done",
  "cancelled",
]);

export const taskPriority = pgEnum("task_priority", [
  "low",
  "medium",
  "high",
  "urgent",
]);

export const activityAction = pgEnum("activity_action", [
  "task_created",
  "task_deleted",
  "task_status_changed",
  "task_assignee_changed",
  "task_priority_changed",
  "task_due_date_changed",
  "task_title_changed",
  "task_description_changed",
  "comment_added",
  "attachment_added",
  "attachment_deleted",
  "project_created",
  "project_deleted",
  "project_status_changed",
  "project_owner_changed",
  "project_due_date_changed",
  "project_renamed",
  // 0014 (review workflow)
  "task_approved",
  "task_rejected",
  "task_reopened",
  // 0017 (visibility)
  "project_access_granted",
  "project_access_revoked",
  "project_department_changed",
]);

export const notificationType = pgEnum("notification_type", [
  "task_assigned",
  "task_comment",
  "mention",
  "task_due_soon",
  // 0014 (review workflow)
  "task_submitted",
  "task_approved",
  "task_rejected",
  "task_reopened",
]);

// ---------- Shared columns ----------

// Both are owned by the database (trigger private.set_timestamps, migration
// 0005): set on insert, updated_at bumped on every update. The app never
// writes them, so there is deliberately no Drizzle $onUpdate here (it would
// send updated_at, which `authenticated` may not update under RLS).
const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
};

// ---------- Tables ----------
// Every table enables row-level security with no policies. That blocks
// Supabase's public REST/GraphQL API (anon and authenticated roles), while the
// app's server-side connection (postgres role) bypasses RLS and works normally.

// App-level user profile. `id` is the Supabase Auth user id: migration
// 0001_auth_link adds a foreign key to auth.users(id) and a trigger that
// creates this row when someone signs up.
// email and suspended_reason are not readable as columns by signed-in users
// (migration 0018): emails come from private.visible_email(id).
export const users = pgTable("users", {
  id: uuid("id").primaryKey(),
  email: varchar("email", { length: 320 }).notNull().unique(),
  name: text("name"),
  avatarUrl: text("avatar_url"),
  // Platform-wide suspension, set only by Super Admins (server-side).
  suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  suspendedReason: text("suspended_reason"),
  // Email me about my tasks (migration 0022). The person can change only this
  // and their name/avatar.
  emailNotifications: boolean("email_notifications").default(true).notNull(),
  // Due-date reminder emails (on) and one digest email a day (opt-in),
  // migration 0023. Also changeable by the person themselves.
  emailDueReminders: boolean("email_due_reminders").default(true).notNull(),
  emailDigest: boolean("email_digest").default(false).notNull(),
  ...timestamps,
}).enableRLS();

// A workspace is a team or company. Every project belongs to one.
export const workspaces = pgTable("workspaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: varchar("slug", { length: 64 }).notNull().unique(),
  // Platform-wide suspension, set only by Super Admins (server-side).
  suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  suspendedReason: text("suspended_reason"),
  ...timestamps,
}).enableRLS();

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: memberRole("role").notNull().default("member"),
    status: memberStatus("status").notNull().default("active"),
    // Employee profile, per workspace. The department must be in the same
    // workspace: composite FK added by hand in migration 0005.
    departmentId: uuid("department_id"),
    jobTitle: text("job_title"),
    joinedAt: timestamp("joined_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId] }),
    index("workspace_members_user_idx").on(t.userId),
    index("workspace_members_department_idx").on(t.departmentId),
    index("workspace_members_workspace_department_idx").on(t.workspaceId, t.departmentId),
    check(
      "workspace_members_job_title_length",
      sql`${t.jobTitle} IS NULL OR char_length(${t.jobTitle}) <= 120`,
    ),
  ],
).enableRLS();

export const departments = pgTable(
  "departments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    ...timestamps,
  },
  (t) => [
    // Target of the same-workspace composite FKs (migration 0005).
    unique("departments_id_workspace_id_unique").on(t.id, t.workspaceId),
    uniqueIndex("departments_workspace_name_idx").on(t.workspaceId, sql`lower(${t.name})`),
    check("departments_name_length", sql`char_length(${t.name}) BETWEEN 1 AND 80`),
  ],
).enableRLS();

// Only a SHA-256 hash of the invite token is stored, and it is NOT readable
// through the API: always select explicit columns, never select */returning().
export const workspaceInvites = pgTable(
  "workspace_invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    email: varchar("email", { length: 320 }).notNull(),
    role: memberRole("role").notNull().default("member"),
    departmentId: uuid("department_id"),
    jobTitle: text("job_title"),
    tokenHash: text("token_hash").notNull().unique(),
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedBy: uuid("accepted_by").references(() => users.id, { onDelete: "set null" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("workspace_invites_invited_by_idx").on(t.invitedBy),
    index("workspace_invites_accepted_by_idx").on(t.acceptedBy),
    index("workspace_invites_department_idx").on(t.workspaceId, t.departmentId),
    uniqueIndex("workspace_invites_pending_idx")
      .on(t.workspaceId, t.email)
      .where(sql`${t.acceptedAt} IS NULL AND ${t.revokedAt} IS NULL`),
    check("workspace_invites_email_lowercase", sql`${t.email} = lower(${t.email})`),
    check("workspace_invites_not_owner", sql`${t.role} <> 'owner'`),
    check("workspace_invites_token_hash_format", sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
  ],
).enableRLS();

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    // Short code used in task keys, e.g. "WEB" -> WEB-12.
    key: varchar("key", { length: 10 }).notNull(),
    name: text("name").notNull(),
    // Not readable as a column by signed-in users (migration 0018): read it
    // with private.project_description(id), which hides it from employees.
    description: text("description"),
    status: projectStatus("status").notNull().default("active"),
    // Phase 3 (migration 0018): the department whose manager sees this
    // project. Same-workspace composite FK added by hand in 0018.
    departmentId: uuid("department_id"),
    ownerId: uuid("owner_id").references(() => users.id, {
      onDelete: "set null",
    }),
    startDate: date("start_date"),
    dueDate: date("due_date"),
    // Per-project task counter, managed by the database (migration 0005).
    taskSeq: integer("task_seq").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("projects_workspace_key_idx").on(t.workspaceId, t.key),
    index("projects_workspace_idx").on(t.workspaceId),
    index("projects_owner_idx").on(t.ownerId),
    index("projects_department_idx").on(t.workspaceId, t.departmentId),
  ],
).enableRLS();

// Cross-department access (migration 0018): an owner/admin gives one manager
// one project. The database fills in workspace, granted_by and time; the
// (workspace_id, user_id) FK to workspace_members is added by hand in 0018.
export const projectAccess = pgTable(
  "project_access",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    grantedBy: uuid("granted_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId] }),
    index("project_access_user_idx").on(t.userId),
    index("project_access_workspace_idx").on(t.workspaceId, t.userId),
    index("project_access_granted_by_idx").on(t.grantedBy),
  ],
).enableRLS();

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // Per-project sequence number, shown as `${project.key}-${number}`.
    // Assigned by the database on insert (trigger private.assign_task_number);
    // $defaultFn only makes it optional in TypeScript (no database default);
    // whatever the app sends is always replaced by the trigger.
    number: integer("number").notNull().$defaultFn(() => 0),
    title: text("title").notNull(),
    description: text("description"),
    status: taskStatus("status").notNull().default("todo"),
    priority: taskPriority("priority").notNull().default("medium"),
    assigneeId: uuid("assignee_id").references(() => users.id, {
      onDelete: "set null",
    }),
    reporterId: uuid("reporter_id").references(() => users.id, {
      onDelete: "set null",
    }),
    dueDate: date("due_date"),
    // Ordering within a status column (board view).
    position: integer("position").notNull().default(0),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("tasks_project_number_idx").on(t.projectId, t.number),
    index("tasks_project_status_idx").on(t.projectId, t.status),
    index("tasks_assignee_idx").on(t.assigneeId),
    index("tasks_due_date_idx").on(t.dueDate),
    index("tasks_reporter_idx").on(t.reporterId),
  ],
).enableRLS();

export const taskComments = pgTable(
  "task_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    authorId: uuid("author_id").references(() => users.id, {
      onDelete: "set null",
    }),
    body: text("body").notNull(),
    ...timestamps,
  },
  (t) => [index("task_comments_task_idx").on(t.taskId), index("task_comments_author_idx").on(t.authorId)],
).enableRLS();

// ---------- Notifications (migration 0007) ----------
// One row per recipient. Created only by database triggers (assignment,
// comments, mentions) and by the server (due tomorrow); API callers may read
// their own rows and set read_at, nothing else. Stores ids, not copies of task
// or comment text: the app joins tasks under the recipient's own RLS.

// One row per review decision on a task (migration 0015). Append-only; the
// database fills in workspace, reviewer, assignee and time, and moves the task
// (approved -> done, rejected/reopened -> in_progress).
export const TASK_REVIEW_DECISIONS = ["approved", "rejected", "reopened"] as const;
export type TaskReviewDecision = (typeof TASK_REVIEW_DECISIONS)[number];
/** Where a reviewer may send work back to. */
export type TaskReviewReturn = "in_progress" | "todo";

export const taskReviews = pgTable(
  "task_reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    decision: text("decision").$type<TaskReviewDecision>().notNull(),
    note: text("note"),
    /** Where requested changes send the task (0024); null means In progress. */
    returnTo: text("return_to").$type<TaskReviewReturn>(),
    reviewerId: uuid("reviewer_id").references(() => users.id, { onDelete: "set null" }),
    assigneeId: uuid("assignee_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("task_reviews_task_idx").on(t.taskId, t.createdAt.desc()),
    index("task_reviews_workspace_idx").on(t.workspaceId),
    index("task_reviews_reviewer_idx").on(t.reviewerId),
    index("task_reviews_assignee_idx").on(t.assigneeId),
    check("task_reviews_decision", sql`${t.decision} IN ('approved', 'rejected', 'reopened')`),
    check("task_reviews_return_to", sql`${t.returnTo} IS NULL OR (${t.decision} = 'rejected' AND ${t.returnTo} IN ('in_progress', 'todo'))`),
    check("task_reviews_note_length", sql`${t.note} IS NULL OR char_length(${t.note}) BETWEEN 1 AND 2000`),
    check(
      "task_reviews_rejection_feedback",
      sql`${t.decision} <> 'rejected' OR char_length(btrim(coalesce(${t.note}, ''))) >= 3`,
    ),
  ],
).enableRLS();

export const NOTIFICATION_EMAIL_STATUSES = ["pending", "sent", "skipped", "failed"] as const;
export type NotificationEmailStatus = (typeof NOTIFICATION_EMAIL_STATUSES)[number];

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    recipientId: uuid("recipient_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    type: notificationType("type").notNull(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    commentId: uuid("comment_id").references(() => taskComments.id, { onDelete: "cascade" }),
    // Only for task_approved/task_rejected/task_reopened (migration 0015).
    reviewId: uuid("review_id").references(() => taskReviews.id, { onDelete: "cascade" }),
    // Only for task_due_soon: the due date the reminder is about (dedupe key).
    dueDate: date("due_date"),
    readAt: timestamp("read_at", { withTimezone: true }),
    // Set by the database (trigger private.set_created_at).
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    // Email delivery (migration 0022), written only by the server's sender
    // (src/lib/notifications/email.ts). Rows that existed before 0022 are
    // 'skipped'; new rows start 'pending'.
    emailStatus: text("email_status").$type<NotificationEmailStatus>().default("pending").notNull(),
    emailAttempts: smallint("email_attempts").default(0).notNull(),
    emailNextAttemptAt: timestamp("email_next_attempt_at", { withTimezone: true }),
    emailSentAt: timestamp("email_sent_at", { withTimezone: true }),
    emailLastError: text("email_last_error"),
  },
  (t) => [
    index("notifications_email_pending_idx")
      .on(t.emailNextAttemptAt.asc().nullsFirst(), t.createdAt)
      .where(sql`${t.emailStatus} = 'pending'`),
    check("notifications_email_status", sql`${t.emailStatus} IN ('pending', 'sent', 'skipped', 'failed')`),
    check("notifications_email_attempts", sql`${t.emailAttempts} BETWEEN 0 AND 10`),
    check("notifications_email_sent_at", sql`(${t.emailStatus} = 'sent') = (${t.emailSentAt} IS NOT NULL)`),
    check("notifications_email_last_error", sql`${t.emailLastError} IS NULL OR ${t.emailLastError} ~ '^[a-z0-9_]{1,64}$'`),
    index("notifications_recipient_created_idx").on(t.recipientId, t.createdAt.desc()),
    index("notifications_recipient_unread_idx").on(t.recipientId).where(sql`${t.readAt} IS NULL`),
    index("notifications_task_idx").on(t.taskId),
    index("notifications_workspace_idx").on(t.workspaceId),
    index("notifications_actor_idx").on(t.actorId),
    index("notifications_comment_idx").on(t.commentId).where(sql`${t.commentId} IS NOT NULL`),
    uniqueIndex("notifications_due_soon_once_idx")
      .on(t.recipientId, t.taskId, t.dueDate)
      .where(sql`${t.type} = 'task_due_soon'`),
    check(
      "notifications_comment_types",
      sql`(${t.type} IN ('task_comment', 'mention')) = (${t.commentId} IS NOT NULL)`,
    ),
    check("notifications_due_date_type", sql`(${t.type} = 'task_due_soon') = (${t.dueDate} IS NOT NULL)`),
    index("notifications_review_idx").on(t.reviewId).where(sql`${t.reviewId} IS NOT NULL`),
    check(
      "notifications_review_types",
      sql`(${t.type}::text IN ('task_approved', 'task_rejected', 'task_reopened')) = (${t.reviewId} IS NOT NULL)`,
    ),
  ],
).enableRLS();

// One digest email per person per UTC day and its delivery state (migration
// 0023). Server-only: RLS on, no policies, no grants to API roles.
export const notificationDigests = pgTable(
  "notification_digests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    digestDate: date("digest_date").notNull(),
    status: text("status").$type<NotificationEmailStatus>().default("pending").notNull(),
    attempts: smallint("attempts").default(0).notNull(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("notification_digests_user_date_idx").on(t.userId, t.digestDate),
    index("notification_digests_pending_idx")
      .on(t.nextAttemptAt.asc().nullsFirst(), t.createdAt)
      .where(sql`${t.status} = 'pending'`),
    check("notification_digests_status", sql`${t.status} IN ('pending', 'sent', 'skipped', 'failed')`),
    check("notification_digests_attempts", sql`${t.attempts} BETWEEN 0 AND 10`),
    check("notification_digests_sent_at", sql`(${t.status} = 'sent') = (${t.sentAt} IS NOT NULL)`),
    check("notification_digests_last_error", sql`${t.lastError} IS NULL OR ${t.lastError} ~ '^[a-z0-9_]{1,64}$'`),
  ],
).enableRLS();

// ---------- Task attachments (migration 0008) ----------
// Files live in the private Storage bucket "task-attachments" at
// <workspace_id>/<task_id>/<id>. The database sets workspace_id, uploaded_by,
// object_path, uploaded_at and created_at (trigger private.prepare_attachment);
// uploaded_at stays NULL until private.finish_attachment confirms the file.

export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_MAX_PER_TASK = 20;
export const ATTACHMENT_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
  "text/plain",
  "text/csv",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
] as const;

export const taskAttachments = pgTable(
  "task_attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    // $defaultFn values only make these optional in TypeScript; the trigger
    // always replaces them.
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" })
      .$defaultFn(() => "00000000-0000-0000-0000-000000000000"),
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    objectPath: text("object_path").notNull().unique().$defaultFn(() => ""),
    fileName: text("file_name").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("task_attachments_task_idx").on(t.taskId, t.createdAt),
    index("task_attachments_workspace_idx").on(t.workspaceId),
    index("task_attachments_uploaded_by_idx").on(t.uploadedBy),
    index("task_attachments_pending_idx").on(t.createdAt).where(sql`${t.uploadedAt} IS NULL`),
    check("task_attachments_file_name_length", sql`char_length(${t.fileName}) BETWEEN 1 AND 255`),
    check("task_attachments_size", sql`${t.sizeBytes} BETWEEN 1 AND 10485760`),
    check(
      "task_attachments_content_type",
      sql.raw(`"content_type" IN (${ATTACHMENT_TYPES.map((x) => `'${x}'`).join(", ")})`),
    ),
  ],
).enableRLS();

// ---------- Checklists and labels (migration 0011) ----------
// Checklist items and task labels belong to a task and follow its edit rule
// (managers+, or the task's assignee/reporter); everyone in the workspace can
// see them. Labels are a per-workspace list managed by managers+. The
// database sets workspace, creator and completion details itself (triggers
// in 0011), caps counts under per-task / per-workspace locks, and the
// composite FK keeps a task's labels in the task's own workspace.

export { LABEL_COLORS } from "../lib/labels/colors";

export const taskChecklistItems = pgTable(
  "task_checklist_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    // Set by the database from the task (trigger), never by the caller.
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    position: integer("position").notNull().default(0),
    isDone: boolean("is_done").notNull().default(false),
    // Set by the database when is_done changes.
    completedAt: timestamp("completed_at", { withTimezone: true }),
    completedBy: uuid("completed_by").references(() => users.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    index("task_checklist_items_task_idx").on(t.taskId, t.position),
    index("task_checklist_items_workspace_idx").on(t.workspaceId),
    index("task_checklist_items_completed_by_idx").on(t.completedBy),
    index("task_checklist_items_created_by_idx").on(t.createdBy),
    check("task_checklist_items_body_length", sql`char_length(${t.body}) BETWEEN 1 AND 200`),
    check("task_checklist_items_done_consistent", sql`${t.isDone} = (${t.completedAt} IS NOT NULL)`),
  ],
).enableRLS();

export const labels = pgTable(
  "labels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color").notNull().default("gray"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    // Target of task_labels' same-workspace composite FK.
    unique("labels_id_workspace_id_unique").on(t.id, t.workspaceId),
    uniqueIndex("labels_workspace_name_idx").on(t.workspaceId, sql`lower(${t.name})`),
    index("labels_created_by_idx").on(t.createdBy),
    check("labels_name_length", sql`char_length(${t.name}) BETWEEN 1 AND 40`),
    check("labels_color", sql`${t.color} IN ('gray', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink')`),
  ],
).enableRLS();

export const taskLabels = pgTable(
  "task_labels",
  {
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    labelId: uuid("label_id").notNull(),
    // Set by the database from the task (trigger), never by the caller.
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.taskId, t.labelId] }),
    // The label must be in the task's workspace; deleting a label removes it from tasks.
    foreignKey({
      name: "task_labels_label_workspace_fk",
      columns: [t.labelId, t.workspaceId],
      foreignColumns: [labels.id, labels.workspaceId],
    }).onDelete("cascade"),
    index("task_labels_label_idx").on(t.labelId, t.workspaceId),
    index("task_labels_workspace_idx").on(t.workspaceId),
    index("task_labels_created_by_idx").on(t.createdBy),
  ],
).enableRLS();

// ---------- Activity history (migration 0009) ----------
// Append-only, written only by database triggers. No foreign keys to tasks,
// projects or users on purpose: entries outlive them (label is a snapshot).
// Deleting the workspace deletes its history (the only allowed delete).

export const activityLog = pgTable(
  "activity_log",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    taskId: uuid("task_id"),
    actorId: uuid("actor_id"),
    action: activityAction("action").notNull(),
    label: text("label").notNull(),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("activity_log_workspace_idx").on(t.workspaceId, t.createdAt.desc(), t.id.desc()),
    index("activity_log_project_idx").on(t.projectId, t.createdAt.desc(), t.id.desc()),
    index("activity_log_task_idx").on(t.taskId, t.createdAt.desc(), t.id.desc()).where(sql`${t.taskId} IS NOT NULL`),
    check("activity_log_task_actions", sql`(${t.action}::text LIKE 'project\\_%') = (${t.taskId} IS NULL)`),
  ],
).enableRLS();

// ---------- Platform (Super Admin) ----------
// No API grants and no policies (see migration 0003): only the database owner
// can read or write these. Super Admin is granted only via SQL.

export const platformAdmins = pgTable("platform_admins", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  grantedAt: timestamp("granted_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  grantedBy: text("granted_by").notNull(),
  note: text("note"),
}).enableRLS();

// Append-only (trigger in 0003). No foreign keys, so entries outlive the
// workspaces and users they mention.
export const adminAuditLog = pgTable(
  "admin_audit_log",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    actorId: uuid("actor_id").notNull(),
    actorEmail: text("actor_email").notNull(),
    action: text("action").notNull(),
    workspaceId: uuid("workspace_id"),
    targetUserId: uuid("target_user_id"),
    reason: text("reason"),
    details: jsonb("details").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("admin_audit_log_workspace_idx").on(t.workspaceId, t.createdAt.desc()),
    index("admin_audit_log_actor_idx").on(t.actorId, t.createdAt.desc()),
  ],
).enableRLS();

// ---------- Relations (for db.query.* with `with:`) ----------

export const usersRelations = relations(users, ({ many }) => ({
  memberships: many(workspaceMembers),
  ownedProjects: many(projects),
  assignedTasks: many(tasks, { relationName: "assignee" }),
  reportedTasks: many(tasks, { relationName: "reporter" }),
  comments: many(taskComments),
}));

export const workspacesRelations = relations(workspaces, ({ many }) => ({
  members: many(workspaceMembers),
  projects: many(projects),
}));

export const workspaceMembersRelations = relations(
  workspaceMembers,
  ({ one }) => ({
    workspace: one(workspaces, {
      fields: [workspaceMembers.workspaceId],
      references: [workspaces.id],
    }),
    user: one(users, {
      fields: [workspaceMembers.userId],
      references: [users.id],
    }),
  }),
);

export const projectsRelations = relations(projects, ({ one, many }) => ({
  workspace: one(workspaces, {
    fields: [projects.workspaceId],
    references: [workspaces.id],
  }),
  owner: one(users, { fields: [projects.ownerId], references: [users.id] }),
  tasks: many(tasks),
}));

export const tasksRelations = relations(tasks, ({ one, many }) => ({
  project: one(projects, {
    fields: [tasks.projectId],
    references: [projects.id],
  }),
  assignee: one(users, {
    fields: [tasks.assigneeId],
    references: [users.id],
    relationName: "assignee",
  }),
  reporter: one(users, {
    fields: [tasks.reporterId],
    references: [users.id],
    relationName: "reporter",
  }),
  comments: many(taskComments),
}));

export const taskCommentsRelations = relations(taskComments, ({ one }) => ({
  task: one(tasks, { fields: [taskComments.taskId], references: [tasks.id] }),
  author: one(users, {
    fields: [taskComments.authorId],
    references: [users.id],
  }),
}));

// ---------- Inferred types ----------

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Workspace = typeof workspaces.$inferSelect;
export type NewWorkspace = typeof workspaces.$inferInsert;
export type WorkspaceMember = typeof workspaceMembers.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type NewProject = typeof projects.$inferInsert;
export type Task = typeof tasks.$inferSelect;
export type NewTask = typeof tasks.$inferInsert;
export type TaskComment = typeof taskComments.$inferSelect;
export type NewTaskComment = typeof taskComments.$inferInsert;
export type Notification = typeof notifications.$inferSelect;
export type TaskAttachment = typeof taskAttachments.$inferSelect;
export type ActivityEntry = typeof activityLog.$inferSelect;
export type TaskReview = typeof taskReviews.$inferSelect;

// Pure attachment rules (no database, no framework), shared by the browser
// and the server, unit tested. The database (migration 0008) and the Storage
// bucket enforce the same limits independently.

import { hasRole, isSubmissionLocked, type Actor, type TaskStatusValue } from "@/lib/auth/permissions";

export const BUCKET = "task-attachments";
export const MAX_BYTES = 10 * 1024 * 1024;
export const MAX_PER_TASK = 20;
/** Unfinished uploads older than this are removed by the clean-up. */
export const PENDING_TTL_HOURS = 24;

// The type is decided by the file extension, not the browser's guess (Windows
// reports .csv as an Excel type, some browsers send nothing). The same value is
// sent to Storage on upload and checked against Storage's record on finish.
export const TYPE_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  txt: "text/plain",
  csv: "text/csv",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** For the file picker's `accept` attribute. */
export const ACCEPT = Object.keys(TYPE_BY_EXTENSION).map((e) => `.${e}`).join(",");
export const ALLOWED_LABEL = "PNG, JPG, GIF, WebP, PDF, TXT, CSV, DOCX, XLSX or PPTX";

/**
 * A safe display/download name: no folders, control characters or characters
 * that break Content-Disposition; trimmed; at most 255 characters keeping the
 * extension. Returns "" when nothing usable is left.
 */
export function cleanFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  let name = base.replace(/[\u0000-\u001f\u007f"<>|*?:]/g, "").replace(/\s+/g, " ").trim();
  name = name.replace(/^\.+/, "").trim();
  if (name.length > 255) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && name.length - dot <= 10 ? name.slice(dot) : "";
    name = name.slice(0, 255 - ext.length).trimEnd() + ext;
  }
  return name;
}

export function contentTypeFor(fileName: string): string | null {
  const dot = fileName.lastIndexOf(".");
  if (dot < 0) return null;
  return TYPE_BY_EXTENSION[fileName.slice(dot + 1).toLowerCase()] ?? null;
}

export type FileCheck = { ok: true; name: string; contentType: string } | { ok: false; error: string };

export function checkFile(file: { name: string; size: number }): FileCheck {
  const name = cleanFileName(file.name);
  if (!name) return { ok: false, error: "That file name can't be used. Rename the file and try again." };
  const contentType = contentTypeFor(name);
  if (!contentType) return { ok: false, error: `“${name}” isn't an allowed type. Use ${ALLOWED_LABEL}.` };
  if (!Number.isFinite(file.size) || file.size < 1) return { ok: false, error: `“${name}” is empty.` };
  if (file.size > MAX_BYTES) return { ok: false, error: `“${name}” is larger than 10 MB.` };
  return { ok: true, name, contentType };
}

/**
 * Add a file to a task: owners, admins and the task's assignee (migration
 * 0013), the assignee not while it's submitted for review (0024). Everyone
 * who can see the task can download its files.
 */
export function canAttach(actor: Actor, task: { assigneeId: string | null; status: TaskStatusValue }): boolean {
  return hasRole(actor, "admin") || (task.assigneeId !== null && task.assigneeId === actor.userId && !isSubmissionLocked(actor, task));
}

/** The uploader (not while the task is submitted for review), or admins and owners. */
export function canDeleteAttachment(actor: Actor, attachment: { uploadedBy: string | null }, task: { status: TaskStatusValue }): boolean {
  return hasRole(actor, "admin") || (attachment.uploadedBy === actor.userId && !isSubmissionLocked(actor, task));
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
}

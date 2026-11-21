// Pure wording for activity entries (no database, no framework), unit tested.
// Entries only ever contain ids, statuses, dates, titles and file names
// (migration 0009); people's names are looked up when shown.

import { PRIORITY_LABEL, STATUS_LABEL, type TaskPriority, type TaskStatus } from "@/lib/dashboard/logic";
import { PROJECT_STATUS_LABEL, type ProjectStatus } from "@/lib/projects/schemas";

export type ActivityAction =
  | "task_created"
  | "task_deleted"
  | "task_status_changed"
  | "task_assignee_changed"
  | "task_priority_changed"
  | "task_due_date_changed"
  | "task_title_changed"
  | "task_description_changed"
  | "comment_added"
  | "attachment_added"
  | "attachment_deleted"
  | "project_created"
  | "project_deleted"
  | "project_status_changed"
  | "project_owner_changed"
  | "project_due_date_changed"
  | "project_renamed"
  // Review decisions (migration 0015); details: { review, note? }.
  | "task_approved"
  | "task_rejected"
  | "task_reopened"
  // Phase 3 (migrations 0017/0018). Access: details { user }; department:
  // details { from, to } (ids) plus fromName/toName added when listed.
  | "project_access_granted"
  | "project_access_revoked"
  | "project_department_changed";

export type ActivityInput = {
  action: ActivityAction;
  label: string;
  details: Record<string, unknown>;
};

/**
 * Where the entry is shown. On a task's own timeline the task is implied
 * ("changed the status…"); elsewhere the label names it ("changed the status
 * of WEB-3 Homepage…").
 */
export type ActivityContext = "task" | "project" | "workspace";

const dateFmt = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function fmtDate(v: unknown): string | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  return dateFmt.format(new Date(`${v}T00:00:00Z`));
}

const str = (v: unknown) => (typeof v === "string" ? v : null);

/** A review note as ': “…”', shortened for one line. */
function quote(v: unknown): string {
  const s = str(v)?.replace(/\s+/g, " ").trim();
  if (!s) return "";
  return `: “${s.length > 140 ? `${s.slice(0, 139)}…` : s}”`;
}

/** People referenced in an entry's details (assignee/owner changes), for name lookup. */
export function referencedUserIds(e: ActivityInput): string[] {
  if (e.action === "project_access_granted" || e.action === "project_access_revoked") {
    return typeof e.details.user === "string" ? [e.details.user] : [];
  }
  if (e.action !== "task_assignee_changed" && e.action !== "project_owner_changed" && e.action !== "task_created") return [];
  const ids = [e.details.from, e.details.to, e.details.assignee].filter((v): v is string => typeof v === "string");
  return [...new Set(ids)];
}

/**
 * One sentence after the actor's name, e.g. "changed the status of WEB-3
 * Homepage from To do to In progress".
 */
export function describeActivity(e: ActivityInput, names: Map<string, string>, context: ActivityContext): string {
  const d = e.details;
  const person = (v: unknown, none: string) => {
    const id = str(v);
    return id ? (names.get(id) ?? "a former member") : none;
  };
  // "of WEB-3 Homepage" / "on WEB-3 Homepage", omitted on the task's own page.
  const of = (word: string) => (context === "task" && e.action !== "project_created" ? "" : ` ${word} ${e.label}`);
  const change = (from: string | null, to: string | null) =>
    from && to ? ` from ${from} to ${to}` : to ? ` to ${to}` : from ? ` (was ${from})` : "";

  switch (e.action) {
    case "task_created": {
      const base = context === "task" ? "created this task" : `created ${e.label}`;
      const assignee = str(d.assignee);
      return assignee ? `${base}, assigned to ${person(assignee, "")}` : base;
    }
    case "task_deleted":
      return `deleted ${e.label}`;
    case "task_status_changed":
      if (d.to === "in_review" && d.from !== "in_review") return `submitted${context === "task" ? " this task" : ` ${e.label}`} for review`;
      return `changed the status${of("of")}${change(STATUS_LABEL[d.from as TaskStatus] ?? null, STATUS_LABEL[d.to as TaskStatus] ?? null)}`;
    case "task_assignee_changed": {
      const to = str(d.to);
      if (!to) return `unassigned${context === "task" ? " this task" : ` ${e.label}`} (was ${person(d.from, "nobody")})`;
      return `assigned${context === "task" ? " this task" : ` ${e.label}`} to ${person(to, "")}${str(d.from) ? ` (was ${person(d.from, "")})` : ""}`;
    }
    case "task_priority_changed":
      return `changed the priority${of("of")}${change(PRIORITY_LABEL[d.from as TaskPriority] ?? null, PRIORITY_LABEL[d.to as TaskPriority] ?? null)}`;
    case "task_due_date_changed": {
      const to = fmtDate(d.to);
      return to ? `set the due date${of("of")} to ${to}${fmtDate(d.from) ? ` (was ${fmtDate(d.from)})` : ""}` : `removed the due date${of("from")}`;
    }
    case "task_title_changed":
      return `renamed ${context === "task" ? "this task" : "a task"} from “${str(d.from) ?? ""}” to “${str(d.to) ?? ""}”`;
    case "task_description_changed":
      return `edited the description${of("of")}`;
    case "comment_added":
      return `commented${of("on")}`;
    case "attachment_added":
      return `attached ${str(d.file_name) ?? "a file"}${of("to")}`;
    case "attachment_deleted":
      return `removed the file ${str(d.file_name) ?? ""}${of("from")}`.replace("file  ", "file ");
    case "task_approved":
      return `approved${context === "task" ? " this task" : ` ${e.label}`}${quote(d.note)}`;
    case "task_rejected":
      return `requested changes${of("on")}${quote(d.note)}`;
    case "task_reopened":
      return `reopened${context === "task" ? " this task" : ` ${e.label}`}${quote(d.note)}`;
    case "project_created":
      return context === "project" ? "created this project" : `created the project ${e.label}`;
    case "project_deleted":
      return `deleted the project ${e.label}`;
    case "project_status_changed": {
      const lbl = (v: unknown) => PROJECT_STATUS_LABEL[v as ProjectStatus] ?? null;
      return `changed the project status${context === "project" ? "" : ` of ${e.label}`}${change(lbl(d.from), lbl(d.to))}`;
    }
    case "project_owner_changed": {
      const target = context === "project" ? "the project owner" : `the owner of ${e.label}`;
      return str(d.to) ? `made ${person(d.to, "")} ${target}` : `removed ${target} (was ${person(d.from, "nobody")})`;
    }
    case "project_due_date_changed": {
      const to = fmtDate(d.to);
      const target = context === "project" ? "the project due date" : `the due date of ${e.label}`;
      return to ? `set ${target} to ${to}` : `removed ${target}`;
    }
    case "project_access_granted":
      return `gave ${person(d.user, "a former member")} access to ${context === "project" ? "this project" : `the project ${e.label}`}`;
    case "project_access_revoked":
      return `removed ${person(d.user, "a former member")}'s access to ${context === "project" ? "this project" : `the project ${e.label}`}`;
    case "project_department_changed": {
      const target = context === "project" ? "this project" : `the project ${e.label}`;
      const to = str(d.toName);
      const from = str(d.fromName);
      return to ? `moved ${target} to ${to}${from ? ` (was ${from})` : ""}` : `removed ${target} from ${from ?? "its department"}`;
    }
    case "project_renamed":
      return `renamed the project from “${str(d.from) ?? ""}” to “${str(d.to) ?? ""}”`;
  }
}

/** Opaque keyset cursor: the entry's exact database timestamp and id. */
export function encodeCursor(createdAtText: string, id: number): string {
  return `${createdAtText}~${id}`;
}

export function decodeCursor(cursor: string | null | undefined): { at: string; id: number } | null {
  if (!cursor) return null;
  const i = cursor.lastIndexOf("~");
  if (i < 1) return null;
  const at = cursor.slice(0, i);
  const id = Number(cursor.slice(i + 1));
  // Postgres timestamptz text, e.g. "2026-11-19 10:15:03.123456+00".
  if (!Number.isSafeInteger(id) || id < 1 || !/^\d{4}-\d{2}-\d{2}[ T][\d:.]+([+-]\d{2}(:?\d{2})?|Z)$/.test(at)) return null;
  return { at, id };
}

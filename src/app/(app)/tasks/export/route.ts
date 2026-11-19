import { NextResponse } from "next/server";

import { withRls } from "@/db/rls";
import { isAdmin } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { PRIORITY_LABEL, STATUS_LABEL, todayIso } from "@/lib/dashboard/logic";
import { exportFileName, toCsv } from "@/lib/export/csv";
import { csvResponse } from "@/lib/export/respond";
import { exportTasks } from "@/lib/tasks/queries";

// Admins and owners: every task in the workspace as CSV (runs under RLS too).
export async function GET() {
  const { user, actor, workspace } = await requireActiveWorkspace();
  if (!isAdmin(actor)) return NextResponse.json({ error: "Only admins and owners can export tasks." }, { status: 403 });
  const rows = await withRls(user, (tx) => exportTasks(tx, workspace.id));
  const csv = toCsv(
    ["Task", "Title", "Project", "Status", "Priority", "Assignee", "Reporter", "Due date", "Created (UTC)", "Completed (UTC)", "Labels", "Checklist"],
    rows.map((r) => [
      r.key,
      r.title,
      r.project,
      STATUS_LABEL[r.status],
      PRIORITY_LABEL[r.priority],
      r.assignee,
      r.reporter,
      r.dueDate,
      r.createdAt,
      r.completedAt,
      r.labels,
      r.checklist,
    ]),
  );
  return csvResponse(csv, exportFileName("tasks", workspace.slug, todayIso()));
}

import { NextResponse } from "next/server";

import { ROLE_LABEL } from "@/components/app/nav";
import { withRls } from "@/db/rls";
import { isAdmin } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { todayIso } from "@/lib/dashboard/logic";
import { exportFileName, toCsv } from "@/lib/export/csv";
import { csvResponse } from "@/lib/export/respond";
import { exportMembers } from "@/lib/people/queries";

// Admins and owners: the member directory (including suspended members) as CSV.
export async function GET() {
  const { user, actor, workspace } = await requireActiveWorkspace();
  if (!isAdmin(actor)) return NextResponse.json({ error: "Only admins and owners can export people." }, { status: 403 });
  const rows = await withRls(user, (tx) => exportMembers(tx, workspace.id));
  const csv = toCsv(
    ["Name", "Email", "Role", "Status", "Department", "Job title", "Joined (UTC)"],
    rows.map((r) => [r.name, r.email, ROLE_LABEL[r.role], r.status === "active" ? "Active" : "Suspended", r.departmentName, r.jobTitle, r.joinedAt]),
  );
  return csvResponse(csv, exportFileName("people", workspace.slug, todayIso()));
}

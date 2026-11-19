import { NextResponse, type NextRequest } from "next/server";

import { ROLE_LABEL } from "@/components/app/nav";
import { withRls } from "@/db/rls";
import { canExportReports } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { todayIso } from "@/lib/dashboard/logic";
import { exportFileName, toCsv } from "@/lib/export/csv";
import { csvResponse } from "@/lib/export/respond";
import { WORKLOAD_CSV_HEADERS, parseReportQuery, periodStart, workloadCsvRows } from "@/lib/reports/logic";
import { getWorkloadReport } from "@/lib/reports/queries";

// Admins and owners: the workload table from /reports as CSV, with the same
// filters (project, department, period). Same rules as the other exports:
// role checked here, data read under RLS, formula-safe cells, never cached.
export async function GET(request: NextRequest) {
  const { user, actor, workspace } = await requireActiveWorkspace();
  if (!canExportReports(actor)) {
    return NextResponse.json({ error: "Only admins and owners can export reports." }, { status: 403 });
  }
  const q = parseReportQuery(Object.fromEntries(request.nextUrl.searchParams));
  const today = todayIso();
  const rows = await withRls(user, (tx) => getWorkloadReport(tx, workspace.id, today, periodStart(today, q.period), q));
  const csv = toCsv(WORKLOAD_CSV_HEADERS, workloadCsvRows(rows, ROLE_LABEL));
  return csvResponse(csv, exportFileName("workload", workspace.slug, today));
}

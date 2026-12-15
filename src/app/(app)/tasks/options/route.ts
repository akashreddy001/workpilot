import { NextResponse } from "next/server";

import { withRls } from "@/db/rls";
import { getSessionUser } from "@/lib/auth/dal";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { listCreateOptions } from "@/lib/tasks/create-options";

// The projects and people offered when creating a task, read when the dialog opens.
export async function GET() {
  if (!(await getSessionUser())) return NextResponse.json({ error: "signed_out" }, { status: 401 });
  const { user, actor, workspace } = await requireActiveWorkspace();
  const options = await withRls(user, (tx) => listCreateOptions(tx, actor, workspace.id));
  return NextResponse.json(options, { headers: { "Cache-Control": "private, no-store" } });
}

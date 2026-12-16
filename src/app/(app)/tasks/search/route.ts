import { NextResponse, type NextRequest } from "next/server";

import { withRls } from "@/db/rls";
import { getSessionUser } from "@/lib/auth/dal";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { search } from "@/lib/search/queries";

// Search as you type (Ctrl+K).
export async function GET(request: NextRequest) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "signed_out" }, { status: 401 });
  const { user, workspace } = await requireActiveWorkspace();
  const results = await withRls(user, (tx) => search(tx, workspace.id, request.nextUrl.searchParams.get("q") ?? ""));
  return NextResponse.json(results, { headers: { "Cache-Control": "private, no-store" } });
}

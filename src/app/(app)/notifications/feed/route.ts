import { NextResponse } from "next/server";

import { withRls } from "@/db/rls";
import { getSessionUser } from "@/lib/auth/dal";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { countUnread, syncDueSoon } from "@/lib/notifications/queries";

// The unread count on the Inbox tab.
// A GET route rather than a Server Action, because actions from one page run
// one at a time and a background refresh would delay the user's own clicks.
export async function GET() {
  if (!(await getSessionUser())) return NextResponse.json({ error: "signed_out" }, { status: 401 });
  const { user, workspace } = await requireActiveWorkspace();
  await syncDueSoon(user.id, workspace.id);
  const unread = await withRls(user, (tx) => countUnread(tx, user.id, workspace.id));
  return NextResponse.json({ unread }, { headers: { "Cache-Control": "private, no-store" } });
}

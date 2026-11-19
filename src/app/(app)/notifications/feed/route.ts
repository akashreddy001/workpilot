import { NextResponse, type NextRequest } from "next/server";

import { withRls } from "@/db/rls";
import { getSessionUser } from "@/lib/auth/dal";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { countUnread, listNotifications, syncDueSoon } from "@/lib/notifications/queries";

// The bell's data: unread count, plus the latest few with ?items=1.
// A GET route rather than a Server Action, because actions from one page run
// one at a time and a background refresh would delay the user's own clicks.
export async function GET(req: NextRequest) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "signed_out" }, { status: 401 });
  const { user, workspace } = await requireActiveWorkspace();
  const withItems = req.nextUrl.searchParams.get("items") === "1";
  await syncDueSoon(user.id, workspace.id);
  const data = await withRls(user, async (tx) => {
    const [unread, items] = await Promise.all([
      countUnread(tx, user.id, workspace.id),
      withItems ? listNotifications(tx, user.id, workspace.id, { limit: 8 }) : Promise.resolve([]),
    ]);
    return { unread, items };
  });
  return NextResponse.json(data, { headers: { "Cache-Control": "private, no-store" } });
}

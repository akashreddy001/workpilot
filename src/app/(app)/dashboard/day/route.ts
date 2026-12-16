import { NextResponse, type NextRequest } from "next/server";

import { withRls } from "@/db/rls";
import { getSessionUser } from "@/lib/auth/dal";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { todayIso } from "@/lib/dashboard/logic";
import { dayGroups, isIsoDay } from "@/lib/dashboard/today";
import { listByDay } from "@/lib/dashboard/today-queries";

// One day of the Today calendar. A GET route rather than a Server Action,
// because actions run one at a time and would delay the person's own clicks.
export async function GET(req: NextRequest) {
  const day = req.nextUrl.searchParams.get("day");
  if (!isIsoDay(day)) return NextResponse.json({ error: "bad_day" }, { status: 400 });
  if (!(await getSessionUser())) return NextResponse.json({ error: "signed_out" }, { status: 401 });
  const { user, actor, workspace } = await requireActiveWorkspace();
  const { tasks, total } = await withRls(user, (tx) => listByDay(tx, workspace.id, day, actor.role === "member" ? user.id : null));
  return NextResponse.json({ groups: dayGroups(tasks, day, todayIso()), more: total - tasks.length }, { headers: { "Cache-Control": "private, no-store" } });
}

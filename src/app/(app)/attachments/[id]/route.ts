import { notFound, redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { withRls } from "@/db/rls";
import { downloadUrl } from "@/lib/attachments/attachments";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { createClient } from "@/lib/supabase/server";

// Download: checks the caller can see the attachment (RLS), then redirects to
// a 60-second signed Storage URL that downloads under the original name.
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) notFound();
  const { user, workspace } = await requireActiveWorkspace();
  const supabase = await createClient();
  const url = await withRls(user, (tx) => downloadUrl(tx, supabase, workspace.id, id));
  if (!url) notFound();
  redirect(url);
}

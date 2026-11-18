import { NextResponse, type NextRequest } from "next/server";

import { getSessionState } from "@/lib/auth/dal";
import { createClient } from "@/lib/supabase/server";

// Clears the cookies of a session that is no longer valid (revoked, user
// deleted or banned), then goes to sign-in. A GET that signs people out could
// be triggered by another site, so a still-live session is left alone.
export async function GET(request: NextRequest) {
  const state = await getSessionState();
  const target = request.nextUrl.clone();
  target.search = "";

  if (state.status === "signed_in") {
    target.pathname = "/dashboard";
    return NextResponse.redirect(target);
  }
  if (state.status === "revoked") {
    const supabase = await createClient();
    // Local scope: just drop this browser's cookies (the session is gone server-side).
    await supabase.auth.signOut({ scope: "local" });
  }
  target.pathname = "/login";
  target.searchParams.set("notice", "session-ended");
  return NextResponse.redirect(target);
}

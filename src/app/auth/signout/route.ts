import { NextResponse } from "next/server";

import { getSessionState } from "@/lib/auth/dal";
import { createClient } from "@/lib/supabase/server";

// Redirect with a path alone: behind a proxy the request's own origin is the
// internal address (on Railway https://localhost:8080), not the public site.
function redirectTo(path: string) {
  return new NextResponse(null, { status: 307, headers: { Location: path } });
}

// Clears the cookies of a session that is no longer valid (revoked, user
// deleted or banned), then goes to sign-in. A GET that signs people out could
// be triggered by another site, so a still-live session is left alone.
export async function GET() {
  const state = await getSessionState();

  if (state.status === "signed_in") {
    return redirectTo("/dashboard");
  }
  if (state.status === "revoked") {
    const supabase = await createClient();
    // Local scope: just drop this browser's cookies (the session is gone server-side).
    await supabase.auth.signOut({ scope: "local" });
  }
  return redirectTo("/login?notice=session-ended");
}

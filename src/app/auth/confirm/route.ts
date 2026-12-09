import { NextResponse, type NextRequest } from "next/server";

import { resolveEmailLink } from "@/lib/auth/email-links";
import { createClient } from "@/lib/supabase/server";

// Landing point for links in Supabase auth emails (sign-up confirmation and
// password reset). The rules (allowed link types, safe `next`, reset always
// going to the new-password form) live in src/lib/auth/email-links.ts.
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const result = await resolveEmailLink(request.nextUrl.searchParams, supabase.auth);

  // result.path is a same-site path (safeNext). Redirect with the path alone:
  // behind a proxy request.nextUrl.origin is the internal address (on Railway
  // https://localhost:8080), so the browser must resolve it against the public
  // URL it is on. NextResponse.redirect only accepts absolute URLs.
  const target = result.ok ? result.path : `/auth/error?reason=${result.reason}`;
  return new NextResponse(null, { status: 307, headers: { Location: target } });
}

import { NextResponse, type NextRequest } from "next/server";

import { resolveEmailLink } from "@/lib/auth/email-links";
import { createClient } from "@/lib/supabase/server";

// Landing point for links in Supabase auth emails (sign-up confirmation and
// password reset). The rules (allowed link types, safe `next`, reset always
// going to the new-password form) live in src/lib/auth/email-links.ts.
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const result = await resolveEmailLink(request.nextUrl.searchParams, supabase.auth);

  // result.path is a same-site path (safeNext), so resolving it against this
  // site's origin can't leave the site; query and fragment are kept as written.
  const target = result.ok
    ? new URL(result.path, request.nextUrl.origin)
    : new URL(`/auth/error?reason=${result.reason}`, request.nextUrl.origin);
  return NextResponse.redirect(target);
}

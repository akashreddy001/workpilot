import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

import { getSupabaseEnv } from "./env";

// Signed-out visitors are sent to /login before the page even starts. Every
// page and action still checks the user itself; this is just the fast path.
const PROTECTED_PREFIXES = [
  "/dashboard", "/onboarding", "/suspended", "/account", "/reset-password",
  "/tasks", "/projects", "/people", "/settings", "/notifications", "/attachments",
  "/activity", "/my-week", "/admin", "/reports", "/labels",
];
const AUTH_PAGES = ["/login", "/signup", "/forgot-password", "/resend-confirmation"];

function matches(path: string, prefixes: string[]) {
  return prefixes.some((p) => path === p || path.startsWith(`${p}/`));
}

// Refreshes the Supabase session cookie on every request and does an
// optimistic redirect for protected and auth-only pages. Pages still verify
// the user themselves (see src/lib/auth/dal.ts).
export async function updateSession(request: NextRequest) {
  const { url, publishableKey } = getSupabaseEnv();
  let response = NextResponse.next({ request });

  const supabase = createServerClient(url, publishableKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
        // Cache headers that stop CDNs from caching a response with auth cookies.
        for (const [key, value] of Object.entries(headers)) {
          response.headers.set(key, value);
        }
      },
    },
  });

  // Do not run code between createServerClient and getClaims(): getClaims()
  // validates the JWT and triggers the token refresh written by setAll.
  const { data } = await supabase.auth.getClaims();
  const isSignedIn = Boolean(data?.claims?.sub);
  const path = request.nextUrl.pathname;

  const redirectTo = (pathname: string, keepNext = false) => {
    const target = request.nextUrl.clone();
    target.pathname = pathname;
    target.search = "";
    if (keepNext) target.searchParams.set("next", path);
    const redirect = NextResponse.redirect(target);
    // Carry over any refreshed session cookies.
    for (const cookie of response.cookies.getAll()) {
      redirect.cookies.set(cookie);
    }
    return redirect;
  };

  if (!isSignedIn && matches(path, PROTECTED_PREFIXES)) {
    return redirectTo("/login", true);
  }
  if (isSignedIn && matches(path, AUTH_PAGES)) {
    return redirectTo("/dashboard");
  }

  return response;
}

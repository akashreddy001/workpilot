// Security headers for every response (pure, unit tested; used by next.config.ts).
//
// Content Security Policy without nonces: WorkPilot uses partial prerendering
// (cacheComponents), so page shells are built ahead of time and can't carry a
// per-request nonce. Next.js documents this setup as "Without Nonces", which
// needs 'unsafe-inline' for Next's own inline bootstrap scripts. Everything
// else is locked down: no third-party scripts, no plugins, no framing by
// other sites, forms only post back to WorkPilot, and network requests only
// go to WorkPilot and its Supabase project (Storage uploads from the browser).
// The app renders no raw HTML (no dangerouslySetInnerHTML), so React's
// escaping remains the main defence against injected markup.

export type SecurityHeaderOptions = { isDev: boolean; supabaseUrl: string | undefined };

function supabaseOrigins(url: string | undefined): string[] {
  if (!url) return [];
  try {
    const u = new URL(url);
    return [u.origin, `wss://${u.host}`];
  } catch {
    return [];
  }
}

export function contentSecurityPolicy({ isDev, supabaseUrl }: SecurityHeaderOptions): string {
  const supabase = supabaseOrigins(supabaseUrl);
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // Dev needs eval for React's debugging tools and fast refresh.
    "script-src": ["'self'", "'unsafe-inline'", ...(isDev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "blob:", "data:"],
    "font-src": ["'self'"],
    "connect-src": ["'self'", ...supabase, ...(isDev ? ["ws:"] : [])],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
    "frame-src": ["'none'"],
    "worker-src": ["'self'", "blob:"],
    "manifest-src": ["'self'"],
  };
  const parts = Object.entries(directives).map(([k, v]) => `${k} ${v.join(" ")}`);
  // Only in production: on http://localhost this would break local development.
  if (!isDev) parts.push("upgrade-insecure-requests");
  return parts.join("; ");
}

export function securityHeaders(opts: SecurityHeaderOptions): { key: string; value: string }[] {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(opts) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    // HTTPS only once deployed (a year, including subdomains). Not on localhost.
    ...(opts.isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]),
  ];
}

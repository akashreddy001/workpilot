// Server error logging (pure helpers, unit tested). D3 (error monitoring) is
// "logs only" for now: one JSON line per error on the server's stderr, which
// any host (Vercel, Docker, ...) collects. Nothing sensitive goes in: no query
// strings (sign-in and reset links carry one-time tokens there), no headers or
// cookies, no request bodies, and error messages are cut short.

export type ErrorLogInput = {
  error: unknown;
  path: string;
  method: string;
  routePath?: string;
  routeType?: string;
};

/** Path without the query string or fragment. */
export function stripQuery(path: string): string {
  return path.split(/[?#]/)[0] || "/";
}

export function errorLogLine({ error, path, method, routePath, routeType }: ErrorLogInput, now = new Date()): string {
  const err = error as { name?: unknown; message?: unknown; digest?: unknown } | null;
  const message = typeof err?.message === "string" ? err.message : String(error);
  return JSON.stringify({
    level: "error",
    time: now.toISOString(),
    event: "request_error",
    method,
    path: stripQuery(path),
    route: routePath,
    routeType,
    name: typeof err?.name === "string" ? err.name : undefined,
    digest: typeof err?.digest === "string" ? err.digest : undefined,
    // Long enough to identify the problem; short enough not to dump data.
    message: message.replace(/\s+/g, " ").slice(0, 300),
  });
}

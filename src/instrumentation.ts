import type { Instrumentation } from "next";

import { errorLogLine } from "@/lib/security/log";

// Called once when a server starts. The hourly job (due-date reminders and
// the email queue) runs only on the Node.js server, in production.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startScheduler } = await import("@/lib/notifications/scheduler");
    startScheduler();
  }
}

// Every server error (pages, route handlers, Server Actions, proxy) as one
// JSON log line. See src/lib/security/log.ts for what is and isn't logged.
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  // Redirects and "not found" are control flow, not errors.
  const digest = (error as { digest?: unknown } | null)?.digest;
  if (typeof digest === "string" && (digest.startsWith("NEXT_REDIRECT") || digest.startsWith("NEXT_HTTP_ERROR_FALLBACK"))) return;
  console.error(
    errorLogLine({ error, path: request.path, method: request.method, routePath: context.routePath, routeType: context.routeType }),
  );
};

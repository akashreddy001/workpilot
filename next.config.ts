import { existsSync } from "node:fs";
import path from "node:path";

import type { NextConfig } from "next";

import { securityHeaders } from "./src/lib/security/headers";

// Next.js automatically loads `.env.production.local` for `next build` and
// `next start`, over `.env.local`. Production credentials in that file would
// make a local build (and the e2e suite) talk to the production project.
// They belong in `.env.prod.local` (used explicitly with --env-file) and in
// Railway's variables, never in this file.
if (existsSync(path.join(process.cwd(), ".env.production.local"))) {
  throw new Error(
    "Found .env.production.local: Next.js would load it automatically and point this build at production. Rename it to .env.prod.local.",
  );
}

const nextConfig: NextConfig = {
  // Version-skew protection on redeploys (Phase 5): a page left open from the
  // previous deployment does a full reload on its next navigation instead of
  // mixing old and new code. Railway sets the commit SHA at build time; unset
  // locally and in tests, where it changes nothing. Pair it with a fixed
  // NEXT_SERVER_ACTIONS_ENCRYPTION_KEY on Railway (runbook, section 1).
  deploymentId: process.env.RAILWAY_GIT_COMMIT_SHA || undefined,
  cacheComponents: true,
  partialPrefetching: true,
  // Keep a visited page in the browser for 30 seconds, so switching back to it
  // is instant. Every action that changes something, and a changed unread count
  // (useUnreadCount), clears them all.
  experimental: { staleTimes: { dynamic: 30 } },
  // Don't advertise the framework in every response.
  poweredByHeader: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders({
          isDev: process.env.NODE_ENV === "development",
          supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
        }),
      },
    ];
  },
};

export default nextConfig;

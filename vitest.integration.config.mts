import { fileURLToPath } from "node:url";

import { config } from "dotenv";
import { defineConfig } from "vitest/config";

// Integration tests talk to the real Supabase database from .env.local.
// They create their own fixture rows and delete them afterwards.
config({ path: ".env.local", quiet: true });
// One pooled connection: every query reuses the same connection, so the
// "no leak after withRls" tests check the exact connection withRls used.
process.env.DB_POOL_MAX = "1";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // `server-only` throws outside Next's server runtime; tests are server-side.
      "server-only": fileURLToPath(new URL("./src/test/empty.ts", import.meta.url)),
    },
  },
  test: {
    include: ["src/**/*.integration.test.ts"],
    environment: "node",
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});

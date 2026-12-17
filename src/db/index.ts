import "server-only";

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "./schema";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Copy .env.example to .env.local and add your Supabase connection string.",
  );
}

// Reuse one connection pool across hot reloads in development.
const globalForDb = globalThis as unknown as {
  pgClient?: ReturnType<typeof postgres>;
};

// Pool size: postgres.js default (10) unless DB_POOL_MAX is set. Integration
// tests use 1 so each query provably reuses the previous connection.
const poolMax = Number(process.env.DB_POOL_MAX) || 10;

// Supabase's transaction pooler (port 6543):
// - doesn't support prepared statements -> prepare: false
// - hangs when postgres.js PIPELINES several queries on one connection outside
//   a transaction (found in Phase 2 stage 4: three parallel SELECTs on one
//   connection never returned). max_pipeline: 1 keeps one query in flight per
//   connection; extra queries wait for a free connection instead.
//   Regression test: src/db/pooler.integration.test.ts
const client =
  globalForDb.pgClient ??
  postgres(connectionString, { prepare: false, max: poolMax, max_pipeline: 1 });

if (process.env.NODE_ENV !== "production") {
  globalForDb.pgClient = client;
}

// PostgreSQL's "unknown" type: the server works out the real one from the query.
const UNKNOWN = 705;

/**
 * One round trip per query instead of two. Without prepared statements the
 * driver first asks the server what type each text value is, waits, and only
 * then runs the query. Marking them as "unknown" leaves that to the server, as
 * for a quoted literal in SQL. Values are still sent separately from the SQL,
 * so nothing changes about injection safety.
 */
function oneTrip<T extends object>(target: T): T {
  return new Proxy(target, {
    get(t, key) {
      const value = Reflect.get(t, key) as (...args: unknown[]) => unknown;
      if (key === "unsafe") {
        return (query: string, params?: unknown[], options?: unknown) =>
          value(query, params?.map((v) => (typeof v === "string" || typeof v === "boolean" ? client.typed(String(v) as never, UNKNOWN) : v)), options);
      }
      if (key === "begin" || key === "savepoint") {
        return (...args: unknown[]) => {
          const run = args.pop() as (tx: object) => unknown;
          return value(...args, (tx: object) => run(oneTrip(tx)));
        };
      }
      return value;
    },
  });
}

export const db = drizzle(oneTrip(client), { schema });

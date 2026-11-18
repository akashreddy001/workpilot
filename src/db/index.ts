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

// Supabase's transaction pooler (port 6543) does not support prepared statements.
const client =
  globalForDb.pgClient ?? postgres(connectionString, { prepare: false, max: poolMax });

if (process.env.NODE_ENV !== "production") {
  globalForDb.pgClient = client;
}

export const db = drizzle(client, { schema });

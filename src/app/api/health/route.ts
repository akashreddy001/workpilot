import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";

import { db } from "@/db";

// Uptime check for a host or monitor: is the app up and can it reach the
// database? Public on purpose, so it says nothing else (no versions, no
// counts, no error details). 200 when healthy, 503 when the database is down.
export async function GET() {
  const started = Date.now();
  let database: "ok" | "unavailable" = "ok";
  try {
    await Promise.race([
      db.execute(sql`select 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 3000)),
    ]);
  } catch {
    database = "unavailable";
  }
  const ok = database === "ok";
  return NextResponse.json(
    { status: ok ? "ok" : "degraded", database, responseMs: Date.now() - started },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}

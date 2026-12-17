import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { db } from "./index";

// Regression: Supabase's transaction pooler hung when postgres.js pipelined
// several queries on one connection outside a transaction. The integration
// pool has ONE connection, so these parallel queries all share it; with
// max_pipeline: 1 they queue instead of pipelining and must all complete.
describe("database client on the transaction pooler", () => {
  it("parallel queries outside a transaction don't hang", async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => db.execute<{ n: number }>(sql`select ${i}::int as n`)),
    );
    expect(results.map((r) => Number(r[0].n))).toEqual(Array.from({ length: 12 }, (_, i) => i));
  }, 20_000);

  it("parallel transactions with parallel queries inside don't hang", async () => {
    const out = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        db.transaction(async (tx) => {
          const [a, b] = await Promise.all([
            tx.execute<{ n: number }>(sql`select ${i}::int as n`),
            tx.execute<{ n: number }>(sql`select ${i + 100}::int as n`),
          ]);
          return Number(a[0].n) + Number(b[0].n);
        }),
      ),
    );
    expect(out).toEqual([100, 102, 104, 106]);
  }, 20_000);

  // src/db/index.ts leaves the types of text and true/false values to the server.
  it("values arrive as the type the query needs", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const odd = `it's "quoted" \\ ; -- é 🎉`;
    const [row] = await db.execute<Record<string, unknown>>(sql`
      select ${id}::uuid as id, ${odd}::text as text, ${"2026-12-16"}::date::text as day, ${JSON.stringify({ a: [1, odd] })}::jsonb->'a'->>1 as json,
        ${true}::boolean as yes, ${false}::boolean as no, not ${true} as bare, ${null}::text as nothing, ${7}::int as number, ${"a"} = any(${"{a,b}"}::text[]) as list`);
    expect(row).toMatchObject({ id, text: odd, day: "2026-12-16", json: odd, yes: true, no: false, bare: false, nothing: null, number: 7, list: true });
  });
});

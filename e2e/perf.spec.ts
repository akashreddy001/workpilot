import { existsSync, readFileSync } from "node:fs";

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Load test (Stage 12). Runs only when scripts/db/seed-load.mjs has created a
// load-test workspace (it writes node_modules/.cache/load-test.json, never
// committed). Times each page's full server render (the complete streamed
// HTML) on the production build, as the load-test owner and an employee, and
// then 20 requests at once.
//
//   node scripts/db/seed-load.mjs && npx playwright test e2e/perf.spec.ts
//   node scripts/db/seed-load.mjs --cleanup

const FILE = "node_modules/.cache/load-test.json";
type Load = { password: string; owner: { email: string }; employee: { email: string }; manager?: { email: string }; taskId: string };
const load = (): Load | null => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : null);

test.skip(!load(), "no load-test data (run scripts/db/seed-load.mjs)");
test.setTimeout(600_000);

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 30_000 });
}

async function time(request: APIRequestContext, path: string): Promise<{ ms: number; status: number; bytes: number }> {
  const t0 = performance.now();
  const res = await request.get(path, { maxRedirects: 0 });
  const body = await res.body();
  return { ms: Math.round(performance.now() - t0), status: res.status(), bytes: body.length };
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((xs.length * p) / 100))];

const ownerPages = (l: Load) => [
  "/dashboard", "/my-week", "/tasks", "/tasks?view=all", "/tasks?view=all&status=all&page=50",
  "/tasks?view=all&layout=board", "/tasks?view=all&priority=urgent", `/tasks/${l.taskId}`,
  "/projects", "/people", "/people?q=person", "/labels", "/notifications", "/activity",
  "/reports", "/reports?period=26w", "/tasks/export", "/reports/export?period=26w", "/people/export",
];
const employeePages = ["/dashboard", "/my-week", "/tasks", "/tasks?view=all&layout=board", "/projects", "/notifications"];
// Phase 4.2: managers see their department (and a granted project).
const managerPages = ["/dashboard", "/my-week", "/tasks?view=all", "/tasks?view=all&layout=board", "/projects", "/people", "/activity", "/reports", "/notifications"];

for (const role of ["owner", "manager", "employee"] as const) {
  test(`page timings as the ${role}`, async ({ page }) => {
    const l = load()!;
    const who = l[role];
    test.skip(!who, `no ${role} in the load-test data (re-run scripts/db/seed-load.mjs)`);
    await signIn(page, who!.email, l.password);
    const paths = role === "owner" ? ownerPages(l) : role === "manager" ? managerPages : employeePages;
    const rows: string[] = [];
    for (const path of paths) {
      await time(page.request, path); // warm-up (compiles nothing in production, but primes connections)
      const runs = [await time(page.request, path), await time(page.request, path), await time(page.request, path)];
      expect(runs.every((r) => r.status === 200), `${path} status ${runs.map((r) => r.status)}`).toBe(true);
      rows.push(`${String(median(runs.map((r) => r.ms))).padStart(6)} ms  ${String(Math.round(runs[0].bytes / 1024)).padStart(5)} KB  ${path}`);
    }
    console.log(`\n== ${role} (median of 3, full server render)\n${rows.join("\n")}`);
  });
}

test("20 requests at once", async ({ page }) => {
  const l = load()!;
  await signIn(page, l.owner.email, l.password);
  const mix = ["/dashboard", "/tasks?view=all", "/tasks?view=all&layout=board", "/reports", `/tasks/${l.taskId}`];
  const t0 = performance.now();
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => time(page.request, mix[i % mix.length])));
  const wall = Math.round(performance.now() - t0);
  const ms = results.map((r) => r.ms);
  const failed = results.filter((r) => r.status !== 200).length;
  console.log(`\n== 20 at once: wall ${wall} ms, p50 ${pct(ms, 50)} ms, p95 ${pct(ms, 95)} ms, max ${Math.max(...ms)} ms, failed ${failed}`);
  expect(failed).toBe(0);
});

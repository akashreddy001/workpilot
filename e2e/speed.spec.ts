import { expect, test, type Page } from "@playwright/test";

import { interactive, readFixture } from "./fixture";

// How fast the app feels: real clicks, timed inside the page from the click to
// the first change on screen and to the finished content. Skipped unless
// SPEED=1. On one computer everything is near, so numbers are best compared
// between two versions of the code; a small proxy that delays each direction
// (browser to app, app to database) shows what a live site's distances add.
//
//   SPEED=1 npx playwright test e2e/speed.spec.ts
test.skip(!process.env.SPEED, "set SPEED=1 to time the app");
test.setTimeout(600_000);

const ROUNDS = Number(process.env.SPEED_ROUNDS) || 3;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** Click in the page and time until each condition (text of a visible element, or gone) holds. */
async function time(page: Page, click: string, until: Record<string, string>): Promise<Record<string, number>> {
  return page.evaluate(
    async ({ click, until }) => {
      const seen = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
      // "selector" | "selector~text" | "!selector~text" (gone)
      const holds = (c: string) => {
        const gone = c.startsWith("!");
        const [sel, text] = (gone ? c.slice(1) : c).split("~");
        const found = [...document.querySelectorAll(sel)].some((e) => seen(e) && (!text || new RegExp(text).test(e.textContent ?? "")));
        return gone ? !found : found;
      };
      const [sel, text] = click.split("~");
      const target = [...document.querySelectorAll<HTMLElement>(sel)].filter(seen).find((e) => !text || new RegExp(text).test(e.textContent ?? ""));
      if (!target) throw new Error(`nothing to click: ${click}`);
      const out: Record<string, number> = {};
      const t0 = performance.now();
      target.click();
      await new Promise<void>((resolve, reject) => {
        const tick = () => {
          const now = performance.now() - t0;
          for (const [k, c] of Object.entries(until)) if (!(k in out) && holds(c)) out[k] = Math.round(now);
          if (Object.keys(out).length === Object.keys(until).length) return resolve();
          if (now > 30_000) return reject(new Error(`still waiting after ${click}: ${JSON.stringify(out)}`));
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      return out;
    },
    { click, until },
  );
}

const TODAY = "main h1~^Good|^Hello|^Hi|Morning|Afternoon|Evening";
const tab = (name: string) => `header nav[aria-label=Main] a~^${name}`;

for (const role of ["owner", "admin", "manager", "employee"] as const) {
  test(`speed as the ${role}`, async ({ page }) => {
    const f = readFixture();
    const rows: Record<string, Record<string, number>[]> = {};
    const add = (name: string, t: Record<string, number>) => void (rows[name] ??= []).push(t);
    await page.goto("/login");
    await page.getByLabel("Email").fill(f[role].email);
    await page.getByLabel("Password", { exact: true }).fill(f.password);
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 30_000 });
    await interactive(page.locator("header"));
    await page.waitForLoadState("networkidle");

    for (let i = 0; i < ROUNDS; i++) {
      for (const [name, done] of [["Inbox", "main h1~^Inbox"], ["Projects", "main h1~^Projects"], ["Today", TODAY]]) {
        await page.waitForTimeout(1500);
        add(`${i ? "again" : "first"}: ${name}`, await time(page, tab(name), { tab: `header nav[aria-label=Main] a[aria-current=page]~^${name}`, left: name === "Today" ? "!main h1~^Projects" : name === "Inbox" ? `!${TODAY}` : "!main h1~^Inbox", done }));
      }
    }

    // A task in the panel, over its project.
    await page.goto(`/projects/${f.projectId}`);
    await expect(page.locator("main h1")).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState("networkidle");
    const link = `main a[href='/tasks/${f.taskId}']`;
    for (let i = 0; i < ROUNDS; i++) {
      add("open a task", await time(page, link, { panel: "dialog.wp-sheet", done: "dialog.wp-sheet h1~Prepare launch notes" }));
      await page.waitForTimeout(700);
      if (i < ROUNDS - 1) {
        await page.keyboard.press("Escape");
        await expect(page.locator("dialog.wp-sheet")).toHaveCount(0);
        await page.waitForTimeout(1200);
      }
    }
    await page.waitForLoadState("networkidle");
    const toast = (text: string) => `.wp-toast~${text}`;
    const pick = async (field: string, item: string, done: string, shown: string) => {
      const value = `dialog.wp-sheet button.wp-pv~${field}: `;
      await time(page, value, { open: ":popover-open" });
      return time(page, `:popover-open button~${item}`, { shown: `dialog.wp-sheet button.wp-pv~${field}: .*${shown}`, saved: toast(done) });
    };

    const status = role === "employee" ? [["In progress", "In progress"], ["To do", "To do"]] : role === "manager" ? [] : [["In progress", "In progress"], ["To do", "To do"]];
    for (const [item, shown] of status) {
      add("change status", await pick("Status", item, `Moved to ${item}`, shown));
      await page.waitForTimeout(2500);
      await page.waitForLoadState("networkidle");
    }
    if (role !== "employee") {
      const others = role === "manager" ? ["Max", "Ezra"] : ["Cora", "Ezra"];
      for (const who of others) {
        add("assign a task", await pick("Assignee", who, `Assigned to ${who}`, who));
        await page.waitForTimeout(2500);
        await page.waitForLoadState("networkidle");
      }
    }
    for (let i = 0; i < 2; i++) {
      const text = `Speed check ${role} ${i}`;
      await page.locator("#new-comment").fill(text);
      add("send a comment", await time(page, "button.wp-send", { shown: `dialog.wp-sheet .wp-bub~${text}`, settled: `dialog.wp-sheet .wp-bub:not([data-sending])~${text}` }));
      await page.waitForTimeout(2500);
      await page.waitForLoadState("networkidle");
    }
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog.wp-sheet")).toHaveCount(0);

    if (role !== "employee") {
      for (let i = 0; i < 2; i++) {
        await page.waitForTimeout(1500);
        add("open New task", await time(page, "header button.wp-newb", { dialog: "dialog[open] input[name=title]", ready: "dialog[open] button.wp-cgo:not([disabled])" }));
        await page.locator("dialog[open] input[name=title]").fill(`Speed task ${role} ${i}`);
        add("create a task", await time(page, "dialog[open] button.wp-cgo", { saved: toast("Created"), closed: "!dialog[open] input[name=title]" }));
        await page.waitForTimeout(2500);
        await page.waitForLoadState("networkidle");
      }
    }
    const lines = Object.entries(rows).map(([k, ts]) => `${k.padEnd(18)} ${Object.keys(ts[0]).map((m) => `${m} ${median(ts.map((t) => t[m]))}`).join("  ")}`);
    console.log(`\n== ${role} (ms, median)\n${lines.join("\n")}`);
  });
}

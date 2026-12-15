import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { interactive, readFixture } from "./fixture";

// The Today page, in a small workspace of its own so every count is known.
// The tests run in order and build on each other.
test.describe.configure({ mode: "serial" });

const f = () => readFixture();
const main = (p: Page) => p.getByRole("main");
const group = (p: Page, name: string) => main(p).getByRole("region", { name, exact: true });
const task = (p: Page, title: string) => main(p).getByRole("link", { name: title, exact: true });
const toast = (p: Page) => p.locator(".wp-toast");
const day = (p: Page, offset: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return p.locator(`[data-day="${d.toISOString().slice(0, 10)}"]`);
};

async function signIn(page: Page, who: "owner" | "manager" | "employee") {
  await page.goto("/login");
  await page.getByLabel("Email").fill(f().today[who].email);
  await page.getByLabel("Password", { exact: true }).fill(f().password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  await interactive(main(page).getByRole("button", { name: "Next week" }));
}

async function noProblems(page: Page) {
  await page.waitForTimeout(900); // entrances finish: axe reads colours
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

test("employee: the most urgent task first, the rest by urgency, and only their own", async ({ page }) => {
  await signIn(page, "employee");
  await expect(main(page).getByRole("heading", { level: 1 })).toHaveText(/^Good (morning|afternoon|evening), Emma$/);
  await expect(main(page)).toContainText("5 open · 1 overdue · 1 due today · 1 in review");
  await expect(main(page).getByRole("img", { name: "2 of 7 submitted: 1 done, 1 in review, 1 in progress" })).toBeVisible();
  await expect(main(page).locator(".td-pring b")).toHaveText("29%");

  const focus = group(page, "Continue");
  await expect(focus.getByRole("heading", { name: "Fix the invoice export" })).toBeVisible();
  await expect(focus).toContainText("Overdue");
  for (const [name, title] of [
    ["Due today", "Call the supplier"],
    ["High priority, due soon", "Prepare the demo"],
    ["This week", "Update the handbook"],
    ["Later", "Plan the offsite"],
    ["Submitted for review", "Write the summary"],
  ]) {
    await expect(group(page, name).getByRole("link")).toHaveText([title]);
  }
  for (const other of ["Renew the licence", "Sort the archive", "Confidential budget"]) await expect(task(page, other)).toHaveCount(0);
});

test("employee: tick the checklist, submit from the card, start the next task and undo", async ({ page }) => {
  await signIn(page, "employee");
  const focus = group(page, "Continue");
  await expect(focus).toContainText("2 of 2 left, then it goes for review");
  await focus.getByRole("checkbox", { name: "Find the wrong column" }).check();
  await expect(focus).toContainText("1 of 2 left");
  // Early submitting asks first.
  await focus.getByRole("button", { name: "Submit early" }).click();
  await expect(page.getByRole("dialog", { name: "Submit for review?" })).toContainText("1 checklist item is still open");
  await page.keyboard.press("Escape");
  await focus.getByRole("checkbox", { name: "Send it to accounting" }).check();
  await focus.getByRole("button", { name: "Submit for review" }).click();
  await expect(toast(page)).toHaveText("Sent for review");
  await expect(group(page, "Submitted for review").getByRole("link")).toHaveCount(2);

  // The next task takes its place.
  const next = group(page, "Up next");
  await expect(next.getByRole("heading", { name: "Call the supplier" })).toBeVisible();
  await next.getByRole("button", { name: "Start working" }).click();
  await expect(toast(page)).toContainText("Started “Call the supplier”");
  await expect(group(page, "Continue").getByRole("button", { name: "Submit for review" })).toBeVisible();
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(group(page, "Up next")).toBeVisible();

  // The round mark in a list starts a task too.
  await main(page).getByRole("button", { name: "Start: Update the handbook" }).click();
  await expect(main(page).getByRole("button", { name: "Submit for review: Update the handbook" })).toBeVisible();
  await page.reload();
  await expect(main(page).getByRole("button", { name: "Submit for review: Update the handbook" })).toBeVisible();
});

test("calendar: weeks, a day's tasks, and a task opened from it", async ({ page }) => {
  await signIn(page, "employee");
  const card = group(page, "Your week");
  const range = card.locator(".td-range");
  const thisWeek = await range.innerText();
  await card.getByRole("button", { name: "Next week" }).click();
  await expect(range).not.toHaveText(thisWeek);
  await card.getByRole("button", { name: "This week" }).click();
  await expect(range).toHaveText(thisWeek);

  await day(page, 0).click();
  const dialog = page.locator("dialog.td-dlg");
  await expect(dialog).toContainText("1 task to finish by then");
  await expect(dialog.getByRole("region", { name: "Due today" }).getByRole("link")).toHaveText(["Call the supplier"]);
  // The grown panel sits fully on screen.
  const box = (await dialog.locator(".td-pop").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await page.waitForTimeout(700);
  await noProblems(page);

  // A task opens above it; closing that comes back to the day.
  await dialog.getByRole("link", { name: "Call the supplier", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Task", exact: true });
  await expect(sheet.getByRole("heading", { name: "Call the supplier" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(dialog).toBeVisible();
  // Starting it from here refreshes the list.
  await dialog.getByRole("button", { name: "Start: Call the supplier" }).click();
  await expect(dialog.locator(".wp-toast")).toContainText("Started “Call the supplier”");
  await expect(dialog).toContainText("In progress");
  await dialog.locator(".wp-toast").getByRole("button", { name: "Undo" }).click();
  await expect(dialog).toContainText("To do");

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(day(page, 0)).toBeFocused();

  // Leaving through the panel doesn't leave a dialog blocking the next page.
  await day(page, 0).click();
  await dialog.getByRole("link", { name: "Call the supplier", exact: true }).click();
  await sheet.getByRole("link", { name: "Operations desk", exact: true }).click();
  await expect(page).toHaveURL(/\/projects\//);
  await expect(page.locator("dialog[open]")).toHaveCount(0);
});

test("calendar data: only for signed-in people, only real dates, only what they may see", async ({ page, request }) => {
  expect((await request.get("/dashboard/day?day=2026-12-15", { maxRedirects: 0 })).status()).not.toBe(200);
  await signIn(page, "employee");
  for (const bad of ["", "2026-02-30", "x", "2026-12-15'"]) expect((await page.request.get(`/dashboard/day?day=${encodeURIComponent(bad)}`)).status()).toBe(400);
  const body = await (await page.request.get("/dashboard/day?day=2099-01-01")).text();
  expect(body).toContain("Prepare the demo");
  for (const hidden of ["Renew the licence", "Sort the archive", "Confidential budget"]) expect(body).not.toContain(hidden);
});

test("manager: reviews one at a time, and assigns within the department", async ({ page }) => {
  await signIn(page, "manager");
  await expect(main(page)).toContainText("Operations · 3 to review · 1 unassigned · 1 past due");
  await expect(main(page)).not.toContainText("Confidential budget");
  const card = group(page, "Review");
  await expect(card).toContainText("Review 1 of 3");
  await expect(group(page, "Also waiting for review").getByRole("link")).toHaveCount(2);

  // Ask for changes on the summary, wherever it is in the queue.
  while (!(await card.getByRole("heading", { name: "Write the summary" }).count())) await card.getByRole("button", { name: "Next" }).click();
  await expect(card).toContainText("Every figure is checked.");
  await card.getByRole("button", { name: "Request changes" }).click();
  await page.getByLabel("Feedback (required)").fill("Add the totals per month");
  await page.getByRole("button", { name: "Send back" }).click();
  await expect(toast(page)).toHaveText("Sent back to Emma, In progress");
  await expect(card).toContainText("of 2");

  // Approve one from the list, the other from the card.
  await group(page, "Also waiting for review").getByRole("button", { name: /^Approve/ }).click();
  await expect(card).toContainText("Review 1 of 1");
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(main(page).getByRole("heading", { name: "No reviews waiting" })).toBeVisible();

  await group(page, "Unassigned").getByRole("button", { name: "Assign: Sort the archive" }).click();
  const people = page.getByRole("menu", { name: "People" });
  await expect(people.getByRole("menuitemradio")).toHaveText([/Cole Colleague/, /Emma Employee/, /Milo Manager/, "No one"]);
  await people.getByRole("menuitemradio", { name: /Cole/ }).click();
  await expect(toast(page)).toContainText("Assigned to Cole");
  await expect(group(page, "Unassigned")).toHaveCount(0);
  await expect(group(page, "This week").getByRole("link", { name: "Sort the archive" })).toBeVisible();
  await expect(group(page, "Open work by person")).toContainText("Cole Colleague");
  await expect(group(page, "Open work by person")).not.toContainText("Odd Outsider");
});

test("employee: sees the feedback on Today and in Recent", async ({ page }) => {
  await signIn(page, "employee");
  await expect(main(page)).toContainText("Milo: Add the totals per month");
  const recent = group(page, "Recent");
  await expect(recent).toContainText("Milo asked for changes");
  await recent.getByRole("link", { name: /asked for changes/ }).click();
  await expect(page).toHaveURL(/\/notifications\?n=/);
  await expect(group(page, "Notification")).toContainText("Add the totals per month");
});

test("owner: everyone's work, past due across the team", async ({ page }) => {
  await signIn(page, "owner");
  await expect(group(page, "Past due across the team").getByRole("link")).toHaveText(["Confidential budget", "Renew the licence"]);
  await expect(main(page).getByRole("heading", { name: "No reviews waiting" })).toBeVisible();
  await expect(main(page).getByRole("heading", { name: "Get your workspace ready" })).toHaveCount(0);
  await expect(group(page, "Open work by person")).toContainText("Odd Outsider");
  await group(page, "Open work by person").getByRole("link", { name: /Odd Outsider/ }).click();
  await expect(page).toHaveURL(/\/people\//);
});

for (const [name, size] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 375, height: 812 }], ["small phone", { width: 320, height: 640 }]] as const) {
  for (const scheme of ["light", "dark"] as const) {
    test(`readable and nothing cut off: ${name}, ${scheme}`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme: scheme });
      for (const who of ["employee", "manager"] as const) {
        await signIn(page, who);
        await noProblems(page);
        await page.evaluate(() => window.scrollTo(100, 0));
        expect(await page.evaluate(() => window.scrollX)).toBe(0);
        if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${who}-${name.replace(" ", "-")}-${scheme}.png`, fullPage: true });
        await page.context().clearCookies();
      }
    });
  }
}

test("reduced motion: everything is in place at once", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page, "employee");
  await day(page, 0).click();
  const dialog = page.locator("dialog.td-dlg");
  await expect(dialog.locator(".td-pop.morph")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

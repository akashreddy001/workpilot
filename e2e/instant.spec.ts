import { expect, test, type Page } from "@playwright/test";

import { interactive, readFixture } from "./fixture";

// What makes the app feel instant must stay correct: changes show before the
// server answers and come back if it refuses, repeated clicks count once, and
// pages kept in the browser are never old or someone else's.

const f = () => readFixture();
const sheet = (p: Page) => p.getByRole("dialog", { name: "Task", exact: true });
const tab = (p: Page, name: string) => p.locator("header").getByRole("navigation", { name: "Main" }).getByRole("link", { name });
const card = (p: Page) => p.getByRole("main").getByRole("link", { name: /Panel project/ });

async function signIn(page: Page, email: string) {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(f().password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  await interactive(page.locator("header button").first());
}

async function openPanelTask(page: Page) {
  await page.goto(`/projects/${f().panelProjectId}`);
  await interactive(page.locator("header button").first());
  await page.getByRole("main").getByRole("link", { name: "Panel practice", exact: true }).click();
  await expect(sheet(page).getByRole("heading", { name: "Panel practice" })).toBeVisible();
}

/** Hold back server actions: "fail" drops them, "slow" delays them. */
async function actions(page: Page, how: "fail" | "slow") {
  let sent = 0;
  await page.route("**/*", async (route) => {
    if (!route.request().headers()["next-action"]) return route.fallback();
    sent++;
    if (how === "fail") return route.abort();
    await new Promise((r) => setTimeout(r, 1500));
    return route.continue();
  });
  return () => sent;
}

test("a status change shows at once, never flickers back, and is saved", async ({ page }) => {
  await page.goto("/login");
  await signIn(page, f().owner.email);
  await openPanelTask(page);
  await actions(page, "slow");
  const status = sheet(page).getByRole("button", { name: /^Status: / });
  await status.evaluate((el) => {
    const w = window as unknown as { seen: string[] };
    w.seen = [];
    const look = () => {
      const t = el.isConnected ? el.textContent!.replace("Status: ", "").trim() : "gone";
      if (w.seen.at(-1) !== t) w.seen.push(t);
      requestAnimationFrame(look);
    };
    look();
  });
  await status.click();
  await page.getByRole("menuitem", { name: "In progress" }).click();
  await expect(status).toHaveText(/In progress/, { timeout: 700 });
  await expect(sheet(page).locator(".wp-toast")).toContainText("Moved to In progress");
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual(["To do", "In progress"]);
  await sheet(page).locator(".wp-toast").getByRole("button", { name: "Undo" }).click();
  await expect(status).toHaveText(/To do/);
});

test("a change that can't be saved goes back, and says so", async ({ page }) => {
  await page.goto("/login");
  await signIn(page, f().owner.email);
  await openPanelTask(page);
  await page.waitForLoadState("networkidle");
  await actions(page, "fail");
  const assignee = sheet(page).getByRole("button", { name: /^Assignee: / });
  await assignee.click();
  await page.getByRole("dialog", { name: "Assign to" }).getByRole("menuitemradio", { name: /Cora Coowner/ }).click();
  await expect(sheet(page).locator(".wp-toast")).toContainText("Couldn't reach WorkPilot");
  await expect(assignee).toHaveText(/Ezra Employee/);

  const box = sheet(page).getByRole("combobox", { name: "Add a comment" });
  await box.fill("Keep my words");
  await box.press("Enter");
  await expect(sheet(page).getByRole("alert")).toContainText("Couldn't reach WorkPilot");
  await expect(box).toHaveValue("Keep my words");
  await expect(sheet(page).locator(".wp-bub", { hasText: "Keep my words" })).toHaveCount(0);
});

test("a comment shows at once and is sent once; the box is ready for the next", async ({ page }) => {
  await page.goto("/login");
  await signIn(page, f().employee.email);
  await openPanelTask(page);
  await page.waitForLoadState("networkidle");
  const sent = await actions(page, "slow");
  const box = sheet(page).getByRole("combobox", { name: "Add a comment" });
  await box.fill("Only once please");
  await box.press("Enter");
  const bubble = sheet(page).locator(".wp-bub", { hasText: "Only once please" });
  await expect(bubble).toBeVisible({ timeout: 700 });
  await expect(box).toBeFocused();
  await box.pressSequentially("And another");
  await box.press("Enter"); // the first is still on its way: this one waits in the box
  await expect(sheet(page).locator("[data-sending]")).toHaveCount(0);
  await expect(bubble).toHaveCount(1);
  await expect(box).toHaveValue("And another");
  expect(sent()).toBe(1);
});

test("two quick clicks create one task, and pages seen before show it", async ({ page }) => {
  await page.goto("/login");
  await signIn(page, f().owner.email);
  await tab(page, "Projects").click();
  await expect(card(page).locator(".pj-fig")).toHaveText(/ of 1$/);
  await card(page).click();
  await expect(page.getByRole("main").getByRole("heading", { level: 1, name: "Panel project" })).toBeVisible();
  await page.locator("header").getByRole("button", { name: "New task" }).click();
  const dialog = page.getByRole("dialog", { name: "New task", exact: true });
  await dialog.getByRole("combobox", { name: "Task title" }).fill("Clicked twice");
  await expect(dialog.getByRole("button", { name: "Create", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "Create", exact: true }).evaluate((b: HTMLButtonElement) => { b.click(); b.click(); });
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("link", { name: "Clicked twice", exact: true })).toHaveCount(1);
  // Projects was open seconds ago; it mustn't show what it said then.
  await tab(page, "Projects").click();
  await expect(card(page).locator(".pj-fig")).toHaveText(/ of 2$/);
});

test("the next person to sign in never sees the last one's pages", async ({ page }) => {
  await page.goto("/login");
  await signIn(page, f().owner.email);
  for (const name of ["Inbox", "Projects"]) {
    await tab(page, name).click();
    await expect(page.getByRole("main").getByRole("heading", { level: 1, name })).toBeVisible();
  }
  await expect(page.getByRole("main").getByRole("link", { name: /Research study/ })).toBeVisible();
  await page.locator("header").getByRole("button", { name: /account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await signIn(page, f().employee.email); // same browser tab, no reload
  await page.evaluate(() => {
    const w = window as unknown as { leaked: boolean };
    w.leaked = false;
    const look = () => {
      w.leaked ||= document.body.innerText.includes("Research study");
      requestAnimationFrame(look);
    };
    look();
  });
  await tab(page, "Projects").click();
  await expect(page.getByRole("main").getByRole("link", { name: /Panel project/ })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { leaked: boolean }).leaked)).toBe(false);
});

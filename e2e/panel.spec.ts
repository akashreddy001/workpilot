import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { readFixture } from "./fixture";

// The task panel sliding over another page, with its pop-ups and undo. Uses
// the "Panel practice" task, which no other test touches.

const f = () => readFixture();

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(f().password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/dashboard/);
}

const sheet = (p: Page) => p.getByRole("dialog", { name: "Task", exact: true });
const toast = (p: Page) => sheet(p).locator(".wp-toast");

async function openFromProject(page: Page) {
  await page.goto(`/projects/${f().panelProjectId}`);
  await page.getByRole("main").getByRole("link", { name: "Panel practice", exact: true }).click();
  await expect(sheet(page).getByRole("heading", { name: "Panel practice" })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/tasks/${f().panelTaskId}$`));
}

test("opens over the page, closes back to it, and has its own address", async ({ page }) => {
  await signIn(page, f().owner.email);
  await openFromProject(page);
  const back = new RegExp(`/projects/${f().panelProjectId}$`);

  await sheet(page).getByRole("button", { name: "Close" }).click();
  await expect(page).toHaveURL(back);
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  // The page underneath works again, and Escape closes a second opening.
  await page.getByRole("main").getByRole("link", { name: "Panel practice", exact: true }).click();
  await expect(sheet(page).getByRole("heading", { name: "Panel practice" })).toBeVisible();
  // Escape first closes a pop-up, then the panel.
  await sheet(page).getByRole("button", { name: /^Priority/ }).click();
  await expect(page.getByRole("menu", { name: "Priority" })).toBeVisible();
  await expect(page.getByRole("menu", { name: "Priority" }).getByRole("menuitemradio").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "Priority" })).toHaveCount(0);
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(back);

  // The browser's own Back and Forward work too.
  await page.goForward();
  await expect(sheet(page).getByRole("heading", { name: "Panel practice" })).toBeVisible();
  await page.goBack();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await page.getByRole("navigation").first().getByRole("link").first().click();
  await expect(page).not.toHaveURL(back);

  // Refreshing shows the same task on its own page.
  await page.goto(`/tasks/${f().panelTaskId}`);
  await expect(page.getByRole("main").getByRole("heading", { name: "Panel practice" })).toBeVisible();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
});

test("a link inside the panel leaves it and the next page works", async ({ page }) => {
  await signIn(page, f().owner.email);
  await page.goto("/tasks?view=all");
  await page.getByRole("main").getByRole("link", { name: "Panel practice", exact: true }).first().click();
  await sheet(page).getByRole("link", { name: "Panel project", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${f().panelProjectId}$`));
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await page.locator("header button[aria-haspopup=menu]").click();
  await expect(page.getByRole("menu")).toBeVisible();
});

test("reopening a task after leaving it shows its current state", async ({ page, browser }) => {
  await signIn(page, f().owner.email);
  await openFromProject(page);
  await sheet(page).getByRole("link", { name: "Panel project", exact: true }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  // Meanwhile someone else changes it.
  const ctx = await browser.newContext();
  const other = await ctx.newPage();
  await signIn(other, f().admin.email);
  await other.goto(`/tasks/${f().panelTaskId}`);
  const priority = other.getByRole("button", { name: /^Priority/ });
  await priority.click();
  await other.getByRole("menuitemradio", { name: "High" }).click();
  await expect(other.getByRole("button", { name: /^Priority: .*high/i })).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Panel practice", exact: true }).click();
  await expect(sheet(page).getByRole("button", { name: /^Priority: .*high/i })).toBeVisible();
  // The same after closing it normally.
  await sheet(page).getByRole("button", { name: "Close" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await priority.click();
  await other.getByRole("menuitemradio", { name: "Medium" }).click();
  await expect(other.getByRole("button", { name: /^Priority: .*medium/i })).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Panel practice", exact: true }).click();
  await expect(sheet(page).getByRole("button", { name: /^Priority: .*medium/i })).toBeVisible();
  await ctx.close();
});

test("pages don't keep repeating requests in the background", async ({ page }) => {
  await signIn(page, f().owner.email);
  for (const path of ["/dashboard", "/tasks", "/projects", "/people", "/activity", "/notifications", `/tasks/${f().panelTaskId}`]) {
    let count = 0;
    const on = () => void count++;
    await page.goto(path);
    await page.waitForTimeout(1500);
    page.on("request", on);
    await page.waitForTimeout(2500);
    page.off("request", on);
    expect(count, path).toBeLessThan(15);
  }
});

test("unknown addresses still show the not-found page", async ({ page }) => {
  await signIn(page, f().owner.email);
  await page.goto("/no-such-page");
  await expect(page.getByText(/not found|doesn.t exist|can.t find/i).first()).toBeVisible();
});

test("status, assignee, due date and priority change from pop-ups and can be undone", async ({ page }) => {
  await signIn(page, f().owner.email);
  await openFromProject(page);
  const details = sheet(page).getByRole("region", { name: "Task details" });

  await details.getByRole("button", { name: /^Priority: .*medium/i }).click();
  await page.getByRole("menuitemradio", { name: "Urgent" }).click();
  await expect(toast(page)).toContainText("Urgent priority");
  await expect(details.getByRole("button", { name: /^Priority: .*urgent/i })).toBeVisible();
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText("Undone");
  await expect(details.getByRole("button", { name: /^Priority: .*medium/i })).toBeVisible();

  await details.getByRole("button", { name: /^Due date: None/ }).click();
  await page.getByRole("menuitem", { name: /^Tomorrow/ }).click();
  await expect(toast(page)).toContainText("Due ");
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(details.getByRole("button", { name: /^Due date: None/ })).toBeVisible();

  await details.getByRole("button", { name: "Assignee: Ezra Employee" }).click();
  await page.getByRole("textbox", { name: "Search people" }).fill("olive");
  await page.keyboard.press("Enter");
  await expect(toast(page)).toContainText("Assigned to Olive");
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(details.getByRole("button", { name: "Assignee: Ezra Employee" })).toBeVisible();

  await details.getByRole("button", { name: "Status: To do" }).click();
  await page.getByRole("menuitem", { name: "Cancelled" }).click();
  await expect(toast(page)).toContainText("Moved to Cancelled");
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(details.getByRole("button", { name: "Status: To do" })).toBeVisible();
});

test("a manager assigns inside their department, but can't edit details (0025)", async ({ page }) => {
  await signIn(page, f().manager.email);
  await openFromProject(page);
  const details = sheet(page).getByRole("region", { name: "Task details" });
  await expect(details.getByRole("button", { name: /^(Status|Due|Priority)/ })).toHaveCount(0);
  await expect(sheet(page).getByRole("button", { name: "Edit details" })).toHaveCount(0);
  await details.getByRole("button", { name: /^Assignee/ }).click();
  const people = page.getByRole("menu", { name: "People" });
  await expect(people.getByRole("menuitemradio", { name: /Ezra Employee/ })).toBeVisible();
  await expect(people.getByRole("menuitemradio", { name: /Olive Owner/ })).toHaveCount(0);
  await people.getByRole("menuitemradio", { name: /\(you\)/ }).click();
  await expect(toast(page)).toContainText("Assigned to");
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(details.getByRole("button", { name: "Assignee: Ezra Employee" })).toBeVisible();
});

test("the assignee comments with Enter, and starts and undoes work", async ({ page }) => {
  await signIn(page, f().employee.email);
  await openFromProject(page);
  const box = sheet(page).getByRole("combobox", { name: "Add a comment" });
  await box.fill("First line");
  await box.press("Shift+Enter");
  await box.pressSequentially("second line");
  await box.press("Enter");
  await expect(sheet(page).getByRole("list", { name: "Comments" })).toContainText("second line");
  await expect(box).toHaveValue("");
  await sheet(page).getByRole("button", { name: "Start working" }).click();
  await expect(toast(page)).toContainText("Started");
  await expect(sheet(page).getByRole("button", { name: "Submit early" })).toBeVisible();
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(sheet(page).getByRole("button", { name: "Start working" })).toBeVisible();
});

for (const scheme of ["light", "dark"] as const) {
  for (const size of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
    test(`accessible and inside the screen: ${scheme}, ${size.width}px`, async ({ page }, info) => {
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await signIn(page, f().owner.email);
      await openFromProject(page);
      const box = await sheet(page).boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(size.width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      const check = async () => (await new AxeBuilder({ page }).include(".wp-sheet").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`);
      expect(await check()).toEqual([]);
      await page.screenshot({ path: info.outputPath("panel.png") });
      await sheet(page).getByRole("button", { name: /^Assignee/ }).click();
      const picker = page.getByRole("dialog", { name: "Assign to" });
      await expect(picker).toBeVisible();
      const edge = await page.evaluate(() => document.documentElement.getBoundingClientRect().right);
      const pop = (await picker.boundingBox())!;
      expect(pop.x + pop.width).toBeLessThanOrEqual(edge);
      expect(await check()).toEqual([]);
      await page.screenshot({ path: info.outputPath("picker.png") });
    });
  }
}

test("on a phone, dragging the handle down closes the panel", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page, f().owner.email);
  await openFromProject(page);
  await page.waitForTimeout(900); // the opening animation
  const top = (await sheet(page).boundingBox())!.y;
  await page.mouse.move(180, top + 10);
  await page.mouse.down();
  await page.mouse.move(180, top + 60, { steps: 4 });
  await page.mouse.up();
  await expect(sheet(page)).toBeVisible(); // a short drag springs back
  await page.waitForTimeout(600);
  await page.mouse.move(180, top + 10);
  await page.mouse.down();
  await page.mouse.move(180, top + 260, { steps: 8 });
  await page.mouse.up();
  await expect(page).toHaveURL(new RegExp(`/projects/${f().panelProjectId}$`));
});

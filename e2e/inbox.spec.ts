import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { interactive, readFixture } from "./fixture";

// The Inbox, in a small workspace of its own. The tests run in order and
// build on each other.
test.describe.configure({ mode: "serial" });

const f = () => readFixture();
const main = (p: Page) => p.getByRole("main");
const list = (p: Page) => main(p).getByRole("list", { name: "Notifications" });
const entry = (p: Page, text: string) => list(p).getByRole("button", { name: new RegExp(text) });
const detail = (p: Page) => main(p).getByRole("region", { name: "Notification", exact: true });
const badge = (p: Page) => p.getByRole("banner").getByRole("link", { name: /Inbox/ });
const sheet = (p: Page) => p.getByRole("dialog", { name: "Task", exact: true });
const shot = async (p: Page, name: string) => { if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/inbox-${name}.png` }); };

async function signIn(page: Page, who: "manager" | "employee") {
  await page.goto("/login");
  await page.getByLabel("Email").fill(f().inbox[who].email);
  await page.getByLabel("Password", { exact: true }).fill(f().password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/dashboard/);
}

async function openInbox(page: Page, address = "/notifications") {
  await page.goto(address);
  await interactive(list(page).getByRole("button").first());
}

async function noProblems(page: Page) {
  await page.waitForTimeout(900); // entrances finish: axe reads colours
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

test("phone: opens inside the list, reads only what you open, and closes again", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page, "employee");
  await openInbox(page);
  await expect(main(page)).toContainText("2 unread"); // nothing is read just by arriving
  const mention = entry(page, "Mira mentioned you");
  await expect(mention).toHaveAccessibleName(/^Unread: /);
  await expect(mention).toContainText("Reply needed");
  await mention.click();
  await expect(mention).toHaveAttribute("aria-expanded", "true");
  await expect(list(page).getByText("@Iris Employee are the blue ones in stock?")).toBeVisible();
  await expect(main(page)).toContainText("1 unread");
  await noProblems(page);
  await shot(page, "phone-open");

  // One at a time.
  const assigned = entry(page, "Label the visitor badges");
  await assigned.click();
  await expect(mention).toHaveAttribute("aria-expanded", "false");
  await expect(list(page).getByText("Two colours: guests and contractors.")).toBeVisible();
  await expect(main(page)).toContainText("You’re up to date.");
  await assigned.click();
  await expect(list(page).getByText("Two colours: guests and contractors.")).toBeHidden();
  await page.reload();
  await expect(main(page)).toContainText("You’re up to date.");
});

test("reply: straight to the comment box in the task, and the mark goes away", async ({ page }) => {
  await signIn(page, "employee");
  await openInbox(page);
  await entry(page, "Mira mentioned you").click();
  await expect(detail(page).getByRole("heading", { name: "Mira Manager mentioned you" })).toBeVisible();
  await detail(page).getByRole("link", { name: "Reply to Mira in the task conversation" }).click();
  await expect(sheet(page).getByRole("heading", { name: "Order the chairs" })).toBeVisible();
  const box = sheet(page).getByRole("combobox", { name: /add a comment/i });
  await expect(box).toBeFocused();
  await box.fill("Yes, forty of them.");
  await sheet(page).getByRole("button", { name: "Send comment" }).click();
  await expect(sheet(page).getByRole("list", { name: "Comments" })).toContainText("Yes, forty of them.");
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/notifications$/);
  await expect(detail(page)).toContainText("Yes, forty of them.");
  await expect(list(page)).not.toContainText("Reply needed");
  await expect(detail(page).getByRole("link", { name: "Open the task conversation" })).toBeVisible();
});

test("review round trip: To review for the manager, Changes requested for the employee", async ({ page, browser }) => {
  await signIn(page, "employee");
  await interactive(main(page).getByRole("button", { name: "Next week" }));
  await main(page).getByRole("link", { name: "Write the welcome guide", exact: true }).click();
  await sheet(page).getByRole("button", { name: "Submit for review" }).click();
  await expect(sheet(page)).toContainText("Awaiting review");

  const ctx = await browser.newContext();
  const mgr = await ctx.newPage();
  await signIn(mgr, "manager");
  await openInbox(mgr);
  // Wide: the newest is open beside the list, and read.
  await expect(detail(mgr)).toContainText("Iris Employee sent work for review");
  await expect(entry(mgr, "Write the welcome guide")).toHaveAttribute("aria-pressed", "true");
  await expect(list(mgr).getByRole("button").first()).toContainText("To review");
  await detail(mgr).getByRole("link", { name: "Write the welcome guide" }).click();
  await sheet(mgr).getByRole("button", { name: "Request changes" }).click();
  await mgr.getByLabel("Feedback (required)").fill("Add the fire exits");
  await mgr.getByRole("button", { name: "Send back" }).click();
  await expect(sheet(mgr).locator(".wp-toast")).toContainText("Sent back to Iris");
  await mgr.keyboard.press("Escape");
  await expect(sheet(mgr)).toHaveCount(0);
  await expect(list(mgr)).not.toContainText("To review");
  await ctx.close();

  await openInbox(page);
  await expect(detail(page)).toContainText("Mira Manager asked for changes");
  await expect(detail(page)).toContainText("Add the fire exits");
  await expect(entry(page, "Mira asked for changes")).toContainText("Changes requested");
});

test("manager: older pages skip nothing, unread stays put while you read, then all read at once", async ({ page }) => {
  await signIn(page, "manager");
  await openInbox(page);
  const titles = async () => (await list(page).locator(".l2").allInnerTexts()).filter((t) => t.startsWith("Count shelf"));
  const firstPage = await titles();
  await main(page).getByRole("link", { name: "Older" }).click();
  await expect(main(page).getByRole("link", { name: "Newest" })).toBeVisible();
  const all = [...firstPage, ...(await titles())];
  expect(new Set(all).size).toBe(35);
  expect(all.length).toBe(35);

  await openInbox(page, "/notifications?filter=unread");
  const before = await list(page).getByRole("button").count();
  const second = list(page).getByRole("button").nth(1);
  const name = await second.locator(".l2").innerText();
  await second.click();
  await expect(second).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(1200);
  await expect(second.locator(".l2")).toHaveText(name);
  expect(await list(page).getByRole("button").count()).toBeGreaterThanOrEqual(before);

  await main(page).getByRole("button", { name: "Mark all as read" }).click();
  await expect(main(page)).toContainText("You’re up to date.");
  await expect(main(page)).toContainText("Nothing unread");
  await expect(badge(page)).toHaveAccessibleName("Inbox");
  await main(page).getByRole("link", { name: "Show all" }).click();
  await expect(list(page)).toBeVisible();
  await expect(list(page).locator(".unread")).toHaveCount(0);
});

test("a newly assigned task has a dot on Today until it's opened", async ({ page, browser }) => {
  const ctx = await browser.newContext();
  const mgr = await ctx.newPage();
  await signIn(mgr, "manager");
  await mgr.goto("/dashboard");
  // Hand one of the manager's own tasks to the employee.
  await mgr.getByRole("link", { name: /^(New: )?Count shelf \d+$/ }).first().click();
  const title = await sheet(mgr).getByRole("heading", { level: 1 }).innerText();
  await sheet(mgr).getByRole("button", { name: /Assignee/ }).click();
  await mgr.getByRole("menuitemradio", { name: /Iris/ }).click();
  await expect(mgr.locator(".wp-toast").last()).toContainText("Assigned to Iris");
  await ctx.close();

  await signIn(page, "employee");
  const row = main(page).getByRole("link", { name: `New: ${title}`, exact: true });
  await expect(row).toBeVisible();
  await shot(page, "today-new");
  await row.click();
  await expect(sheet(page).getByRole("heading", { name: title })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(main(page).getByRole("link", { name: title, exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.reload();
  await expect(main(page).getByRole("link", { name: title, exact: true })).toBeVisible();
});

test("old links still work: an emailed link, and someone else's notification", async ({ page }) => {
  await signIn(page, "employee");
  await page.goto("/notifications/00000000-0000-4000-8000-000000000000/open");
  await expect(main(page)).toContainText("no longer have access to");
  for (const odd of ["n=x", "before=2026-01-01", "n=1&n=2", "filter=unread&before=00000000-0000-4000-8000-000000000000"]) {
    expect((await page.goto(`/notifications?${odd}`))!.status()).toBe(200);
    await expect(main(page).getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
  }
});

for (const [name, size] of [["desktop", { width: 1440, height: 900 }], ["tablet", { width: 820, height: 1100 }], ["phone", { width: 375, height: 812 }], ["small phone", { width: 320, height: 640 }]] as const) {
  for (const scheme of ["light", "dark"] as const) {
    test(`readable and nothing cut off: ${name}, ${scheme}`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme: scheme });
      await signIn(page, "employee");
      await openInbox(page);
      await entry(page, "Mira mentioned you").click();
      await noProblems(page);
      await page.evaluate(() => window.scrollTo(100, 0));
      expect(await page.evaluate(() => window.scrollX)).toBe(0);
      await shot(page, `${name.replace(" ", "-")}-${scheme}`);
    });
  }
}

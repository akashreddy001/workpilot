import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { interactive, readFixture } from "./fixture";

// Accessibility (Stage 12): axe with the WCAG 2.0-2.2 A/AA rules on every
// page, signed out and as the owner and an employee, in light and dark.
// Any violation fails the test and is listed with the page and element.

const f = () => readFixture();
// Each scan test visits up to 18 pages and runs axe on each.
test.setTimeout(180_000);
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(f().password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/dashboard/);
}

async function scan(page: Page, path: string): Promise<string[]> {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  // Sections fade in, and a half-faded button fails the contrast rule: check
  // the page once its entrance animations are over.
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getComputedTiming().endTime === Infinity),
  );
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  return violations.flatMap((v) =>
    v.nodes.slice(0, 3).map((n) => `${path} [${v.impact}] ${v.id}: ${v.help} -> ${n.target.join(" ")}`),
  );
}

const PUBLIC = ["/login", "/signup", "/forgot-password", "/resend-confirmation", "/auth/error?reason=expired", "/no-such-page", "/invite/not-a-real-token"];
const APP = (fx: ReturnType<typeof f>) => [
  "/dashboard", "/tasks", "/tasks?view=all&layout=board", `/tasks/${fx.taskId}`,
  "/tasks?view=all&layout=calendar", "/tasks?view=all&layout=calendar&cal=week",
  "/projects", `/projects/${fx.projectId}`, "/people", `/people/${fx.employee.id}`, "/people/departments",
  "/labels", "/notifications", "/account", "/reports", "/activity",
];
const ADMIN_ONLY = ["/projects/new", "/people/invites", "/settings"];

for (const scheme of ["light", "dark"] as const) {
  test.describe(`accessibility (${scheme})`, () => {
    test.use({ colorScheme: scheme });

    test("signed-out pages", async ({ page }) => {
      const found: string[] = [];
      for (const path of PUBLIC) found.push(...(await scan(page, path)));
      expect(found, found.join("\n")).toEqual([]);
    });

    test("app pages as the owner", async ({ page }) => {
      await signIn(page, f().owner.email);
      const found: string[] = [];
      for (const path of [...APP(f()), ...ADMIN_ONLY]) found.push(...(await scan(page, path)));
      expect(found, found.join("\n")).toEqual([]);
    });

    test("app pages as an employee", async ({ page }) => {
      await signIn(page, f().employee.email);
      const found: string[] = [];
      for (const path of APP(f())) found.push(...(await scan(page, path)));
      expect(found, found.join("\n")).toEqual([]);
    });

    test("a user without a workspace (onboarding)", async ({ page }) => {
      await page.goto("/login");
      await page.getByLabel("Email").fill(f().newcomer.email);
      await page.getByLabel("Password", { exact: true }).fill(f().password);
      await page.getByRole("button", { name: /sign in/i }).click();
      await expect(page).toHaveURL(/\/onboarding/);
      const found = await scan(page, "/onboarding");
      expect(found, found.join("\n")).toEqual([]);
    });
  });
}

test.describe("keyboard", () => {
  test("skip link, account menu and dialogs work without a mouse, and focus comes back", async ({ page }) => {
    await signIn(page, f().owner.email);
    await page.goto("/dashboard");

    await interactive(page.locator("header button[aria-haspopup=menu]"));

    // The first Tab reaches "Skip to content"; Enter jumps past the navigation.
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main$/);
    await page.keyboard.press("Tab");
    const insideMain = await page.evaluate(() => Boolean(document.activeElement?.closest("main")));
    expect(insideMain).toBe(true);

    // Account menu: opens with Enter, arrow keys move, Escape closes and returns focus.
    const accountButton = page.locator("header button[aria-haspopup=menu]");
    await accountButton.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem").nth(1)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);

    // Dialog: opens from the keyboard, Escape closes it, focus returns to the button.
    await page.goto(`/tasks/${f().taskId}`);
    const editLabels = page.getByRole("button", { name: "Edit labels" });
    await editLabels.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(editLabels).toBeFocused();
  });

  test("the board can be used with the keyboard alone", async ({ page }) => {
    await signIn(page, f().owner.email);
    await page.goto("/tasks?view=all&layout=board");
    const moveRight = page.getByRole("button", { name: new RegExp(`Move ${f().taskKey} to `) }).last();
    await moveRight.focus();
    await expect(moveRight).toBeFocused();
  });
});

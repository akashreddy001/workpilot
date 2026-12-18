import { expect, test, type Page } from "@playwright/test";

import { readFixture } from "./fixture";

// The sign-in password line: blue on focus, red when refused, green only once
// the server has signed the person in, and calm when motion is reduced.

const f = () => readFixture();
const field = (p: Page) => p.locator(".ui-pw");
const password = (p: Page) => p.getByLabel("Password", { exact: true });
const button = (p: Page) => p.getByRole("main").locator("form button[type=submit]");

/** Delay server actions so the in-between moment can be seen. */
async function slowActions(page: Page) {
  await page.route("**/*", async (route) => {
    if (!route.request().headers()["next-action"]) return route.fallback();
    await new Promise((r) => setTimeout(r, 1200));
    return route.continue();
  });
}

/** Every state the line takes, with the page it was on at that moment. */
async function recordLine(page: Page) {
  await field(page).evaluate((el) => {
    const w = window as unknown as { seen: string[] };
    w.seen = [];
    new MutationObserver(() => w.seen.push(`${el.getAttribute("data-state")} ${location.pathname}`)).observe(el, {
      attributes: true,
      attributeFilter: ["data-state"],
    });
  });
  return () => page.evaluate(() => (window as unknown as { seen: string[] }).seen);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill(f().owner.email);
});

test("focus draws the blue line", async ({ page }) => {
  await expect(field(page)).toHaveAttribute("data-state", "idle");
  await password(page).focus();
  await expect(field(page)).toHaveAttribute("data-state", "focus");
  await expect(page.locator(".ui-pw-line")).toHaveCSS("opacity", "1");
});

test("a refusal shows the spinner, then a red line and the message", async ({ page }) => {
  await slowActions(page);
  const seen = await recordLine(page);
  await password(page).fill("definitely-not-it");
  await button(page).click();
  await expect(button(page)).toHaveAttribute("aria-busy", "true");
  await expect(button(page).locator(".ui-spin")).toBeVisible();
  await expect(button(page)).toHaveText("Signing in…");

  await expect(page.getByRole("main").getByRole("alert")).toHaveText(/Incorrect email or password/);
  await expect(field(page)).toHaveAttribute("data-state", "error");
  await expect(button(page).locator(".ui-spin")).toHaveCount(0);
  expect((await seen()).some((s) => s.startsWith("success"))).toBe(false);

  // Typing again takes it back to blue.
  await password(page).pressSequentially("x");
  await expect(field(page)).toHaveAttribute("data-state", "focus");
});

test("an empty password is refused in red without asking the server", async ({ page }) => {
  await button(page).click();
  await expect(page.getByText("Enter your password.")).toBeVisible();
  await expect(field(page)).toHaveAttribute("data-state", "error");
});

test("green comes only after the server signs in, then the app opens", async ({ page }) => {
  await slowActions(page);
  const seen = await recordLine(page);
  await password(page).fill(f().password);
  await button(page).click();
  await expect(button(page).locator(".ui-spin")).toBeVisible();
  await expect(field(page)).not.toHaveAttribute("data-state", "success");

  await expect(page).toHaveURL(/\/dashboard/);
  const states = await seen();
  const green = states.indexOf("success /login");
  expect(green, states.join(" | ")).toBeGreaterThanOrEqual(0);
  // Nothing turned green before the answer, and it was green while still on the sign-in page.
  expect(states.slice(0, green).some((s) => s.startsWith("success"))).toBe(false);
});

test.describe("with reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("no sag animation, and sign-in goes straight on", async ({ page }) => {
    await expect(page.locator(".ui-pw animate")).toHaveCount(0);
    await password(page).fill("definitely-not-it");
    await button(page).click();
    await expect(field(page)).toHaveAttribute("data-state", "error");
    await expect(page.locator(".ui-pw animate")).toHaveCount(0);

    await password(page).fill(f().password);
    await button(page).click();
    await expect(page).toHaveURL(/\/dashboard/);
  });
});

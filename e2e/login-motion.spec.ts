import { expect, test, type Page } from "@playwright/test";

import { readFixture } from "./fixture";

// The sign-in password motion: dots drawn from the length alone; a refusal
// slings them off the page and then shows the message; a confirmed sign-in
// curls them into a ring and a checkmark before the app opens. Green and the
// checkmark come only after the server has signed the person in.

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

/** Every line state, stage appearance and checkmark, with the page it was on. */
async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { seen: string[] };
    w.seen = [];
    const el = document.querySelector(".ui-pw")!;
    new MutationObserver(() => w.seen.push(`${el.getAttribute("data-state")} ${location.pathname}`)).observe(el, {
      attributes: true,
      attributeFilter: ["data-state"],
    });
    new MutationObserver((list) => {
      for (const m of list)
        for (const n of m.addedNodes)
          if (n instanceof Element && n.classList.contains("ui-stage")) {
            const value = (document.getElementById("password") as HTMLInputElement | null)?.value.length ?? 0;
            w.seen.push(`stage dots=${n.querySelectorAll(".ui-stage-dot").length} field=${value} ${location.pathname}`);
            if (n.querySelector(".ui-stage-tick")) w.seen.push(`tick ${location.pathname}`);
          }
    }).observe(document.body, { childList: true });
  });
  return () => page.evaluate(() => (window as unknown as { seen: string[] }).seen);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill(f().owner.email);
});

test("one dot per character, drawn without the characters", async ({ page }) => {
  await expect(field(page)).toHaveAttribute("data-state", "idle");
  await password(page).focus();
  await expect(field(page)).toHaveAttribute("data-state", "focus");
  await password(page).pressSequentially("secret-word");
  await expect(page.locator(".ui-pw-dot")).toHaveCount(11);
  await expect(page.locator(".ui-pw-dots")).toHaveText("");
  // The real input keeps the value, for password managers and the form.
  await expect(password(page)).toHaveValue("secret-word");
  await expect(password(page)).toHaveAttribute("type", "password");
  await password(page).press("Backspace");
  await expect(page.locator(".ui-pw-dot")).toHaveCount(10);
});

test("a filled-in password gets its dots too", async ({ page }) => {
  await password(page).fill("filled-by-a-manager");
  await expect(page.locator(".ui-pw-dot")).toHaveCount(19);
});

test("a refusal flings the dots away, then clears the field and shows the message", async ({ page }) => {
  await slowActions(page);
  const seen = await record(page);
  await password(page).fill("definitely-not-it");
  await button(page).click();
  await expect(button(page)).toHaveAttribute("aria-busy", "true");
  await expect(button(page).locator(".ui-spin")).toBeVisible();
  await expect(button(page)).toHaveText("Signing in…");

  await expect(page.getByRole("main").getByRole("alert")).toHaveText(/Incorrect email or password/);
  await expect(field(page)).toHaveAttribute("data-state", "error");
  await expect(page.locator(".ui-stage")).toHaveCount(0);
  await expect(password(page)).toHaveValue("");

  const states = await seen();
  // The dots took off while the field still held the password; it was emptied after.
  expect(states, states.join(" | ")).toContain("stage dots=17 field=17 /login");
  expect(states.some((s) => s.startsWith("success") || s.startsWith("tick"))).toBe(false);

  // Typing again takes it back to blue.
  await password(page).pressSequentially("x");
  await expect(field(page)).toHaveAttribute("data-state", "focus");
});

test("an empty password is refused in red without asking the server", async ({ page }) => {
  await button(page).click();
  await expect(page.getByText("Enter your password.")).toBeVisible();
  await expect(field(page)).toHaveAttribute("data-state", "error");
});

test("the checkmark comes only after the server signs in, then the app opens", async ({ page }) => {
  await slowActions(page);
  const seen = await record(page);
  await password(page).fill(f().password);
  await button(page).click();
  await expect(button(page).locator(".ui-spin")).toBeVisible();
  await expect(field(page)).not.toHaveAttribute("data-state", "success");
  await expect(page.locator(".ui-stage")).toHaveCount(0);

  await expect(page.locator(".ui-stage-tick")).toHaveCount(1);
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.locator(".ui-stage")).toHaveCount(0);
  const states = await seen();
  const green = states.indexOf("success /login");
  expect(green, states.join(" | ")).toBeGreaterThanOrEqual(0);
  // Nothing turned green or drew a check before the answer, and both happened on the sign-in page.
  expect(states.slice(0, green).some((s) => s.startsWith("success") || s.startsWith("tick"))).toBe(false);
  expect(states).toContain("tick /login");
});

test.describe("with reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("nothing flies, and sign-in goes straight on", async ({ page }) => {
    const seen = await record(page);
    await password(page).fill("definitely-not-it");
    await button(page).click();
    await expect(page.getByRole("main").getByRole("alert")).toHaveText(/Incorrect email or password/);
    await expect(field(page)).toHaveAttribute("data-state", "error");
    await expect(password(page)).toHaveValue("");

    await password(page).fill(f().password);
    await button(page).click();
    await expect(page).toHaveURL(/\/dashboard/);
    expect((await seen()).some((s) => s.startsWith("stage"))).toBe(false);
  });
});

test.describe("signing out", () => {
  /** Watch for the sign-in motion from the moment any page loads. */
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { flew: boolean };
      w.flew = false;
      new MutationObserver(() => {
        w.flew ||= Boolean(document.querySelector(".ui-stage, .ui-pw[data-state=success]"));
      }).observe(document, { childList: true, subtree: true, attributes: true });
    });
  });

  async function signInFully(page: Page) {
    await page.getByLabel("Email").fill(f().owner.email);
    await password(page).fill(f().password);
    await button(page).click();
    await expect(page).toHaveURL(/\/dashboard/);
  }

  async function signOutAndCheck(page: Page) {
    // Only what happens from here on counts (the sign-in itself did fly).
    await page.evaluate(() => ((window as unknown as { flew: boolean }).flew = false));
    await page.locator("header").getByRole("button", { name: /account menu/ }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(field(page)).toBeVisible();
    // It stays on a fresh sign-in page: no checkmark, no trip back to the app.
    for (let i = 0; i < 8; i++) {
      await page.waitForTimeout(250);
      expect(new URL(page.url()).pathname).toBe("/login");
      expect(await page.evaluate(() => (window as unknown as { flew: boolean }).flew)).toBe(false);
    }
    await expect(field(page)).toHaveAttribute("data-state", "idle");
    await expect(password(page)).toHaveValue("");
    await expect(page.locator(".ui-pw-dot")).toHaveCount(0);
  }

  test("goes to a fresh sign-in page, with no checkmark, cycle after cycle", async ({ page }) => {
    // beforeEach of the file already filled the email on /login.
    for (let cycle = 0; cycle < 2; cycle++) {
      await signInFully(page);
      // The sign-in page left behind no longer holds the password.
      expect(await page.evaluate(() => [...document.querySelectorAll<HTMLInputElement>("#password")].map((i) => i.value))).not.toContain(
        f().password,
      );
      await signOutAndCheck(page);
    }
  });

  test("right after the app opens", async ({ page }) => {
    await page.getByLabel("Email").fill(f().owner.email);
    await password(page).fill(f().password);
    await button(page).click();
    await expect(page).toHaveURL(/\/dashboard/);
    await signOutAndCheck(page);
    // And signing in again still plays the full success motion.
    await page.getByLabel("Email").fill(f().owner.email);
    await password(page).fill(f().password);
    await button(page).click();
    await expect(page.locator(".ui-stage-tick")).toHaveCount(1);
    await expect(page).toHaveURL(/\/dashboard/);
  });

  test("works on a phone", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      const w = window as unknown as { flew: boolean };
      w.flew = false;
      new MutationObserver(() => {
        w.flew ||= Boolean(document.querySelector(".ui-stage, .ui-pw[data-state=success]"));
      }).observe(document, { childList: true, subtree: true, attributes: true });
    });
    await page.goto("/login");
    await signInFully(page);
    await signOutAndCheck(page);
    await ctx.close();
  });
});

import { expect, test, type Page } from "@playwright/test";

import { readFixture } from "./fixture";

// Responsive layout (Stage 12): every page at phone, tablet and small-laptop
// widths must fit the screen. Neither the page nor the main area may scroll
// sideways (wide tables scroll inside their own card, which is fine).

const f = () => readFixture();

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(f().password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/dashboard/);
}

const pages = () => [
  "/dashboard", "/my-week", "/tasks", "/tasks?view=all&layout=board", `/tasks/${f().taskId}`,
  "/projects", `/projects/${f().projectId}`, "/projects/new", "/people", `/people/${f().longmail.id}`,
  "/people/departments", "/people/invites", "/labels", "/notifications", "/account", "/reports",
  "/reports?period=26w", "/activity", "/settings",
];

for (const width of [375, 768, 1024]) {
  test(`every page fits at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await signIn(page, f().owner.email);
    const problems: string[] = [];
    for (const path of pages()) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const w = await page.evaluate(() => {
        const main = document.querySelector("main")!;
        return { page: document.documentElement.scrollWidth, screen: window.innerWidth, main: main.scrollWidth, mainBox: main.clientWidth };
      });
      if (w.page > w.screen || w.main > w.mainBox) problems.push(`${path}: page ${w.page}/${w.screen}, main ${w.main}/${w.mainBox}`);
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });
}

test("signed-out pages fit on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  for (const path of ["/login", "/signup", "/forgot-password", "/resend-confirmation", "/auth/error", "/no-such-page"]) {
    await page.goto(path);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), path).toBe(true);
  }
});

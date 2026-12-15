import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { interactive, readFixture } from "./fixture";

// Projects, Team, quick create and search, in a small workspace of their own.
// The tests run in order and build on each other.
test.describe.configure({ mode: "serial" });

const w = () => readFixture().work;
const main = (p: Page) => p.getByRole("main");
const column = (p: Page, name: string) => main(p).getByRole("region", { name: new RegExp(`^${name}, `) });
const card = (p: Page, title: string) => main(p).getByRole("listitem").filter({ has: p.getByRole("link", { name: title, exact: true }) });
const create = (p: Page) => p.getByRole("dialog", { name: "New task", exact: true });
const palette = (p: Page) => p.getByRole("dialog", { name: "Search", exact: true });
const sheet = (p: Page) => p.getByRole("dialog", { name: "Task", exact: true });
const toast = (p: Page) => p.locator(".wp-toast").filter({ visible: true });
const shot = async (p: Page, name: string, fullPage = false) => { if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/work-${name}.png`, fullPage }); };

async function signIn(page: Page, who: "owner" | "manager" | "employee") {
  await page.goto("/login");
  await page.getByLabel("Email").fill(w()[who].email);
  await page.getByLabel("Password", { exact: true }).fill(readFixture().password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  await interactive(page.locator("header button").first());
}

async function noProblems(page: Page) {
  await page.waitForTimeout(1000); // entrances finish: axe reads colours
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  await page.evaluate(() => scrollTo(100, 0));
  expect(await page.evaluate(() => scrollX)).toBe(0);
}

test("owner: projects show how the work stands, and the filter narrows them", async ({ page }) => {
  await signIn(page, "owner");
  await page.goto("/projects");
  const portal = main(page).getByRole("link", { name: /Client onboarding portal/ });
  await expect(main(page)).toContainText("2 active");
  await expect(portal).toContainText("17%"); // 1 of 6: the cancelled task doesn't count
  await expect(portal).toContainText("1 of 6");
  await expect(portal).toContainText("2 in review");
  await expect(portal).toContainText("1 overdue");
  await expect(portal).toContainText("Next · Test the upload form");
  await noProblems(page);
  await shot(page, "projects");

  await page.getByRole("button", { name: "Filter" }).click();
  await page.getByRole("searchbox", { name: "Search projects" }).fill("hosp");
  await expect(main(page)).toContainText("1 matches your filters");
  await expect(portal).toHaveCount(0);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(portal).toBeVisible();
  await page.keyboard.press("Escape");
  await portal.click();
  await expect(main(page).getByRole("heading", { level: 1 })).toHaveText("Client onboarding portal");
});

test("manager: approves from the board, but not outside the department", async ({ page }) => {
  await signIn(page, "manager");
  await page.goto("/projects");
  await expect(main(page)).toContainText("1 active");
  await page.goto(`/projects/${w().portalId}`);
  await expect(column(page, "To do")).toContainText("Write the welcome email");
  await expect(column(page, "In review").getByRole("listitem")).toHaveCount(2);
  await expect(main(page).getByRole("link", { name: "Old landing page", exact: true })).toHaveCount(0); // cancelled: only in the list
  await expect(card(page, "Review the help texts")).toContainText("0/2");
  await noProblems(page);
  await shot(page, "board", true);
  await card(page, "Write the welcome email").hover();
  await page.waitForTimeout(700);
  await shot(page, "board-hover");

  await interactive(main(page).getByRole("button", { name: "Approve: Check the sign-up steps" }));
  await main(page).getByRole("button", { name: "Approve: Check the sign-up steps" }).click();
  await expect(toast(page)).toContainText("Approved");
  await expect(column(page, "Done")).toContainText("Check the sign-up steps");
  await main(page).getByRole("button", { name: "Changes: Draft the privacy note" }).click();
  await page.getByLabel("Feedback (required)").fill("Mention how long we keep the data.");
  await page.getByRole("button", { name: "Send back" }).click();
  await expect(toast(page)).toContainText("Sent back to Wes");
  await expect(column(page, "In progress")).toContainText("Draft the privacy note");

  await page.goto(`/projects/${w().recordsId}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
});

test("the list layout is remembered, and finished work waits behind a button", async ({ page }) => {
  await signIn(page, "manager");
  await page.goto(`/projects/${w().portalId}`);
  const list = main(page).getByRole("button", { name: "List", exact: true });
  await interactive(list);
  await list.click();
  await expect(main(page).getByRole("region", { name: "Open", exact: true })).toContainText("Test the upload form");
  await page.waitForTimeout(700);
  await shot(page, "list", true);
  await page.reload();
  await expect(main(page).getByRole("region", { name: "Open", exact: true })).toBeVisible();
  await main(page).getByRole("button", { name: /^Show 3 finished/ }).click();
  await expect(main(page).getByRole("region", { name: "Cancelled" })).toContainText("Old landing page");
  await noProblems(page);
});

test("employee: own tasks only, starts one from the board, and can't create", async ({ page }) => {
  await signIn(page, "employee");
  await page.goto("/projects");
  await expect(main(page)).toContainText("Your tasks, by project");
  await expect(main(page).getByRole("link", { name: /Client onboarding portal/ })).toContainText("yours");
  await expect(main(page).getByRole("link", { name: "New project" })).toHaveCount(0);
  await page.goto(`/projects/${w().portalId}`);
  await expect(main(page).getByRole("link", { name: "Review the help texts" })).toHaveCount(0);
  const start = main(page).getByRole("button", { name: "Start: Write the welcome email" });
  await interactive(start);
  await start.click();
  await expect(column(page, "In progress")).toContainText("Write the welcome email");
  await expect(page.getByRole("button", { name: "New task" })).toHaveCount(0);
  await page.keyboard.press("n");
  await expect(create(page)).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await expect(palette(page).getByRole("option", { name: "New task" })).toHaveCount(0);
  await palette(page).getByRole("combobox").fill("help texts");
  await expect(palette(page).getByText("No matches")).toBeVisible(); // someone else's task
  expect(await (await page.request.get("/tasks/options")).json()).toMatchObject({ projects: [], people: [] });
});

test("N creates a task: @ assigns, chips set the rest, and another can follow", async ({ page }) => {
  await signIn(page, "manager");
  await page.goto(`/projects/${w().portalId}`);
  await interactive(main(page).getByRole("button", { name: "New task" }));
  await page.keyboard.press("n");
  const title = create(page).getByRole("combobox", { name: "Task title" });
  await expect(title).toBeFocused();
  await expect(create(page).getByRole("button", { name: "Project: Client onboarding portal" })).toBeVisible();
  await title.pressSequentially("Book the kick-off call @we");
  // Only their own department is offered.
  await expect(create(page).getByRole("option")).toHaveCount(1);
  await shot(page, "create-at");
  await page.keyboard.press("Enter");
  await expect(title).toHaveValue("Book the kick-off call");
  await expect(create(page).getByRole("button", { name: "Assignee: Wes Employee" })).toBeVisible();
  await create(page).getByRole("button", { name: /^Due date/ }).click();
  await page.getByRole("menuitem", { name: /^Tomorrow/ }).click();
  await create(page).getByRole("button", { name: "Medium priority" }).click();
  await page.getByRole("menuitemradio", { name: "High" }).click();
  await create(page).getByRole("button", { name: "Add details" }).click();
  await create(page).getByLabel("Description").fill("Invite the whole team.");
  await create(page).getByLabel("Create another").check();
  await noProblems(page);
  await shot(page, "create");
  await title.press("Enter");
  await expect(toast(page)).toHaveText("Created for Wes");
  await expect(title).toHaveValue("");
  await title.fill("Order the welcome packs");
  await create(page).getByLabel("Create another").uncheck();
  await create(page).getByRole("button", { name: "Create", exact: true }).click();
  await expect(create(page)).toHaveCount(0);
  await expect(main(page).getByRole("region", { name: /To do|Open/ })).toContainText("Order the welcome packs");

  await main(page).getByRole("link", { name: "Book the kick-off call", exact: true }).click();
  await expect(sheet(page)).toContainText("Invite the whole team.");
  await expect(sheet(page).getByText("High priority")).toBeAttached();
});

test("N types into fields and stays away from open dialogs; an empty title isn't created", async ({ page }) => {
  await signIn(page, "owner");
  await page.goto("/projects");
  await interactive(page.getByRole("button", { name: "Filter" }));
  await page.getByRole("button", { name: "Filter" }).click();
  await page.keyboard.press("n");
  await expect(page.getByRole("searchbox", { name: "Search projects" })).toHaveValue("n");
  await expect(create(page)).toHaveCount(0);
  await page.goto("/dashboard");
  await page.getByRole("banner").getByRole("button", { name: "New task" }).click();
  await expect(create(page).getByRole("button", { name: /^Project: (Client|Hospital)/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(create(page)).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(palette(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(create(page)).toHaveCount(0);
  await expect(page.getByRole("banner").getByRole("button", { name: "New task" })).toBeFocused();
});

test("Ctrl+K finds and opens a task, a project or a page", async ({ page }) => {
  await signIn(page, "owner");
  await page.keyboard.press("Control+k");
  const input = palette(page).getByRole("combobox", { name: "Search or jump to" });
  await expect(input).toBeFocused();
  await expect(palette(page).getByRole("group", { name: "Projects" }).getByRole("option")).toHaveCount(2);
  await noProblems(page);
  await shot(page, "search");
  await input.fill("scan box");
  await expect(palette(page).getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(sheet(page).getByRole("heading", { name: "Scan box 14" })).toBeVisible();
  // Again from over the panel.
  await page.keyboard.press("Control+k");
  await input.fill("onboarding");
  await expect(palette(page).getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/projects/${w().portalId}$`));
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await page.getByRole("banner").getByRole("button", { name: /Search/ }).click();
  await input.fill("go to");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/people$/);
});

test("Team shows everyone's load, and a person their work", async ({ page }) => {
  await signIn(page, "owner");
  await page.goto("/people");
  const row = main(page).getByRole("listitem").filter({ hasText: "Wes Employee" });
  await expect(row).toContainText(/Employee · 4 open/);
  await expect(row).toContainText("1 past due");
  await noProblems(page);
  await shot(page, "team");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Export CSV" })).toBeVisible();
  await page.keyboard.press("Escape");
  await row.getByRole("link").click();
  await expect(main(page).getByRole("heading", { level: 1 })).toHaveText("Wes Employee");
  await expect(main(page).getByRole("region", { name: "Open", exact: true })).toContainText("Test the upload form");
  await noProblems(page);
  await shot(page, "person", true);
});

for (const [name, size, scheme] of [["phone", { width: 375, height: 812 }, "light"], ["small", { width: 320, height: 640 }, "light"], ["dark", { width: 1280, height: 860 }, "dark"], ["tablet", { width: 768, height: 1000 }, "light"]] as const) {
  test(`fits and stays readable: ${name}`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.emulateMedia({ colorScheme: scheme });
    await signIn(page, "owner");
    for (const [path, what] of [["/projects", "projects"], [`/projects/${w().portalId}`, "project"], ["/people", "team"], [`/people/${w().employee.id}`, "person"]]) {
      await page.goto(path);
      await expect(main(page).getByRole("heading", { level: 1 })).toBeVisible();
      await noProblems(page);
      await shot(page, `${name}-${what}`);
    }
    await page.getByRole("button", { name: "New task" }).filter({ visible: true }).first().click();
    await expect(create(page).getByRole("combobox")).toBeFocused();
    await expect(create(page).getByRole("button", { name: /^Project: (Client|Hospital)/ })).toBeVisible();
    await noProblems(page);
    await shot(page, `${name}-create`);
    await page.keyboard.press("Escape");
    await expect(create(page)).toHaveCount(0);
    await page.getByRole("banner").getByRole("button", { name: /Search/ }).click();
    await expect(palette(page).getByRole("group", { name: "Tasks" })).toBeVisible();
    await noProblems(page);
    await shot(page, `${name}-search`);
  });
}

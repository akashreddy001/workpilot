import { expect, test, type Page } from "@playwright/test";

import { interactive, readFixture } from "./fixture";

// The main flows, in a real browser against a production build. Each test
// signs in fresh, so they don't depend on each other's state.

const f = () => readFixture();

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(f().password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/dashboard/);
}

/** A task's panel, on its own page or sliding over another one. */
const panel = (p: Page) => p.locator(".wp-panel");
const props = (p: Page) => panel(p).getByRole("region", { name: "Task details" });
/** The short confirmation after a change. */
const toast = (p: Page) => p.locator(".wp-toast");
async function activity(p: Page) {
  const list = p.getByRole("list", { name: /Activity/ });
  if (!(await list.isVisible())) await panel(p).locator("summary", { hasText: "Activity" }).click();
  return list;
}
/** Submit a task that still has open checklist items. */
async function submitEarly(p: Page) {
  await p.getByRole("button", { name: "Submit early" }).click();
  await p.getByRole("dialog", { name: "Submit for review?" }).getByRole("button", { name: "Submit for review" }).click();
}

test.describe("platform", () => {
  test("health check reports the app and database are up", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok", database: "ok" });
    expect(res.headers()["cache-control"]).toContain("no-store");
  });

  test("every page carries the security headers", async ({ request }) => {
    const res = await request.get("/login");
    const h = res.headers();
    expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(h["content-security-policy"]).toContain("object-src 'none'");
    expect(h["content-security-policy"]).not.toContain("unsafe-eval"); // production build
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["strict-transport-security"]).toContain("max-age=31536000");
    expect(h["x-powered-by"]).toBeUndefined();
  });

  test("the app runs with the CSP enforced (no blocked scripts)", async ({ page }) => {
    const violations: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error" && /Content Security Policy/i.test(m.text())) violations.push(m.text());
    });
    await signIn(page, f().owner.email);
    await page.goto(`/tasks/${f().taskId}`);
    await expect(page.getByRole("heading", { name: "Prepare launch notes" })).toBeVisible();
    expect(violations).toEqual([]);
  });
});

test.describe("sign-in", () => {
  test("signed-out visitors are sent to sign in, then back", async ({ page }) => {
    await page.goto("/tasks");
    await expect(page).toHaveURL(/\/login\?next=%2Ftasks/);
  });

  test("a wrong password gets one neutral message", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(f().owner.email);
    await page.getByLabel("Password", { exact: true }).fill("definitely-not-it");
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page.getByRole("main").getByRole("alert")).toHaveText(/Incorrect email or password/);
  });
});

test.describe("working on a task", () => {
  test("employee starts work, comments with a mention; owner is notified and sees it in history", async ({ page, browser }) => {
    await signIn(page, f().employee.email);
    await page.goto(`/tasks/${f().taskId}`);
    await page.getByRole("button", { name: "Start working" }).click();
    await expect(await activity(page)).toContainText("changed the status from To do to In progress");

    const box = page.getByRole("combobox", { name: /add a comment/i });
    await box.fill("Draft is ready, ");
    await box.pressSequentially("@oli");
    await page.getByRole("option", { name: /Olive Owner/ }).click();
    await box.pressSequentially("can you review?");
    await page.getByRole("button", { name: "Send comment" }).click();
    await expect(page.getByRole("list", { name: "Comments" })).toContainText("@Olive Owner can you review?");

    // The owner, in a separate session, gets a mention notification.
    const ownerCtx = await browser.newContext();
    const owner = await ownerCtx.newPage();
    await signIn(owner, f().owner.email);
    await owner.goto("/notifications?filter=unread");
    await expect(owner.getByRole("main")).toContainText("Ezra Employee mentioned you");
    await expect(owner.getByRole("main")).toContainText("@Olive Owner can you review?");
    await owner.goto("/activity");
    await expect(owner.getByRole("main")).toContainText("Ezra Employee commented on");
    await ownerCtx.close();
  });

  test("review: submitted, sent back with feedback, resubmitted, approved by another person (0015)", async ({ page, browser }) => {
    const url = `/tasks/${f().reviewTaskId}`;
    const review = panel;
    // Employee: start and submit.
    await signIn(page, f().employee.email);
    await page.goto(url);
    await page.getByRole("button", { name: "Start working" }).click();
    await page.getByRole("button", { name: "Submit for review" }).click();
    await expect(await activity(page)).toContainText("submitted this task for review");
    await expect(review(page)).toContainText("Awaiting review. It’s locked until another reviewer responds.");
    await expect(review(page).getByRole("button", { name: /Withdraw|Back to To do/ })).toHaveCount(0);
    await expect(review(page).getByRole("button", { name: "Approve" })).toHaveCount(0);

    // Admin: it's in their queue; sending it back needs feedback.
    const admCtx = await browser.newContext();
    const adm = await admCtx.newPage();
    await signIn(adm, f().admin.email);
    await expect(adm.getByRole("main")).toContainText("to review");
    await expect(adm.getByRole("main").getByRole("link", { name: "Collect sign-offs", exact: true })).toBeVisible();
    await adm.goto(url);
    await review(adm).getByRole("button", { name: "Request changes" }).click();
    const feedback = review(adm).getByLabel("Feedback (required)");
    await expect(review(adm).getByRole("button", { name: "Send back" })).toBeDisabled();
    await feedback.fill("Please attach the signed sign-off sheet");
    await review(adm).getByRole("button", { name: "Send back" }).click();
    await expect(toast(adm)).toHaveText("Sent back to Ezra, In progress");
    await expect(review(adm).getByRole("region", { name: "Review history" })).toContainText("You asked for changes, back to In progress");
    // The admin's own submitted task: no review buttons for them.
    await adm.goto(`/tasks/${f().adminTaskId}`);
    await expect(review(adm)).toContainText("until another reviewer responds");
    await expect(review(adm).getByRole("button", { name: /Approve|Request changes/ })).toHaveCount(0);
    await admCtx.close();

    // Employee: sees the feedback (notification, dashboard, task) and resubmits.
    await page.goto("/notifications?filter=unread");
    await expect(page.getByRole("main")).toContainText("Ada Admin asked for changes");
    await expect(page.getByRole("main")).toContainText("Please attach the signed sign-off sheet");
    await page.goto("/dashboard");
    await expect(page.getByRole("main")).toContainText("Ada: Please attach the signed sign-off sheet");
    await page.goto(url);
    await expect(review(page).getByRole("note")).toContainText("Please attach the signed sign-off sheet");
    await page.getByRole("button", { name: "Submit for review" }).click();
    await expect(page.getByText("Awaiting review. It’s locked until another reviewer responds.")).toBeVisible();

    // Owner: approves.
    const ownCtx = await browser.newContext();
    const own = await ownCtx.newPage();
    await signIn(own, f().owner.email);
    await own.goto(url);
    await review(own).getByRole("button", { name: "Approve", exact: true }).click();
    await expect(toast(own)).toHaveText("Approved “Collect sign-offs”");
    await expect(props(own)).toContainText("Done");
    await expect(review(own).getByRole("button", { name: "Reopen", exact: true })).toBeVisible();
    await ownCtx.close();

    // Employee: told it was approved; history shows both decisions.
    await page.goto("/notifications?filter=unread");
    await expect(page.getByRole("main")).toContainText("Olive Owner approved your work");
    await page.goto(url);
    await expect(await activity(page)).toContainText("approved this task");
    await expect(await activity(page)).toContainText("requested changes: “Please attach the signed sign-off sheet”");
  });

  test("a manager reviews their department's work: changes to To do, resume, resubmit, approve (0024)", async ({ page, browser }) => {
    const url = `/tasks/${f().managerReviewTaskId}`;
    const side = panel;
    const tick = (p: Page) => p.getByRole("checkbox", { name: "Compare the totals" });
    const addFile = (p: Page) => p.locator('input[type="file"]');

    // Employee: starts and submits; then everything is locked for them.
    await signIn(page, f().employee.email);
    await page.goto(url);
    await page.getByRole("button", { name: "Start working" }).click();
    await expect(page.getByRole("button", { name: "Submit early" })).toBeVisible();
    await expect(tick(page)).toBeEnabled();
    await expect(addFile(page)).toHaveCount(1);
    await submitEarly(page);
    await expect(side(page)).toContainText("Awaiting review. It’s locked until another reviewer responds.");
    await expect(side(page).getByRole("button", { name: /^(?!Send comment)/ })).toHaveCount(0);
    await expect(tick(page)).toBeDisabled();
    await expect(addFile(page)).toHaveCount(0);
    await page.goto("/tasks?layout=board");
    const card = page.getByRole("region", { name: /^In review/ }).getByRole("listitem").filter({ hasText: "Check the budget" });
    await expect(card).toContainText("Awaiting review");
    await expect(card.getByRole("button")).toHaveCount(0);
    await expect(card).toHaveAttribute("draggable", "false");

    // Manager: told about it, finds it in their queue, returns it to To do.
    const ctx = await browser.newContext();
    const mgr = await ctx.newPage();
    await signIn(mgr, f().manager.email);
    await expect(mgr.getByRole("main")).toContainText("to review");
    await expect(mgr.getByRole("main").getByRole("link", { name: "Check the budget", exact: true })).toBeVisible();
    await mgr.goto("/tasks?view=review");
    await expect(mgr.getByRole("main")).toContainText("Check the budget");
    await mgr.goto(url);
    await expect(mgr.getByRole("button", { name: /Edit|Delete/ })).toHaveCount(0);
    await side(mgr).getByRole("button", { name: "Request changes" }).click();
    await expect(side(mgr).getByRole("radio", { name: "In progress" })).toBeChecked();
    await side(mgr).getByLabel("Feedback (required)").fill("Use the November totals");
    await side(mgr).getByText("To do", { exact: true }).last().click();
    await side(mgr).getByRole("button", { name: "Send back" }).click();
    await expect(toast(mgr)).toHaveText("Sent back to Ezra, To do");
    await expect(side(mgr)).toContainText("You asked for changes, back to To do");

    // Employee: gets the feedback, everything unlocks, and they resubmit.
    await page.goto("/notifications?filter=unread");
    await expect(page.getByRole("main")).toContainText("Use the November totals");
    await page.goto(url);
    await expect(side(page).getByRole("note")).toContainText("Use the November totals");
    await page.getByRole("button", { name: "Start working" }).click();
    await expect(addFile(page)).toHaveCount(1);
    await tick(page).check();
    await page.getByRole("button", { name: "Submit for review" }).click();
    await expect(tick(page)).toBeDisabled();

    // Manager: approves. Reopening stays with owners and admins.
    await mgr.goto(url);
    await side(mgr).getByRole("button", { name: "Approve", exact: true }).click();
    await expect(toast(mgr)).toHaveText("Approved “Check the budget”");
    await expect(side(mgr).getByRole("button", { name: /Reopen/ })).toHaveCount(0);
    await ctx.close();
  });

  test("a manager with access to another department's project sees its submitted task but can't review it (0024)", async ({ page }) => {
    await signIn(page, f().manager.email);
    await page.goto("/tasks?view=review");
    await expect(page.getByRole("main")).not.toContainText("Research findings");
    await page.goto(`/tasks/${f().sharedReviewTaskId}`);
    await expect(page.getByRole("heading", { name: "Research findings" })).toBeVisible();
    const side = panel(page);
    await expect(side).toContainText("Waiting for a reviewer.");
    await expect(side.getByRole("button", { name: /Approve|Request changes/ })).toHaveCount(0);
  });

  test("a manager can't review an admin's task, even in their own department (0026)", async ({ page }) => {
    await signIn(page, f().manager.email);
    // Today: nothing for them to review; the task is only listed as waiting for someone else.
    await expect(page.getByRole("main")).toContainText("No reviews waiting");
    await page.goto("/tasks?view=review");
    await expect(page.getByRole("heading", { name: "Tasks", level: 1 })).toBeVisible();
    await expect(page.getByRole("main")).not.toContainText("Admin quarterly summary");
    await page.goto(`/tasks/${f().adminTaskId}`);
    await expect(page.getByRole("heading", { name: "Admin quarterly summary" })).toBeVisible();
    const side = panel(page);
    await expect(side).toContainText("Waiting for a reviewer.");
    await expect(side.getByRole("button", { name: /Approve|Request changes/ })).toHaveCount(0);
  });

  test("attach a file (browser to Storage, allowed by the CSP) and download it", async ({ page }) => {
    await signIn(page, f().employee.email);
    await page.goto(`/tasks/${f().taskId}`);
    await interactive(page.locator('input[type="file"]'));
    await page.locator('input[type="file"]').setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("launch notes v1") });
    const list = page.getByRole("list", { name: "Attachments" });
    await expect(list.getByRole("link", { name: "notes.txt", exact: true })).toBeVisible();
    const res = await page.request.get(await list.getByRole("link", { name: "notes.txt", exact: true }).getAttribute("href") as string);
    expect(res.status()).toBe(200);
    expect(await res.text()).toBe("launch notes v1");
  });

  test("board: move a card with the keyboard", async ({ page }) => {
    await signIn(page, f().employee.email);
    await page.goto("/tasks?layout=board");
    const right = page.getByRole("button", { name: new RegExp(`Move ${f().taskKey} to In review`) });
    await right.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: "Moved" })).toHaveText(`Moved ${f().taskKey} to In review.`);
    await page.reload();
    await expect(page.getByRole("region", { name: /^In review, 1 task/ })).toContainText("Prepare launch notes");
  });

  test("the old My week address opens Today", async ({ page }) => {
    await signIn(page, f().employee.email);
    await page.goto("/my-week");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("main")).toContainText("Prepare launch notes");
  });
});

test.describe("email links (work without any email provider)", () => {
  test("an unconfirmed account is told to confirm, and can ask for a new link", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(f().unconfirmed.email);
    await page.getByLabel("Password", { exact: true }).fill(f().password);
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText("Confirm your email first");
    await expect(page).toHaveURL(/\/login/);
    await page.getByRole("button", { name: "Send the confirmation email again" }).click();
    // Neutral answer: the same whether or not the address has an account.
    await expect(page.getByRole("main").getByRole("status")).toContainText("If " + f().unconfirmed.email + " has an account waiting to be confirmed");
    await expect(page).not.toHaveURL(/itest/); // the email never goes into the URL
  });

  test("the resend page gives the same answer for an unknown address", async ({ page }) => {
    await page.goto("/resend-confirmation");
    const nobody = `e2e-nobody-${f().run}@itest.workpilot.test`;
    await page.getByLabel("Email").fill(nobody);
    await page.getByRole("button", { name: "Send confirmation email" }).click();
    await expect(page.getByRole("main").getByRole("status")).toContainText(`If ${nobody} has an account waiting to be confirmed`);
  });

  test("a bad or expired link lands on a page with ways forward, never off-site", async ({ page }) => {
    await page.goto("/auth/confirm?token_hash=0000-not-a-token&type=email&next=https%3A%2F%2Fevil.example");
    await expect(page).toHaveURL(/\/auth\/error\?reason=(expired|invalid)$/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("That link");
    await expect(page.getByRole("link", { name: "Send a new confirmation link" })).toHaveAttribute("href", "/resend-confirmation");
    await expect(page.getByRole("link", { name: "Send a new password-reset link" })).toHaveAttribute("href", "/forgot-password");

    await page.goto("/auth/confirm?token_hash=x&type=magiclink");
    await expect(page).toHaveURL(/\/auth\/error\?reason=invalid$/);
  });
});

test.describe("everyday workflows (Stage 9)", () => {
  test("unknown pages get the WorkPilot 404 page", async ({ page }) => {
    const res = await page.goto("/no-such-page");
    expect(res?.status()).toBe(404);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
    await expect(page.getByRole("link", { name: "Go to Today" })).toHaveAttribute("href", "/dashboard");
  });

  test("the getting-started checklist is gone once every step is done", async ({ page }) => {
    // The fixture has people, projects, tasks and (phase 3) departments: all four steps.
    await signIn(page, f().owner.email);
    await expect(page.getByRole("heading", { name: /^Good (morning|afternoon|evening), Olive$/ })).toBeVisible();
    await expect(page.getByRole("main").getByText("Get your workspace ready")).toHaveCount(0);
  });

  test("owners see how to hand over ownership instead of a leave button", async ({ page }) => {
    await signIn(page, f().owner.email);
    await page.goto("/account");
    await expect(page.getByRole("main")).toContainText("You're an owner, so you can't leave yet");
    await expect(page.getByRole("button", { name: "Leave workspace" })).toHaveCount(0);

    // Granting ownership asks for an explicit confirmation.
    await page.goto(`/people/${f().employee.id}`);
    await page.getByLabel("Role").selectOption("owner");
    await expect(page.getByRole("checkbox", { name: /Make .* an owner/ })).toBeVisible();
  });

  test("an owner with a fellow owner steps down to admin, and can then leave", async ({ page }) => {
    await signIn(page, f().coowner.email);
    await page.goto("/account");
    await expect(page.getByRole("main")).toContainText("Other owners now: Olive Owner");
    await page.getByRole("button", { name: "Step down to admin" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Step down", exact: true }).click();
    await expect(page).toHaveURL(/\/account\?notice=stepped-down$/);
    await expect(page.getByRole("main").getByRole("status").first()).toContainText("You stepped down and are now an admin");
    await expect(page.getByRole("button", { name: "Leave workspace" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Step down to admin" })).toHaveCount(0);
  });

  test("an employee leaves the workspace after typing its name", async ({ page }) => {
    await signIn(page, f().leaver.email);
    await page.goto("/account");
    await page.getByRole("button", { name: "Leave workspace" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(/Type .* to confirm/).fill("wrong name");
    await dialog.getByRole("button", { name: "Leave workspace" }).click();
    await expect(dialog.getByRole("alert")).toContainText("Type the workspace name");
    await dialog.getByLabel(/Type .* to confirm/).fill(`E2E ${f().run}`);
    await dialog.getByRole("button", { name: "Leave workspace" }).click();
    await expect(page).toHaveURL(/\/onboarding/);
    await expect(page.getByRole("status")).toContainText("not part of a workspace");
  });
});

test.describe("reports (Stage 10)", () => {
  test("the owner sees the reports: stats, chart, workload, projects and overdue work", async ({ page }) => {
    await signIn(page, f().owner.email);
    await page.locator("header button[aria-haspopup=menu]").click();
    await page.getByRole("menuitem", { name: "Reports" }).click();
    await expect(page).toHaveURL(/\/reports$/);
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { level: 1 })).toHaveText("Reports");
    for (const title of ["Tasks completed per week", "Workload per person", "Project progress", "Overdue tasks"]) {
      await expect(main.getByRole("heading", { name: title, exact: true })).toBeVisible();
    }
    // The employee's open task (due tomorrow) counts as "due in 7 days" and appears in their workload row.
    await expect(main.getByRole("table", { name: "Workload per person" })).toContainText("Ezra Employee");
    await expect(main.getByRole("link", { name: "End to end" })).toBeVisible();
  });

  test("filters go into the URL, and the CSV download keeps them", async ({ page }) => {
    await signIn(page, f().owner.email);
    await page.goto("/reports");
    await page.getByRole("button", { name: /^Filter/ }).click();
    await page.getByLabel("Period").selectOption("4w");
    await page.getByRole("combobox", { name: "Project" }).selectOption({ label: "E2E · End to end" });
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(new RegExp(`project=${f().projectId}`));
    await expect(page).toHaveURL(/period=4w/);
    await expect(page.getByRole("main")).toContainText("filtered to End to end");

    const csvLink = page.getByRole("link", { name: "Workload CSV" });
    await expect(csvLink).toHaveAttribute("href", `/reports/export?project=${f().projectId}&period=4w`);
    const [download] = await Promise.all([page.waitForEvent("download"), csvLink.click()]);
    expect(download.suggestedFilename()).toMatch(/^workpilot-workload-e2e-[0-9a-f]{8}-\d{4}-\d{2}-\d{2}\.csv$/);
    const body = await (await download.createReadStream()).toArray().then((c) => Buffer.concat(c).toString("utf8"));
    expect(body.startsWith("﻿Name,Role,Department,Open,Overdue,Due in the next 7 days,Completed in period\r\n")).toBe(true);
    // Ezra: the launch-notes task open; the review test's task approved (completed this period).
    expect(body).toContain("Ezra Employee,Employee,Delivery,1,0,1,1");
  });

  test("employees don't get reports or the CSV", async ({ page }) => {
    await signIn(page, f().employee.email);
    await expect(page.getByRole("link", { name: "Reports" })).toHaveCount(0);
    await page.goto("/reports");
    await expect(page.getByRole("main")).toContainText("Only managers, admins and owners can see reports");
    const res = await page.request.get("/reports/export");
    expect(res.status()).toBe(403);
  });
});

test.describe("checklists and labels (Stage 11)", () => {
  test("an owner shapes a checklist (add, rename, reorder, delete); the assignee ticks it (0013)", async ({ page, browser }) => {
    await signIn(page, f().owner.email);
    await page.goto(`/tasks/${f().taskId}`);
    const add = page.getByLabel("New checklist item");
    for (const item of ["Collect screenshots", "Write intro", "Proofread"]) {
      await add.fill(item);
      await page.getByRole("button", { name: "Add", exact: true }).click();
      await expect(page.getByText(item, { exact: true })).toBeVisible();
    }
    await expect(page.getByLabel("New checklist item")).toHaveValue("");

    await page.getByRole("button", { name: 'Actions for "Write intro"' }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await page.getByLabel("Item text").fill("Write the intro");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Write the intro", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: 'Actions for "Proofread"' }).click();
    await page.getByRole("menuitem", { name: "Move up" }).click();
    await expect(page.locator("li label").filter({ hasText: /^(Collect screenshots|Write the intro|Proofread)$/ })).toHaveText(["Collect screenshots", "Proofread", "Write the intro"]);

    await page.getByRole("button", { name: 'Actions for "Write the intro"' }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await expect(page.getByText("Write the intro", { exact: true })).toHaveCount(0);

    // The board test submitted this task, and submitted work is locked for its
    // assignee (0024): send it back first.
    const side = panel(page);
    if (await side.getByRole("button", { name: "Request changes" }).count()) {
      await side.getByRole("button", { name: "Request changes" }).click();
      await side.getByLabel("Feedback (required)").fill("Tick off the new items");
      await side.getByRole("button", { name: "Send back" }).click();
      await expect(toast(page)).toContainText("Sent back to Ezra");
    }

    // The assignee ticks items off, but can't add, rename, reorder or delete.
    const ctx = await browser.newContext();
    const emp = await ctx.newPage();
    await signIn(emp, f().employee.email);
    await emp.goto(`/tasks/${f().taskId}`);
    await expect(emp.getByLabel("New checklist item")).toHaveCount(0);
    await expect(emp.getByRole("button", { name: /^Actions for / })).toHaveCount(0);
    await emp.getByRole("checkbox", { name: "Collect screenshots" }).check();
    await expect(emp.getByText("1 of 2 done")).toBeVisible();
    await expect(emp.getByText(/Done by Ezra Employee/)).toBeVisible();
    // Everything was saved.
    await emp.reload();
    await expect(emp.getByText("1 of 2 done")).toBeVisible();
    await expect(emp.getByRole("checkbox", { name: "Collect screenshots" })).toBeChecked();
    await ctx.close();
  });

  test("a colleague who isn't on the task can't open it at all (phase 3)", async ({ page }) => {
    await signIn(page, f().longmail.email);
    await page.goto(`/tasks/${f().taskId}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
    await expect(page.getByText("Prepare launch notes")).toHaveCount(0);
  });

  test("phase 3: employees see only their own work; managers their department; emails stay private", async ({ page, browser }) => {
    // Employee: no People directory, no colleagues' tasks, no project description.
    await signIn(page, f().employee.email);
    // Both tab lists (desktop and phone) are in the page; neither may offer Team.
    await expect(page.locator(".wp-seg a")).toHaveText(["Today", /^Inbox/, "Projects"]);
    await expect(page.locator(".wp-tabbar a")).toHaveText(["Today", /^Inbox/, "Projects"]);
    await page.goto("/people");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
    await page.goto(`/projects/${f().otherProjectId}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
    await page.goto(`/projects/${f().projectId}`);
    await expect(page.getByRole("heading", { name: "End to end", level: 1 })).toBeVisible();
    await expect(page.getByText("Internal launch plan")).toHaveCount(0);
    await page.goto("/tasks?view=all");
    await expect(page.getByRole("link", { name: "Interview users", exact: true })).toHaveCount(0);

    // Manager (Delivery): sees the department's project and description, no emails, not Research.
    const mgrCtx = await browser.newContext();
    const mgr = await mgrCtx.newPage();
    await signIn(mgr, f().manager.email);
    await mgr.goto(`/projects/${f().projectId}`);
    await expect(mgr.getByText("Internal launch plan")).toBeVisible();
    await mgr.goto(`/projects/${f().otherProjectId}`);
    await expect(mgr.getByRole("heading", { level: 1 })).toHaveText("Page not found");
    await mgr.goto(`/people/${f().employee.id}`);
    await expect(mgr.getByRole("heading", { name: f().employee.name })).toBeVisible();
    await expect(mgr.getByText(f().employee.email)).toHaveCount(0);

    // Admin gives the manager access to Research; the manager then sees it.
    const admCtx = await browser.newContext();
    const adm = await admCtx.newPage();
    await signIn(adm, f().admin.email);
    await adm.goto(`/projects/${f().otherProjectId}`);
    await adm.getByText("Access from other departments").click();
    await adm.getByLabel("Manager").selectOption({ label: `${f().manager.name} (Delivery)` });
    await adm.getByRole("button", { name: "Give access" }).click();
    await expect(adm.getByRole("main").getByRole("status")).toHaveText("Access given.");
    await expect(adm.getByRole("list", { name: "Managers with access" })).toContainText(f().manager.name);
    await mgr.goto(`/projects/${f().otherProjectId}`);
    await expect(mgr.getByRole("heading", { name: "Research study", level: 1 })).toBeVisible();
    await expect(mgr.getByRole("link", { name: "Interview users", exact: true })).toBeVisible();
    // ...and takes it back.
    await adm.getByRole("button", { name: `Remove ${f().manager.name}'s access` }).click();
    await expect(adm.getByRole("main").getByRole("status")).toHaveText("Access removed.");
    await mgr.goto(`/projects/${f().otherProjectId}`);
    await expect(mgr.getByRole("heading", { level: 1 })).toHaveText("Page not found");
    // The admin sees emails.
    await adm.goto(`/people/${f().employee.id}`);
    await expect(adm.getByRole("link", { name: f().employee.email })).toBeVisible();
    await admCtx.close();
    await mgrCtx.close();
  });

  test("an owner creates a label, puts it on a task, and filters the list and board by it", async ({ page }) => {
    await signIn(page, f().owner.email);
    await page.goto("/labels");
    await page.getByLabel("New label").fill("Launch");
    await page.getByText("Purple", { exact: true }).locator("..").click();
    await page.getByRole("button", { name: "Create label" }).click();
    await expect(page.getByRole("main").getByText('Created "Launch".')).toBeVisible();

    await page.goto(`/tasks/${f().taskId}`);
    await page.getByRole("button", { name: "Edit labels" }).click();
    await page.getByRole("dialog").getByRole("checkbox", { name: /Launch/ }).check();
    await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("main").getByText("Launch", { exact: true }).filter({ visible: true })).toHaveCount(1);

    await page.goto("/tasks?view=all");
    await page.getByRole("button", { name: /^Filter/ }).click();
    await page.getByLabel("Label", { exact: true }).selectOption({ label: "Launch" });
    await expect(page).toHaveURL(/label=/);
    await expect(page.getByRole("main").getByRole("link", { name: "Prepare launch notes" })).toBeVisible();
    await expect(page.getByRole("main")).toContainText("1 task");

    await page.goto(page.url().replace("/tasks?", "/tasks?layout=board&"));
    await expect(page.getByRole("main").getByText("Launch", { exact: true }).filter({ visible: true })).toHaveCount(1);
  });
});

test.describe("regression (Stage 12)", () => {
  test("an admin creates, renames and deletes a department", async ({ page }) => {
    await signIn(page, f().owner.email);
    await page.goto("/people/departments");
    await page.getByLabel("New department name").fill("Field Ops");
    await page.getByRole("button", { name: "Add" }).click();
    await expect(page.getByText("Field Ops", { exact: true })).toBeVisible();
    const row = (name: string) => page.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });
    await row("Field Ops").getByRole("button", { name: /Rename/ }).click();
    await page.getByLabel("Department name", { exact: true }).fill("Field Operations");
    await page.getByRole("button", { name: "Save name" }).click();
    await expect(page.getByText("Field Operations", { exact: true })).toBeVisible();
    await row("Field Operations").getByRole("button", { name: /^Delete$/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete department" }).click();
    await expect(page.getByText("Field Operations", { exact: true })).toHaveCount(0);
  });

  test("an owner creates, edits and deletes a project", async ({ page }) => {
    await signIn(page, f().owner.email);
    await page.goto("/projects/new");
    await page.getByLabel("Project name").fill("Regression project");
    await page.getByLabel("Key").fill("REG");
    await page.getByRole("button", { name: /create project/i }).click();
    await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Regression project");
    await page.getByRole("link", { name: "Edit project" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Edit project");
    await page.getByRole("textbox", { name: "Project name" }).fill("Regression project (renamed)");
    await page.getByRole("button", { name: /save/i }).click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Regression project (renamed)");
    await page.getByRole("link", { name: "Edit project" }).click();
    await page.getByRole("button", { name: "Delete project" }).click();
    await page.getByRole("dialog").getByLabel("Type REG to confirm").fill("REG");
    await page.getByRole("dialog").getByRole("button", { name: "Delete permanently" }).click();
    await expect(page).toHaveURL(/\/projects$/);
    // Role queries skip the hidden, kept-alive copies of earlier pages.
    await expect(page.getByRole("link", { name: /Regression project/ })).toHaveCount(0);
  });

  test("an invitation link is created (no email provider) and accepted by the invitee", async ({ page, browser }) => {
    await signIn(page, f().owner.email);
    await page.goto("/people/invites");
    await page.getByLabel("Email address").fill(f().invitee.email);
    await page.getByRole("button", { name: "Create invitation" }).click();
    const link = await page.getByLabel("Invitation link", { exact: true }).inputValue();
    expect(link).toMatch(/\/invite\/[A-Za-z0-9_-]{43}$/);

    const ctx = await browser.newContext();
    const p2 = await ctx.newPage();
    await p2.goto("/login");
    await p2.getByLabel("Email").fill(f().invitee.email);
    await p2.getByLabel("Password", { exact: true }).fill(f().password);
    await p2.getByRole("button", { name: /sign in/i }).click();
    await expect(p2).toHaveURL(/\/onboarding/);
    await p2.goto(new URL(link).pathname);
    await p2.getByRole("button", { name: /^Join / }).click();
    await expect(p2).toHaveURL(/\/dashboard/);
    // The workspace's name is in the account menu.
    await interactive(p2.locator("header button[aria-haspopup=menu]"));
    await p2.locator("header button[aria-haspopup=menu]").click();
    await expect(p2.getByRole("menu")).toContainText(`E2E ${f().run}`);
    await ctx.close();

    await page.goto("/people");
    await expect(page.getByRole("main")).toContainText("Ivan Invitee");
  });

  test("the Super Admin console opens for a platform admin and is refused for an owner", async ({ page, browser }) => {
    await signIn(page, f().owner.email);
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Platform overview" })).toHaveCount(0);

    const ctx = await browser.newContext();
    const p2 = await ctx.newPage();
    await p2.goto("/login");
    await p2.getByLabel("Email").fill(f().superadmin.email);
    await p2.getByLabel("Password", { exact: true }).fill(f().password);
    await p2.getByRole("button", { name: /sign in/i }).click();
    await p2.waitForURL(/\/(dashboard|onboarding)/);
    await p2.goto("/admin");
    await expect(p2.getByRole("heading", { name: "Platform overview" })).toBeVisible();
    await p2.goto("/admin/workspaces");
    await expect(p2.getByRole("main")).toContainText(`E2E ${f().run}`);
    await ctx.close();
  });
});

/** The fixture task is due tomorrow (UTC): next week's calendar when tomorrow is a Monday. */
const dueNextWeek = () => new Date(Date.now() + 86_400_000).getUTCDay() === 1;

test.describe("calendar and bulk edit (R3)", () => {
  test("the calendar shows a task on its due date and opens it", async ({ page }) => {
    await signIn(page, f().employee.email);
    await page.goto("/tasks");
    await page.getByRole("link", { name: "Calendar" }).click();
    await expect(page).toHaveURL(/layout=calendar/);
    await page.getByRole("link", { name: "Week", exact: true }).click();
    await expect(page).toHaveURL(/cal=week/);
    // The task is due tomorrow, which may be next week (on Sundays).
    const chip = page.getByRole("link", { name: new RegExp(`^${f().taskKey} Prepare launch notes`) }).first();
    // Decided from the date, not by looking (the page may still be loading).
    if (dueNextWeek()) await page.getByRole("link", { name: "Next week" }).click();
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(page).toHaveURL(new RegExp(`/tasks/${f().taskId}$`));
  });

  test("on a phone the calendar is an agenda, with no sideways scrolling", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await signIn(page, f().employee.email);
    await page.goto("/tasks?layout=calendar&cal=week");
    if (dueNextWeek()) await page.getByRole("link", { name: "Next week" }).click();
    await expect(page.locator("main").getByText("Prepare launch notes").last()).toBeVisible();
    expect(await page.evaluate(() => { window.scrollTo(100, 0); return window.scrollX; })).toBe(0);
  });

  test("an admin bulk-edits the priority of a selected task", async ({ page }) => {
    await signIn(page, f().admin.email);
    await page.goto("/tasks?view=all");
    await page.getByRole("button", { name: "Select" }).click();
    await page.getByRole("checkbox", { name: new RegExp(`^Select ${f().taskKey} `) }).check();
    await expect(page.getByText("1 task selected")).toBeVisible();
    await page.getByLabel("Change").selectOption("priority");
    await page.getByLabel("New priority").selectOption("high");
    await page.getByRole("button", { name: "Apply to 1" }).click();
    await expect(page.getByRole("status").filter({ hasText: "1 task updated." })).toBeVisible();
    // Admins can also delete in bulk.
    await expect(page.getByRole("button", { name: /Delete 0 selected/ })).toHaveCount(1);
    await page.goto(`/tasks/${f().taskId}`);
    await expect(page.getByRole("main")).toContainText("High");
  });

  test("managers and employees get no bulk edit (0013)", async ({ browser }) => {
    for (const who of [f().employee.email, f().manager.email]) {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      await signIn(page, who);
      await page.goto("/tasks?view=all");
      await expect(page.getByRole("heading", { name: "Tasks", level: 1 })).toBeVisible();
      await expect(page.getByRole("button", { name: "Select" })).toHaveCount(0);
      await ctx.close();
    }
  });
});

test.describe("role workflows (Stage 12)", () => {
  // Pages outside the main tabs are in the account menu.
  const openMenu = async (page: Page) => {
    await page.locator("header button[aria-haspopup=menu]").click();
    await expect(page.getByRole("menuitem", { name: "Your account" })).toBeVisible();
    return page.getByRole("menu");
  };

  test("admin: settings without workspace deletion, invitations, reports and exports", async ({ page }) => {
    await signIn(page, f().admin.email);
    const menu = await openMenu(page);
    for (const item of ["Reports", "Activity", "Settings"]) await expect(menu.getByRole("menuitem", { name: item })).toBeVisible();
    await page.goto("/settings");
    await expect(page.getByRole("main")).toContainText("Only the workspace owner can delete the workspace.");
    await expect(page.getByRole("heading", { name: "Delete workspace" })).toHaveCount(0);
    await page.goto("/people/invites");
    await expect(page.getByLabel("Email address")).toBeVisible();
    await page.goto("/reports");
    await expect(page.getByRole("link", { name: "Workload CSV" })).toBeVisible();
    expect((await page.request.get("/people/export")).status()).toBe(200);
    expect((await page.request.get("/tasks/export")).status()).toBe(200);
  });

  test("manager: reports and the activity feed; no projects, labels, task editing, settings, invitations or exports (0013)", async ({ page }) => {
    await signIn(page, f().manager.email);
    const menu = await openMenu(page);
    await expect(menu.getByRole("menuitem", { name: "Reports" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Settings" })).toHaveCount(0);
    // These pages read the user inside a Suspense boundary, so Next.js has
    // already sent HTTP 200 when notFound() runs; what matters is that the
    // not-found page is shown and none of the page's content is.
    for (const [path, content] of [["/settings", "Workspace name"], ["/people/invites", "Email address"]] as const) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 }), path).toHaveText("Page not found");
      await expect(page.getByLabel(content), path).toHaveCount(0);
    }
    await page.goto("/reports");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Reports");
    await expect(page.getByRole("link", { name: "Workload CSV" })).toHaveCount(0);
    for (const path of ["/reports/export", "/tasks/export", "/people/export"]) {
      expect((await page.request.get(path)).status(), path).toBe(403);
    }
    await page.goto("/projects/new");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
    await expect(page.getByLabel("Project name")).toHaveCount(0);
    await page.goto("/labels");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Labels");
    await expect(page.getByLabel("New label")).toHaveCount(0);
    // A task assigned to someone else: read-only for a manager.
    await page.goto(`/tasks/${f().taskId}`);
    await expect(page.getByRole("heading", { name: "Prepare launch notes" })).toBeVisible();
    for (const control of ["Edit details", "Assign", "Edit labels", "Delete task", "Set"]) {
      await expect(page.getByRole("button", { name: control, exact: true }), control).toHaveCount(0);
    }
    await expect(page.getByLabel("New checklist item")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^(Status|Due date|Priority)/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Start working|Submit/ })).toHaveCount(0);
  });

  test("employee: no project creation, label management or reports", async ({ page }) => {
    await signIn(page, f().employee.email);
    await page.goto("/projects/new");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
    await expect(page.getByLabel("Project name")).toHaveCount(0);
    await page.goto("/labels");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Labels");
    await expect(page.getByLabel("New label")).toHaveCount(0);
    await page.goto("/reports");
    await expect(page.getByRole("main")).toContainText("Only managers, admins and owners can see reports");
  });
});

test.describe("layout on phones", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("long email addresses and names never push past the edge", async ({ page }) => {
    await signIn(page, f().owner.email);
    // Neither the page nor the main content area may be wider than the screen.
    const noSideScroll = async () => {
      const widths = await page.evaluate(() => {
        const main = document.querySelector("main")!;
        return { page: document.documentElement.scrollWidth, main: main.scrollWidth, mainBox: main.clientWidth, screen: window.innerWidth };
      });
      expect(widths.page).toBeLessThanOrEqual(widths.screen);
      expect(widths.main).toBeLessThanOrEqual(widths.mainBox);
    };

    // Profile card: the email cell must end inside the card.
    await page.goto(`/people/${f().longmail.id}`);
    const email = page.getByRole("link", { name: f().longmail.email });
    await expect(email).toBeVisible();
    const fits = await email.evaluate((a) => {
      const cell = a.closest("dd")!.getBoundingClientRect();
      const card = a.closest("section")!.getBoundingClientRect();
      return cell.right <= card.right - 8;
    });
    expect(fits).toBe(true);
    await noSideScroll();

    for (const path of ["/people", "/reports", "/account", "/dashboard"]) {
      await page.goto(path);
      await expect(page.getByRole("main")).toBeVisible();
      await noSideScroll();
    }
  });
});

test.describe("permissions", () => {
  test("someone who signs up without an invitation can't create a workspace", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(f().newcomer.email);
    await page.getByLabel("Password", { exact: true }).fill(f().password);
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page).toHaveURL(/\/onboarding/);
    await expect(page.getByRole("main").getByRole("status")).toContainText("Ask your WorkPilot admin to send you an invitation");
    await expect(page.getByLabel(/workspace name/i)).toHaveCount(0);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);
  });

  test("employees don't get the export or the workspace feed", async ({ page }) => {
    await signIn(page, f().employee.email);
    await page.goto("/tasks");
    await expect(page.getByRole("link", { name: /export csv/i })).toHaveCount(0);
    expect((await page.request.get("/tasks/export")).status()).toBe(403);
    expect((await page.request.get("/people/export")).status()).toBe(403);
    await page.goto("/activity");
    await expect(page.getByRole("main")).toContainText("Only managers, admins and owners can see the workspace feed");
  });

  test("owners download a CSV of tasks", async ({ page }) => {
    await signIn(page, f().owner.email);
    await page.goto("/tasks");
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: /export csv/i }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe(`workpilot-tasks-${f().workspaceSlug}-${new Date().toISOString().slice(0, 10)}.csv`);
    const body = await (await file.createReadStream()).toArray();
    const text = Buffer.concat(body).toString("utf8");
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).toContain(`${f().taskKey},Prepare launch notes,End to end`);
    expect(text.split("\r\n")[0]).toMatch(/,Labels,Checklist$/);
  });
});

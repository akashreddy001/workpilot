import { describe, expect, it } from "vitest";

import { composeDigest, digestHour, MAX_PER_SECTION, type DigestItem } from "./digest-logic";

const item = (over: Partial<DigestItem>): DigestItem => ({
  workspaceName: "Acme", section: "today", taskId: "t1", taskKey: "WEB-1", taskTitle: "Fix login", dueDate: "2026-12-14", ...over,
});
const compose = (items: DigestItem[]) => composeDigest({ items, origin: "https://app.test", accountUrl: "https://app.test/account" });

describe("daily digest wording", () => {
  it("nothing to report: no email", () => {
    expect(compose([])).toBeNull();
  });

  it("subject counts each section; body lists tasks with links and the opt-out", () => {
    const d = compose([
      item({ section: "overdue", taskId: "a", taskKey: "WEB-1", dueDate: "2026-12-10" }),
      item({ section: "today", taskId: "b", taskKey: "WEB-2" }),
      item({ section: "review", taskId: "c", taskKey: "WEB-3", dueDate: null }),
    ])!;
    expect(d.subject).toBe("Your WorkPilot day: 1 overdue, 1 due today, 1 task to review");
    expect(d.text).toContain("Workspace: Acme");
    expect(d.text).toContain("Overdue (1)\n- WEB-1 Fix login (due Dec 10)\n  https://app.test/tasks/a");
    expect(d.text).toContain("Due today (1)\n- WEB-2 Fix login\n");
    expect(d.text).toContain("Waiting for your review (1)");
    expect(d.text).toContain("Turn it off: https://app.test/account");
  });

  it("groups by workspace when there are several, and keeps titles on one line", () => {
    const d = compose([item({ workspaceName: "A", taskTitle: "Line\r\nBreak" }), item({ workspaceName: "B", taskId: "t2" })])!;
    expect(d.text).toContain("== A ==");
    expect(d.text).toContain("== B ==");
    expect(d.text).toContain("WEB-1 Line Break");
    expect(d.subject).not.toMatch(/[\r\n]/);
  });

  it("shows at most 10 per section and counts the rest", () => {
    const many = Array.from({ length: MAX_PER_SECTION + 3 }, (_, i) => item({ section: "week", taskId: `t${i}`, taskKey: `WEB-${i}` }));
    const d = compose(many)!;
    expect(d.text.match(/^- WEB-/gm)).toHaveLength(MAX_PER_SECTION);
    expect(d.text).toContain("…and 3 more in WorkPilot");
  });

  it("digest hour defaults to 2 UTC and accepts 0-23", () => {
    expect(digestHour(undefined)).toBe(2);
    expect(digestHour("")).toBe(2);
    expect(digestHour("24")).toBe(2);
    expect(digestHour("0")).toBe(0);
    expect(digestHour("13")).toBe(13);
  });
});

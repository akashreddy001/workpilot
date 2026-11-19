import { describe, expect, it } from "vitest";

import { describeNotification } from "./format";
import { decodeMentions, encodeMentions, extractMentionIds, mentionToken, previewText, splitMentions } from "./mentions";

const A = "aaaaaaaa-1111-4111-8111-111111111111";
const B = "bbbbbbbb-2222-4222-8222-222222222222";

describe("mentions", () => {
  it("extracts distinct ids in order, case-insensitively", () => {
    expect(extractMentionIds(`<@${A}> hi <@${B.toUpperCase()}> <@${A}>`)).toEqual([A, B]);
    expect(extractMentionIds("no mentions, <@not-a-uuid>, @Ann")).toEqual([]);
  });

  it("encodes only known people, longest name first, at word boundaries", () => {
    const people = [
      { userId: A, name: "Ann" },
      { userId: B, name: "Ann Lee" },
    ];
    expect(encodeMentions("@Ann Lee and @Ann, not @Annie or @Bob", people)).toBe(
      `${mentionToken(B)} and ${mentionToken(A)}, not @Annie or @Bob`,
    );
    expect(encodeMentions("email ann@example.com", people)).toBe("email ann@example.com");
    expect(encodeMentions("@Ann", [])).toBe("@Ann");
  });

  it("names with regex characters are matched literally", () => {
    expect(encodeMentions("@J. (Jo)+ hi", [{ userId: A, name: "J. (Jo)+" }])).toBe(`${mentionToken(A)} hi`);
  });

  it("round-trips through decode", () => {
    const names = new Map([[A, "Ann"], [B, "Ann Lee"]]);
    const people = [...names].map(([userId, name]) => ({ userId, name }));
    const body = `${mentionToken(B)} ping ${mentionToken(A)}`;
    expect(encodeMentions(decodeMentions(body, names), people)).toBe(body);
    expect(decodeMentions(`<@${"c".repeat(8)}-3333-4333-8333-333333333333>`, names)).toBe("@unknown");
  });

  it("splits into text and mention parts", () => {
    expect(splitMentions(`hi <@${A}>!`)).toEqual([
      { type: "text", text: "hi " },
      { type: "mention", userId: A },
      { type: "text", text: "!" },
    ]);
    expect(splitMentions("")).toEqual([]);
  });

  it("previews collapse whitespace and truncate", () => {
    expect(previewText(`hey\n\n<@${A}>   there`, new Map([[A, "Ann"]]))).toBe("hey @Ann there");
    expect(previewText("x".repeat(200), new Map(), 10)).toBe(`${"x".repeat(9)}…`);
  });
});

describe("describeNotification", () => {
  const base = { actorName: "Nia", taskKey: "WP-3", taskTitle: "Ship it", dueDate: null, preview: null };
  it("says what happened", () => {
    expect(describeNotification({ ...base, type: "task_assigned" }, "2026-01-01").headline).toBe("Nia assigned you WP-3 Ship it");
    expect(describeNotification({ ...base, type: "mention", preview: "hi" }, "2026-01-01")).toEqual({
      headline: "Nia mentioned you on WP-3 Ship it",
      detail: "hi",
    });
    expect(describeNotification({ ...base, actorName: null, type: "task_comment" }, "2026-01-01").headline).toBe(
      "Someone commented on WP-3 Ship it",
    );
  });
  it("due today vs tomorrow", () => {
    expect(describeNotification({ ...base, type: "task_due_soon", dueDate: "2026-01-01" }, "2026-01-01").headline).toBe("WP-3 Ship it is due today");
    expect(describeNotification({ ...base, type: "task_due_soon", dueDate: "2026-01-02" }, "2026-01-01").headline).toBe("WP-3 Ship it is due tomorrow");
  });
});

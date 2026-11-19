// @mentions are stored in comment bodies as <@user-uuid> (the database
// trigger private.notify_task_comment reads the same format). In the comment
// box people see "@Name"; these helpers convert between the two.

const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const TOKEN_RE = new RegExp(`<@(${UUID})>`, "g");

/** Same cap as the database trigger. */
export const MAX_MENTIONS = 20;

export type Mention = { userId: string; name: string };
export type BodyPart = { type: "text"; text: string } | { type: "mention"; userId: string };

export function mentionToken(userId: string) {
  return `<@${userId.toLowerCase()}>`;
}

/** Distinct mentioned user ids, in order of first appearance. */
export function extractMentionIds(body: string): string[] {
  const seen = new Set<string>();
  for (const m of body.matchAll(TOKEN_RE)) seen.add(m[1].toLowerCase());
  return [...seen];
}

/** Split a stored body into text and mention parts, for rendering. */
export function splitMentions(body: string): BodyPart[] {
  const parts: BodyPart[] = [];
  let last = 0;
  for (const m of body.matchAll(TOKEN_RE)) {
    if (m.index > last) parts.push({ type: "text", text: body.slice(last, m.index) });
    parts.push({ type: "mention", userId: m[1].toLowerCase() });
    last = m.index + m[0].length;
  }
  if (last < body.length) parts.push({ type: "text", text: body.slice(last) });
  return parts;
}

/** Stored body -> what the comment box shows ("@Name"). Unknown ids become "@unknown". */
export function decodeMentions(body: string, names: Map<string, string>): string {
  return body.replace(TOKEN_RE, (_, id: string) => `@${names.get(id.toLowerCase()) ?? "unknown"}`);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * What the comment box shows -> stored body. Only "@Name" for people picked
 * from the list (or already mentioned) is converted; longer names first, so
 * "@Ann Lee" wins over "@Ann". A name must be followed by a non-word
 * character or the end of the text.
 */
export function encodeMentions(text: string, mentions: Mention[]): string {
  const byName = new Map<string, string>();
  for (const m of mentions) if (m.name.trim()) byName.set(m.name, m.userId);
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  if (names.length === 0) return text;
  const re = new RegExp(`@(${names.map(escapeRe).join("|")})(?![\\p{L}\\p{N}_])`, "gu");
  return text.replace(re, (_, name: string) => mentionToken(byName.get(name)!));
}

/** Plain-text preview of a stored body, with mentions as "@Name". */
export function previewText(body: string, names: Map<string, string>, max = 140): string {
  const flat = decodeMentions(body, names).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

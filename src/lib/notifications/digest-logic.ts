// Pure rules for the daily digest email (no database, no network), so they
// can be unit tested. The sender that uses them is ./digest.ts.

export type DigestSection = "overdue" | "today" | "week" | "review";

export type DigestItem = {
  workspaceName: string;
  section: DigestSection;
  taskId: string;
  taskKey: string;
  taskTitle: string;
  /** YYYY-MM-DD, or null (review items may have no due date). */
  dueDate: string | null;
};

/** Hour (UTC) after which the day's digests go out. Default 2 (07:30 in India). */
export const DEFAULT_DIGEST_HOUR_UTC = 2;
/** At most this many tasks per section; the rest are counted. */
export const MAX_PER_SECTION = 10;

export function digestHour(raw: string | undefined): number {
  const n = Number(raw);
  return raw !== undefined && raw !== "" && Number.isInteger(n) && n >= 0 && n <= 23 ? n : DEFAULT_DIGEST_HOUR_UTC;
}

const HEADINGS: Record<DigestSection, string> = {
  overdue: "Overdue",
  today: "Due today",
  week: "Due in the next 7 days",
  review: "Waiting for your review",
};
const ORDER: DigestSection[] = ["overdue", "today", "week", "review"];

const fmt = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });
const short = (d: string) => fmt.format(new Date(`${d}T00:00:00Z`));
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Subject and plain-text body, or null when there's nothing to report (no
 * email is sent then). Task keys, titles and links only: no descriptions or
 * comments.
 */
export function composeDigest(input: {
  items: DigestItem[];
  origin: string;
  accountUrl: string;
}): { subject: string; text: string } | null {
  if (input.items.length === 0) return null;
  const count = (s: DigestSection) => input.items.filter((i) => i.section === s).length;

  const parts = [
    count("overdue") && `${count("overdue")} overdue`,
    count("today") && `${count("today")} due today`,
    count("week") && `${count("week")} due this week`,
    count("review") && `${plural(count("review"), "task")} to review`,
  ].filter(Boolean);
  const subject = `Your WorkPilot day: ${parts.join(", ")}`.slice(0, 200);

  const lines: string[] = [];
  const workspaces = [...new Set(input.items.map((i) => i.workspaceName))];
  for (const ws of workspaces) {
    if (workspaces.length > 1) lines.push(`== ${oneLine(ws)} ==`, "");
    for (const section of ORDER) {
      const items = input.items.filter((i) => i.workspaceName === ws && i.section === section);
      if (!items.length) continue;
      lines.push(`${HEADINGS[section]} (${items.length})`);
      for (const i of items.slice(0, MAX_PER_SECTION)) {
        const due = i.dueDate && section !== "today" ? ` (due ${short(i.dueDate)})` : "";
        lines.push(`- ${i.taskKey} ${oneLine(i.taskTitle)}${due}`, `  ${input.origin}/tasks/${i.taskId}`);
      }
      if (items.length > MAX_PER_SECTION) lines.push(`  …and ${items.length - MAX_PER_SECTION} more in WorkPilot`);
      lines.push("");
    }
  }
  if (workspaces.length === 1) lines.unshift(`Workspace: ${oneLine(workspaces[0])}`, "");

  const text = [
    ...lines,
    `Open WorkPilot: ${input.origin}/dashboard`,
    "",
    "--",
    "You're getting this because the daily digest is on for your WorkPilot account.",
    `Turn it off: ${input.accountUrl}`,
  ].join("\n");
  return { subject, text };
}

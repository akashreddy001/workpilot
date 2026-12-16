import "server-only";

import { sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { listByIds } from "@/lib/dashboard/today-queries";

import { isConversation, type InboxTask } from "./inbox-logic";
import { extractMentionIds } from "./mentions";
import { namesFor, type NotificationItem } from "./queries";

const THREAD = 3;

/** The tasks behind a page of notifications, with their latest comments. Runs under RLS. */
export async function inboxDetails(tx: RlsTx, workspaceId: string, items: NotificationItem[]): Promise<{ tasks: Record<string, InboxTask>; names: Record<string, string> }> {
  if (items.length === 0) return { tasks: {}, names: {} };
  const ids = [...new Set(items.map((n) => n.taskId))];
  const talk = items.filter((n) => isConversation(n.type));
  const list = (values: string[]) => sql.join(values.map((v) => sql`${v}::uuid`), sql`, `);
  const [{ tasks }, reviewable, comments] = await Promise.all([
    listByIds(tx, workspaceId, ids),
    tx.execute<{ id: string }>(sql`select id from private.my_reviewable_task_ids() as r(id) where id in (${list(ids)})`),
    talk.length === 0
      ? []
      : tx.execute<{ id: string; taskId: string; authorId: string | null; author: string; at: number; body: string }>(sql`
          select c.id, c.task_id as "taskId", c.author_id as "authorId", coalesce(nullif(btrim(u.name), ''), 'Former member') as author,
            (extract(epoch from c.created_at) * 1000)::float8 as at, c.body
          from (
            select t.*, row_number() over (partition by t.task_id order by t.created_at desc, t.id desc) as n
            from public.task_comments t where t.task_id in (${list([...new Set(talk.map((n) => n.taskId))])})) c
          left join public.users u on u.id = c.author_id
          where c.n <= ${THREAD} or c.id in (${list(talk.flatMap((n) => n.commentId ?? []).concat("00000000-0000-0000-0000-000000000000"))})
          order by c.n desc`),
  ]);
  const mayReview = new Set([...reviewable].map((r) => r.id));
  const names = await namesFor(tx, [...new Set([...comments].flatMap((c) => extractMentionIds(c.body)))]);
  return {
    names: Object.fromEntries(names),
    tasks: Object.fromEntries(
      tasks.map((t) => [
        t.id,
        {
          ...t,
          reviewable: mayReview.has(t.id),
          thread: [...comments].filter((c) => c.taskId === t.id).map((c) => ({ id: c.id, authorId: c.authorId, author: c.author, at: new Date(Number(c.at)).toISOString(), body: c.body })),
        },
      ]),
    ),
  };
}

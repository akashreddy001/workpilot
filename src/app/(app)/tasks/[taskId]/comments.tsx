"use client";

import { ArrowUp, Pencil, Trash2 } from "lucide-react";
import { useActionState, useEffect, useRef, useState } from "react";

import { Avatar } from "@/components/ui/display";
import { Button } from "@/components/ui/button";
import { ActionMessage } from "@/components/ui/feedback";
import { cn } from "@/lib/cn";
import { timeAgo } from "@/lib/dashboard/logic";
import { reducedMotion } from "@/lib/motion";
import { splitMentions, type Mention } from "@/lib/notifications/mentions";

import { addCommentAction, deleteCommentAction, editCommentAction } from "../actions";
import { MentionTextarea } from "./mention-textarea";

type MentionProps = { names: Record<string, string>; mentionable: Mention[] };

export function CommentBody({ body, names }: { body: string; names: Record<string, string> }) {
  return splitMentions(body).map((p, i) =>
    p.type === "text" ? (
      p.text
    ) : (
      <span key={i} className="font-semibold">
        @{names[p.userId] ?? "unknown"}
      </span>
    ),
  );
}

export type CommentView = {
  id: string;
  body: string;
  authorId: string | null;
  authorName: string | null;
  createdAt: string; // ISO, serialisable across the server/client boundary
  edited: boolean;
  canEdit: boolean;
  canDelete: boolean;
};

function CommentItem({ c, mine, names, mentionable }: { c: CommentView; mine: boolean } & MentionProps) {
  const [editing, setEditing] = useState(false);
  const [editState, edit, saving] = useActionState(async (p: Parameters<typeof editCommentAction>[0], fd: FormData) => {
    const r = await editCommentAction(p, fd);
    if (r?.ok) setEditing(false);
    return r;
  }, undefined);
  const [deleteState, remove, deleting] = useActionState(deleteCommentAction, undefined);
  const author = c.authorName ?? "Former member";

  return (
    <li className={cn("wp-msg", mine && "me", editing && "editing")}>
      {!mine && <Avatar name={author} seed={c.authorId ?? undefined} size="sm" />}
      <div className="min-w-0 max-w-[85%]">
        {editing ? (
          <form key={JSON.stringify(editState?.values ?? {})} action={edit} className="mt-2 space-y-2">
            <input type="hidden" name="commentId" value={c.id} />
            <label htmlFor={`edit-${c.id}`} className="sr-only">Edit comment</label>
            <MentionTextarea
              id={`edit-${c.id}`}
              name="body"
              defaultBody={editState?.values?.body ?? c.body}
              mentionable={mentionable}
              names={names}
              rows={3}
              invalid={editState?.fieldErrors?.body}
              autoFocus
            />
            <ActionMessage state={editState?.error || editState?.fieldErrors ? { error: editState.error ?? editState.fieldErrors?.body } : undefined} />
            <div className="flex gap-2">
              <Button type="submit" size="sm" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
            </div>
          </form>
        ) : (
          <div className="wp-bub">
            <small>
              {mine ? <><span className="sr-only">{author}, </span>You</> : author} ·{" "}
              {/* Relative time can differ by a minute between server render and hydration. */}
              <time dateTime={c.createdAt} title={new Date(c.createdAt).toUTCString()} suppressHydrationWarning>{timeAgo(new Date(c.createdAt))}</time>
              {c.edited && " · edited"}
            </small>
            <CommentBody body={c.body} names={names} />
          </div>
        )}
        {!editing && (c.canEdit || c.canDelete) && (
          <div className={cn("wp-msg-acts", mine && "justify-end")}>
            {c.canEdit && (
              <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setEditing(true)}>
                <Pencil aria-hidden /> Edit
              </Button>
            )}
            {c.canDelete && (
              <form action={remove}>
                <input type="hidden" name="commentId" value={c.id} />
                <Button
                  type="submit"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs text-danger hover:bg-danger-soft hover:text-danger"
                  disabled={deleting}
                  onClick={(e) => {
                    if (!window.confirm("Delete this comment?")) e.preventDefault();
                  }}
                >
                  <Trash2 aria-hidden /> Delete
                </Button>
              </form>
            )}
          </div>
        )}
        <ActionMessage state={deleteState?.error ? deleteState : undefined} />
      </div>
    </li>
  );
}

const named = (names: Record<string, string>, mentionable: Mention[]) => ({ ...names, ...Object.fromEntries(mentionable.map((m) => [m.userId, m.name])) });

export function Conversation({ comments, meId, names, mentionable }: { comments: CommentView[]; meId: string } & MentionProps) {
  // Everyone we can name: people already mentioned plus current members.
  const all = named(names, mentionable);
  return (
    <section aria-label="Conversation" className="wp-sec">
      <h2 className="wp-sub">Conversation</h2>
      {comments.length === 0 ? (
        <p className="text-[13px] text-muted">No comments yet.</p>
      ) : (
        <ol aria-label="Comments">
          {comments.map((c) => (
            <CommentItem key={`${c.id}-${c.body}`} c={c} mine={c.authorId === meId} names={all} mentionable={mentionable} />
          ))}
        </ol>
      )}
    </section>
  );
}

/** The comment box at the foot of the panel: Enter sends, Shift+Enter starts a new line. */
export function Composer({ taskId, count, names, mentionable }: { taskId: string; count: number } & MentionProps) {
  const [state, action, pending] = useActionState(addCommentAction, undefined);
  const root = useRef<HTMLDivElement>(null);
  const shown = useRef(count);
  // Bring a comment you just sent into view.
  useEffect(() => {
    if (count > shown.current && state?.ok) {
      root.current?.closest(".wp-panel")?.querySelector("[aria-label=Comments] > li:last-child")?.scrollIntoView({ block: "end", behavior: "smooth" });
    }
    shown.current = count;
  }, [count, state]);
  // Opened to reply: straight to the box, once the panel has slid in.
  useEffect(() => {
    if (window.location.hash !== "#new-comment") return;
    const t = setTimeout(() => document.getElementById("new-comment")?.focus({ preventScroll: true }), reducedMotion() ? 0 : 380);
    return () => clearTimeout(t);
  }, []);
  return (
    <div ref={root}>
      {/* Keyed on the last result so it clears after posting but keeps text after an error. */}
      <form key={state?.ok ? `ok-${count}` : "draft"} action={action} className="wp-compose">
        <input type="hidden" name="taskId" value={taskId} />
        <label htmlFor="new-comment" className="sr-only">Add a comment</label>
        <MentionTextarea
          id="new-comment"
          name="body"
          compact
          placeholder="Comment, or @mention someone"
          defaultBody={state?.ok ? "" : state?.values?.body}
          mentionable={mentionable}
          names={named(names, mentionable)}
          invalid={state?.fieldErrors?.body}
        />
        <button type="submit" className="wp-send" aria-label="Send comment" disabled={pending}><ArrowUp aria-hidden /></button>
      </form>
      <ActionMessage state={state?.error || state?.fieldErrors ? { error: state.error ?? state.fieldErrors?.body } : undefined} className="mt-2" />
    </div>
  );
}

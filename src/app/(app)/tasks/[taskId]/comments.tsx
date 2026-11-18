"use client";

import { MessageSquare, Pencil, Trash2 } from "lucide-react";
import { useActionState, useState } from "react";

import { Avatar } from "@/components/ui/display";
import { Button } from "@/components/ui/button";
import { ActionMessage } from "@/components/ui/feedback";
import { Textarea } from "@/components/ui/field";
import { timeAgo } from "@/lib/dashboard/logic";

import { addCommentAction, deleteCommentAction, editCommentAction } from "../actions";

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

function CommentItem({ c }: { c: CommentView }) {
  const [editing, setEditing] = useState(false);
  const [editState, edit, saving] = useActionState(async (p: Parameters<typeof editCommentAction>[0], fd: FormData) => {
    const r = await editCommentAction(p, fd);
    if (r?.ok) setEditing(false);
    return r;
  }, undefined);
  const [deleteState, remove, deleting] = useActionState(deleteCommentAction, undefined);
  const author = c.authorName ?? "Former member";

  return (
    <li className="flex gap-3">
      <Avatar name={author} seed={c.authorId ?? undefined} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-sm font-medium text-fg">{author}</span>
          {/* Relative time can differ by a minute between server render and hydration. */}
          <time dateTime={c.createdAt} className="text-xs text-subtle" title={new Date(c.createdAt).toUTCString()} suppressHydrationWarning>
            {timeAgo(new Date(c.createdAt))}
          </time>
          {c.edited && <span className="text-xs text-subtle">(edited)</span>}
        </div>
        {editing ? (
          <form key={JSON.stringify(editState?.values ?? {})} action={edit} className="mt-2 space-y-2">
            <input type="hidden" name="commentId" value={c.id} />
            <label htmlFor={`edit-${c.id}`} className="sr-only">Edit comment</label>
            <Textarea
              id={`edit-${c.id}`}
              name="body"
              defaultValue={editState?.values?.body ?? c.body}
              rows={3}
              maxLength={5000}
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
          <div className="mt-1 rounded-lg rounded-tl-none bg-surface-2 px-3 py-2 text-sm whitespace-pre-line break-words text-fg">
            {c.body}
          </div>
        )}
        {!editing && (c.canEdit || c.canDelete) && (
          <div className="mt-1 flex gap-1">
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

export function Comments({ taskId, comments }: { taskId: string; comments: CommentView[] }) {
  const [state, action, pending] = useActionState(addCommentAction, undefined);
  return (
    <div>
      {comments.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-muted">
          <MessageSquare className="size-4" aria-hidden /> No comments yet. Start the conversation.
        </p>
      ) : (
        <ol className="space-y-5" aria-label="Comments">
          {comments.map((c) => (
            <CommentItem key={`${c.id}-${c.body}`} c={c} />
          ))}
        </ol>
      )}
      {/* Composer: keyed on the last result so it clears after posting but keeps text after an error. */}
      <form key={state?.ok ? `ok-${comments.length}` : "draft"} action={action} className="mt-6 space-y-2">
        <input type="hidden" name="taskId" value={taskId} />
        <label htmlFor="new-comment" className="text-sm font-medium text-fg">Add a comment</label>
        <Textarea
          id="new-comment"
          name="body"
          rows={3}
          maxLength={5000}
          placeholder="Share an update, ask a question…"
          defaultValue={state?.ok ? "" : state?.values?.body}
          invalid={state?.fieldErrors?.body}
        />
        <ActionMessage state={state?.error || state?.fieldErrors ? { error: state.error ?? state.fieldErrors?.body } : undefined} />
        <div className="flex justify-end">
          <Button type="submit" disabled={pending}>{pending ? "Posting…" : "Comment"}</Button>
        </div>
      </form>
    </div>
  );
}

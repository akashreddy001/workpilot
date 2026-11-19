"use client";

import { Download, File, FileImage, FileSpreadsheet, FileText, LoaderCircle, Paperclip, Trash2, Upload } from "lucide-react";
import { useActionState, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { ActionMessage } from "@/components/ui/feedback";
import { ACCEPT, ALLOWED_LABEL, BUCKET, MAX_PER_TASK, checkFile, formatBytes } from "@/lib/attachments/rules";
import { timeAgo } from "@/lib/dashboard/logic";
import { getSupabaseEnv } from "@/lib/supabase/env";

import { deleteAttachmentAction, finishUploadAction, startUploadAction } from "./attachment-actions";

export type AttachmentItem = {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  uploaderName: string | null;
  uploadedAt: string; // ISO
  canDelete: boolean;
};

function FileIcon({ type }: { type: string }) {
  const cls = "size-4";
  if (type.startsWith("image/")) return <FileImage className={cls} aria-hidden />;
  if (type === "text/csv" || type.includes("spreadsheet")) return <FileSpreadsheet className={cls} aria-hidden />;
  if (type === "application/pdf" || type.startsWith("text/") || type.includes("wordprocessing")) return <FileText className={cls} aria-hidden />;
  return <File className={cls} aria-hidden />;
}

type Upload = { key: string; name: string; error?: string };

/**
 * Upload goes straight from the browser to Storage with a one-time signed
 * URL from the server (no file bytes pass through our server), then the
 * server confirms it. The type sent to Storage is decided from the file
 * extension (checkFile), the same value the server recorded.
 */
async function uploadOne(taskId: string, file: File): Promise<string | null> {
  const checked = checkFile(file);
  if (!checked.ok) return checked.error;
  const started = await startUploadAction(taskId, { name: file.name, size: file.size });
  if (!started.ok) return started.error;
  const { createClient } = await import("@supabase/supabase-js");
  const { url, publishableKey } = getSupabaseEnv();
  const storage = createClient(url, publishableKey, { auth: { persistSession: false, autoRefreshToken: false } }).storage;
  const body = new Blob([file], { type: started.contentType });
  const { error } = await storage.from(BUCKET).uploadToSignedUrl(started.path, started.token, body, { contentType: started.contentType });
  if (error) {
    console.error("upload failed", error.message);
    return `Couldn't upload “${checked.name}”. ${/size|large/i.test(error.message) ? "It's larger than 10 MB." : "Please try again."}`;
  }
  const finished = await finishUploadAction(started.id);
  return finished.ok ? null : (finished.error ?? "The upload didn't complete.");
}

function AttachmentRow({ a }: { a: AttachmentItem }) {
  const [state, remove, deleting] = useActionState(deleteAttachmentAction, undefined);
  return (
    <li className="py-2.5">
      <div className="flex items-center gap-3">
        <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-muted ring-1 ring-inset ring-line">
          <FileIcon type={a.contentType} />
        </span>
        <div className="min-w-0 flex-1">
          {/* Plain link: the route checks access, then redirects to a short-lived download URL. */}
          <a href={`/attachments/${a.id}`} className="block truncate text-sm font-medium text-fg hover:underline" title={a.fileName}>
            {a.fileName}
          </a>
          <p className="truncate text-xs text-muted">
            {formatBytes(a.sizeBytes)} · {a.uploaderName ?? "Former member"} ·{" "}
            <time dateTime={a.uploadedAt} suppressHydrationWarning>{timeAgo(new Date(a.uploadedAt))}</time>
          </p>
        </div>
        <a
          href={`/attachments/${a.id}`}
          aria-label={`Download ${a.fileName}`}
          className="inline-flex size-8 items-center justify-center rounded-lg text-muted hover:bg-surface-hover hover:text-fg"
        >
          <Download className="size-4" aria-hidden />
        </a>
        {a.canDelete && (
          <form action={remove}>
            <input type="hidden" name="attachmentId" value={a.id} />
            <button
              type="submit"
              disabled={deleting}
              aria-label={`Delete ${a.fileName}`}
              onClick={(e) => {
                if (!window.confirm(`Delete “${a.fileName}”? This can't be undone.`)) e.preventDefault();
              }}
              className="inline-flex size-8 items-center justify-center rounded-lg text-muted hover:bg-danger-soft hover:text-danger disabled:opacity-50"
            >
              {deleting ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Trash2 className="size-4" aria-hidden />}
            </button>
          </form>
        )}
      </div>
      <ActionMessage state={state?.error ? state : undefined} className="mt-2" />
    </li>
  );
}

export function Attachments({ taskId, items, canUpload }: { taskId: string; items: AttachmentItem[]; canUpload: boolean }) {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const busy = uploads.some((u) => !u.error);
  const full = items.length >= MAX_PER_TASK;

  const onFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files).slice(0, Math.max(0, MAX_PER_TASK - items.length));
    const batch = list.map((f, i) => ({ key: `${Date.now()}-${i}`, name: f.name }));
    setUploads((u) => [...u.filter((x) => x.error === undefined), ...batch]);
    // One at a time: keeps the per-task limit check simple and the order stable.
    for (let i = 0; i < list.length; i++) {
      const error = await uploadOne(taskId, list[i]).catch(() => "Couldn't upload. Please try again.");
      setUploads((u) => (error ? u.map((x) => (x.key === batch[i].key ? { ...x, error } : x)) : u.filter((x) => x.key !== batch[i].key)));
    }
    if (inputRef.current) inputRef.current.value = "";
  };

  return (
    <div>
      {items.length === 0 && uploads.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Paperclip className="size-4" aria-hidden /> No files attached.
        </p>
      ) : (
        <ul className="-my-2.5 divide-y divide-line" aria-label="Attachments">
          {items.map((a) => (
            <AttachmentRow key={a.id} a={a} />
          ))}
          {uploads.map((u) => (
            <li key={u.key} className="py-2.5">
              {u.error ? (
                <ActionMessage state={{ error: u.error }} />
              ) : (
                <p className="flex items-center gap-3 text-sm text-muted" role="status">
                  <LoaderCircle className="size-4 animate-spin" aria-hidden /> Uploading {u.name}…
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {canUpload && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
          <p className="text-xs text-subtle">
            {full ? `This task has the maximum of ${MAX_PER_TASK} files.` : `${ALLOWED_LABEL}. Up to 10 MB each.`}
          </p>
          <input
            ref={inputRef}
            id={`attach-${taskId}`}
            type="file"
            multiple
            accept={ACCEPT}
            // Opened by the "Attach files" button; kept out of the tab order so
            // keyboard users meet one control, not two.
            aria-label="Attach files"
            tabIndex={-1}
            className="sr-only"
            onChange={(e) => onFiles(e.target.files)}
            disabled={busy || full}
          />
          <Button variant="secondary" size="sm" disabled={busy || full} onClick={() => inputRef.current?.click()}>
            {busy ? <LoaderCircle className="animate-spin" aria-hidden /> : <Upload aria-hidden />}
            {busy ? "Uploading…" : "Attach files"}
          </Button>
        </div>
      )}
    </div>
  );
}

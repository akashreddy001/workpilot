"use client";

import { Loader2, Search } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { Input, Select } from "@/components/ui/field";

/** Search, status, priority and label filters for /tasks, kept in the URL. */
export function TaskFilters({
  hideStatus = false,
  labels = [],
}: {
  hideStatus?: boolean;
  /** The workspace's labels (migration 0011), A to Z. */
  labels?: { id: string; name: string }[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [q, setQ] = useState(params.get("q") ?? "");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    next.delete("page");
    const qs = next.toString();
    startTransition(() => router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  };

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center" role="search">
      <div className="relative flex-1">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle" aria-hidden />
        <label htmlFor="task-search" className="sr-only">Search tasks</label>
        <Input
          id="task-search"
          type="search"
          value={q}
          onChange={(e) => {
            const value = e.target.value;
            setQ(value);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => update({ q: value.trim() }), 300);
          }}
          placeholder="Search by title or ID (e.g. WEB-12)"
          className="pl-9"
          autoComplete="off"
        />
        {pending && <Loader2 className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-subtle" aria-label="Loading" />}
      </div>
      <div className="grid grid-cols-2 gap-3 sm:flex">
        {/* On the board, status is the column. */}
        {!hideStatus && (
          <>
            <label htmlFor="task-status" className="sr-only">Status</label>
            <Select id="task-status" value={params.get("status") ?? "open"} onChange={(e) => update({ status: e.target.value === "open" ? "" : e.target.value })} className="sm:w-36">
              <option value="open">Open</option>
              <option value="done">Done</option>
              <option value="all">Any status</option>
            </Select>
          </>
        )}
        <label htmlFor="task-priority" className="sr-only">Priority</label>
        <Select id="task-priority" value={params.get("priority") ?? ""} onChange={(e) => update({ priority: e.target.value })} className="sm:w-36">
          <option value="">Any priority</option>
          <option value="urgent">Urgent</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </Select>
        <label htmlFor="task-label" className="sr-only">Label</label>
        <Select id="task-label" value={params.get("label") ?? ""} onChange={(e) => update({ label: e.target.value })} className="sm:w-40">
          <option value="">Any label</option>
          {labels.map((l) => (
            <option key={l.id} value={l.id}>{l.name}</option>
          ))}
        </Select>
        <Link href="/labels" className="self-center whitespace-nowrap text-sm text-muted hover:text-fg hover:underline">
          Labels
        </Link>
      </div>
    </div>
  );
}

"use client";

import { Loader2, Search } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { Input, Select } from "@/components/ui/field";
import { Popover } from "@/components/ui/popover";

/** Search, status, priority and label filters for /tasks, behind one button and kept in the URL. */
export function TaskFilters({
  hideStatus = false,
  labels = [],
  active,
}: {
  hideStatus?: boolean;
  /** The workspace's labels (migration 0011), A to Z. */
  labels?: { id: string; name: string }[];
  /** How many filters are on. */
  active: number;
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
    <Popover
      role="dialog"
      name="Filter tasks"
      triggerClassName="td-btn sec"
      trigger={<>Filter{active > 0 && <span className="pj-count">{active}<span className="sr-only"> on</span></span>}</>}
    >
      {() => (
        <div className="pj-filters" role="search">
          <div className="relative">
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
              placeholder="Title or ID, like WEB-12"
              className="pl-9"
              autoComplete="off"
            />
            {pending && <Loader2 className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-subtle" aria-label="Loading" />}
          </div>
          {/* On the board, status is the column. */}
          {!hideStatus && (
            <div>
              <label htmlFor="task-status">Status</label>
              <Select id="task-status" value={params.get("status") ?? "open"} onChange={(e) => update({ status: e.target.value === "open" ? "" : e.target.value })}>
                <option value="open">Open</option>
                <option value="done">Done</option>
                <option value="all">Any status</option>
              </Select>
            </div>
          )}
          <div>
            <label htmlFor="task-priority">Priority</label>
            <Select id="task-priority" value={params.get("priority") ?? ""} onChange={(e) => update({ priority: e.target.value })}>
              <option value="">Any priority</option>
              <option value="urgent">Urgent</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </Select>
          </div>
          <div>
            <label htmlFor="task-label">Label</label>
            <Select id="task-label" value={params.get("label") ?? ""} onChange={(e) => update({ label: e.target.value })}>
              <option value="">Any label</option>
              {labels.map((l) => (
                <option key={l.id} value={l.id}>{l.name}</option>
              ))}
            </Select>
          </div>
          <div className="flex items-center justify-between">
            <Link href="/labels" className="td-tbtn">All labels</Link>
            {active > 0 && (
              <button
                type="button"
                className="td-tbtn"
                onClick={() => {
                  setQ("");
                  update({ q: "", status: "", priority: "", label: "" });
                }}
              >
                Clear filters
              </button>
            )}
          </div>
        </div>
      )}
    </Popover>
  );
}

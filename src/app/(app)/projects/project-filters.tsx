"use client";

import { AlertTriangle, Loader2, Search } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { Input, Select } from "@/components/ui/field";
import { Popover } from "@/components/ui/popover";
import { cn } from "@/lib/cn";

/** Search and filters, behind one button. They are kept in the address. */
export function ProjectFilters({
  members,
  departments,
  active,
}: {
  members: { userId: string; name: string }[];
  /** Empty for employees: the filter isn't shown. */
  departments: { id: string; name: string }[];
  /** How many filters are on. */
  active: number;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [q, setQ] = useState(params.get("q") ?? "");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const overdue = params.get("overdue") === "1";

  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    const qs = next.toString();
    startTransition(() => router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  };

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return (
    <Popover
      role="dialog"
      name="Filter projects"
      triggerClassName="td-btn sec"
      trigger={<>Filter{active > 0 && <span className="pj-count">{active}<span className="sr-only"> on</span></span>}</>}
    >
      {() => (
    <div className="pj-filters" role="search">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle" aria-hidden />
        <label htmlFor="project-search" className="sr-only">Search projects</label>
        <Input
          id="project-search"
          type="search"
          value={q}
          onChange={(e) => {
            const value = e.target.value;
            setQ(value);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => update({ q: value.trim() }), 300);
          }}
          placeholder="Search by name or key"
          className="pl-9"
          autoComplete="off"
        />
        {pending && (
          <Loader2 className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-subtle" aria-label="Loading" />
        )}
      </div>
        <div>
        <label htmlFor="filter-status">Status</label>
        <Select id="filter-status" value={params.get("status") ?? "open"} onChange={(e) => update({ status: e.target.value === "open" ? "" : e.target.value })}>
          <option value="open">Active &amp; on hold</option>
          <option value="active">Active</option>
          <option value="on_hold">On hold</option>
          <option value="completed">Completed</option>
          <option value="archived">Archived</option>
          <option value="all">All projects</option>
        </Select>
        </div>
        <div>
        <label htmlFor="filter-owner">Owner</label>
        <Select id="filter-owner" value={params.get("owner") ?? ""} onChange={(e) => update({ owner: e.target.value })}>
          <option value="">Any owner</option>
          <option value="me">Owned by me</option>
          <option value="none">No owner</option>
          {members.map((m) => (
            <option key={m.userId} value={m.userId}>{m.name}</option>
          ))}
        </Select>
        </div>
        {departments.length > 0 && (
          <div>
            <label htmlFor="filter-department">Department</label>
            <Select id="filter-department" value={params.get("department") ?? ""} onChange={(e) => update({ department: e.target.value })}>
              <option value="">Any department</option>
              <option value="none">No department</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </Select>
          </div>
        )}
        <button
          type="button"
          aria-pressed={overdue}
          onClick={() => update({ overdue: overdue ? "" : "1" })}
          className={cn(
            "inline-flex h-10 items-center justify-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors",
            overdue
              ? "border-danger/30 bg-danger-soft text-danger"
              : "border-line bg-surface text-muted hover:border-line-strong hover:text-fg",
          )}
        >
          <AlertTriangle className="size-4" aria-hidden />
          Overdue only
        </button>
        {active > 0 && (
          <button
            type="button"
            className="td-tbtn justify-center"
            onClick={() => {
              if (timer.current) clearTimeout(timer.current);
              setQ("");
              startTransition(() => router.replace(pathname, { scroll: false }));
            }}
          >
            Clear filters
          </button>
        )}
    </div>
      )}
    </Popover>
  );
}

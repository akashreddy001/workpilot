"use client";

import { Loader2, Search, X } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { Input, Select } from "@/components/ui/field";
import { Popover } from "@/components/ui/popover";

type Option = { value: string; label: string };

/**
 * Search + filters behind one button, kept in the URL (?q=&department=&role=&status=) so results
 * are shareable and the back button works. Search waits for a pause in typing.
 */
export function DirectoryFilters({
  departments,
  showStatus,
  active,
}: {
  departments: Option[];
  showStatus: boolean;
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
    next.delete("page"); // any filter change goes back to page 1
    const qs = next.toString();
    startTransition(() => router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  };

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const onSearch = (value: string) => {
    setQ(value);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => update({ q: value.trim() }), 300);
  };

  return (
    <Popover
      role="dialog"
      name="Filter people"
      triggerClassName="td-btn sec"
      trigger={<>Filter{active > 0 && <span className="pj-count">{active}<span className="sr-only"> on</span></span>}</>}
    >
      {() => (
    <div className="pj-filters" role="search">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle" aria-hidden />
        <label htmlFor="people-search" className="sr-only">
          Search people
        </label>
        <Input
          id="people-search"
          type="search"
          value={q}
          onChange={(e) => onSearch(e.target.value)}
          placeholder="Name, email or job title"
          className="pl-9 pr-9"
          autoComplete="off"
        />
        {pending ? (
          <Loader2 className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-subtle" aria-label="Loading" />
        ) : q ? (
          <button
            type="button"
            onClick={() => onSearch("")}
            aria-label="Clear search"
            className="absolute right-2 top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded text-subtle hover:text-fg"
          >
            <X className="size-4" aria-hidden />
          </button>
        ) : null}
      </div>

        <div><label htmlFor="filter-department">Department</label>
        <Select
          id="filter-department"
          value={params.get("department") ?? ""}
          onChange={(e) => update({ department: e.target.value })}
        >
          <option value="">All departments</option>
          {departments.map((d) => (
            <option key={d.value} value={d.value}>{d.label}</option>
          ))}
          <option value="none">No department</option>
        </Select></div>

        <div><label htmlFor="filter-role">Role</label>
        <Select
          id="filter-role"
          value={params.get("role") ?? ""}
          onChange={(e) => update({ role: e.target.value })}
        >
          <option value="">All roles</option>
          <option value="owner">Owner</option>
          <option value="admin">Admin</option>
          <option value="manager">Manager</option>
          <option value="member">Employee</option>
        </Select></div>

        {showStatus && (
          <>
            <div><label htmlFor="filter-status">Status</label>
            <Select
              id="filter-status"
              value={params.get("status") ?? "active"}
              onChange={(e) => update({ status: e.target.value === "active" ? "" : e.target.value })}
            >
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
              <option value="all">Everyone</option>
            </Select></div>
          </>
        )}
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

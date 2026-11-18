import { ChevronLeft, ChevronRight, Search } from "lucide-react";

import { Button, ButtonLink } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";

/** Plain GET search + status filter (no client JS; results URL is shareable). */
export function AdminSearch({
  q,
  status,
  placeholder,
}: {
  q: string;
  status: string;
  placeholder: string;
}) {
  return (
    <form method="get" role="search" className="flex flex-col gap-3 sm:flex-row">
      <div className="relative flex-1">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle" aria-hidden />
        <label htmlFor="admin-q" className="sr-only">Search</label>
        <Input id="admin-q" name="q" type="search" defaultValue={q} placeholder={placeholder} className="pl-9" />
      </div>
      <label htmlFor="admin-status" className="sr-only">Status</label>
      <Select id="admin-status" name="status" defaultValue={status} className="sm:w-40">
        <option value="all">Any status</option>
        <option value="active">Active</option>
        <option value="suspended">Suspended</option>
      </Select>
      <Button type="submit" variant="secondary">Search</Button>
    </form>
  );
}

export function Pager({
  base,
  params,
  page,
  total,
  pageSize,
}: {
  base: string;
  params: Record<string, string | undefined>;
  page: number;
  total: number;
  pageSize: number;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return <p className="text-sm text-muted">{total} {total === 1 ? "result" : "results"}</p>;
  const href = (p: number) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    if (p > 1) qs.set("page", String(p));
    const s = qs.toString();
    return s ? `${base}?${s}` : base;
  };
  return (
    <nav aria-label="Pagination" className="flex items-center justify-between text-sm text-muted">
      <p>{total} results · page {page} of {pages}</p>
      <div className="flex gap-2">
        {page > 1 && <ButtonLink href={href(page - 1)} variant="secondary" size="sm"><ChevronLeft aria-hidden /> Previous</ButtonLink>}
        {page < pages && <ButtonLink href={href(page + 1)} variant="secondary" size="sm">Next <ChevronRight aria-hidden /></ButtonLink>}
      </div>
    </nav>
  );
}

export const fmtDateTime = (d: Date) =>
  d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" });
export const fmtDate = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

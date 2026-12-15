import type { CSSProperties } from "react";

import { ROLE_LABEL } from "@/components/app/nav";
import { Avatar } from "@/components/ui/display";
import { cn } from "@/lib/cn";
import { niceMax, ticks, weekLabel, type WeekCount, type WorkloadReportRow } from "@/lib/reports/logic";

// Charts in plain HTML/CSS (no chart library): bars scale with the card, and
// labels stay readable at phone width (text inside a scaled SVG would shrink).
// Colours come from the theme tokens, so light and dark both work. Each chart
// has a visually hidden table with the same numbers for screen readers.

/** Tasks completed per week, as vertical bars with a value on each. */
export function WeeklyCompletionChart({ weeks }: { weeks: WeekCount[] }) {
  const top = niceMax(Math.max(0, ...weeks.map((w) => w.count)));
  const gridlines = ticks(top);
  // With many weeks, label every other (or every fourth) week on narrow screens.
  const step = weeks.length > 12 ? 4 : weeks.length > 6 ? 2 : 1;
  return (
    <figure className="px-5 pb-5 pt-5 sm:px-6">
      <div aria-hidden className="flex gap-2">
        {/* y axis */}
        <div className="relative h-48 w-6 shrink-0 text-right text-[11px] tabular-nums text-subtle">
          {gridlines.map((t) => (
            <span key={t} className="absolute right-0 translate-y-1/2" style={{ bottom: `${(t / top) * 100}%` }}>
              {Number.isInteger(t) ? t : ""}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <div className="relative h-48">
            {gridlines.map((t) => (
              <div key={t} className="absolute inset-x-0 border-t border-line" style={{ bottom: `${(t / top) * 100}%` }} />
            ))}
            <div className="absolute inset-0 flex items-end gap-1 sm:gap-2">
              {weeks.map((w, i) => (
                <div key={w.week} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end">
                  {w.count > 0 && (
                    <span className="mb-1 text-[11px] font-medium tabular-nums text-muted">{w.count}</span>
                  )}
                  {w.count > 0 && (
                    <div
                      className={cn("rp-bar", i === weeks.length - 1 && "now")}
                      style={{ height: `${(w.count / top) * 100}%`, "--i": i } as CSSProperties}
                    />
                  )}
                </div>
              ))}
            </div>
          </div>
          <div className="mt-2 flex gap-1 text-[11px] text-subtle sm:gap-2">
            {weeks.map((w, i) => (
              <span
                key={w.week}
                className={cn(
                  // Visible labels may spill into the space of the hidden ones next to them, instead of being cut.
                  "min-w-0 flex-1 overflow-visible text-center whitespace-nowrap",
                  // Narrow screens: thin out the labels; from md, show them all (up to 12 weeks).
                  i % step !== 0 && "invisible",
                  i % step !== 0 && weeks.length <= 12 && "md:visible",
                )}
              >
                {weekLabel(w.week)}
              </span>
            ))}
          </div>
        </div>
      </div>
      <figcaption className="mt-3 text-xs text-muted">Weeks start on Monday (UTC). The last bar is the current week, so far.</figcaption>
      <table className="sr-only">
        <caption>Tasks completed per week</caption>
        <thead>
          <tr>
            <th scope="col">Week starting</th>
            <th scope="col">Completed</th>
          </tr>
        </thead>
        <tbody>
          {weeks.map((w) => (
            <tr key={w.week}>
              <td>{weekLabel(w.week)}</td>
              <td>{w.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

/** One person's open work as a bar: the overdue part in red, the rest in the accent colour. */
function LoadBar({ row, max }: { row: WorkloadReportRow; max: number }) {
  const total = max > 0 ? (row.open / max) * 100 : 0;
  const late = row.open > 0 ? (row.overdue / row.open) * total : 0;
  return (
    <div aria-hidden className="rp-load">
      {late > 0 && <i className="late" style={{ width: `${late}%` }} />}
      {total > late && <i style={{ width: `${total - late}%` }} />}
    </div>
  );
}

function Num({ value, tone }: { value: number; tone?: "danger" }) {
  return (
    <span className={cn("tabular-nums", value === 0 ? "text-subtle" : tone === "danger" ? "font-medium text-[var(--late)]" : "text-fg")}>
      {value}
    </span>
  );
}

/** Workload per person: a table from md up, cards below. */
export function WorkloadTable({ rows }: { rows: WorkloadReportRow[] }) {
  const max = Math.max(0, ...rows.map((r) => r.open));
  return (
    <>
      <div className="mt-2 hidden overflow-x-auto md:block">
        {/* Fixed layout with set widths: names get a fair share and are cut with "…" only when really long. */}
        <table className="w-full min-w-[640px] table-fixed text-sm">
          <caption className="sr-only">Workload per person</caption>
          <thead>
            <tr className="border-b border-line text-left text-xs font-medium text-muted">
              <th scope="col" className="w-[30%] py-2.5 pl-6 pr-5">Person</th>
              <th scope="col" className="w-[26%] px-5 py-2.5">Open work</th>
              <th scope="col" className="w-[9%] px-3 py-2.5 text-right">Open</th>
              <th scope="col" className="w-[11%] px-3 py-2.5 text-right">Overdue</th>
              <th scope="col" className="w-[12%] px-3 py-2.5 text-right">Due in 7 days</th>
              <th scope="col" className="w-[12%] py-2.5 pl-5 pr-6 text-right">Completed</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.userId}>
                <td className="py-3 pl-6 pr-5">
                  <div className="flex min-w-0 items-center gap-3">
                    <Avatar name={r.name} seed={r.userId} size="sm" />
                    <div className="min-w-0">
                      <p className="truncate font-medium text-fg" title={r.name}>{r.name}</p>
                      <p className="truncate text-xs text-muted">
                        {ROLE_LABEL[r.role]}
                        {r.department ? ` · ${r.department}` : ""}
                      </p>
                    </div>
                  </div>
                </td>
                <td className="px-5 py-3"><LoadBar row={r} max={max} /></td>
                <td className="px-3 py-3 text-right"><Num value={r.open} /></td>
                <td className="px-3 py-3 text-right"><Num value={r.overdue} tone="danger" /></td>
                <td className="px-3 py-3 text-right"><Num value={r.dueThisWeek} /></td>
                <td className="py-3 pl-5 pr-6 text-right"><Num value={r.completed} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="divide-y divide-line md:hidden">
        {rows.map((r) => (
          <li key={r.userId} className="px-5 py-3.5">
            <div className="flex min-w-0 items-center gap-3">
              <Avatar name={r.name} seed={r.userId} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-fg" title={r.name}>{r.name}</p>
                <p className="truncate text-xs text-muted">
                  {ROLE_LABEL[r.role]}
                  {r.department ? ` · ${r.department}` : ""}
                </p>
              </div>
            </div>
            <div className="mt-2"><LoadBar row={r} max={max} /></div>
            <dl className="mt-2 grid grid-cols-4 gap-2 text-center text-xs">
              {(
                [
                  ["Open", r.open, undefined],
                  ["Overdue", r.overdue, "danger"],
                  ["Due 7 days", r.dueThisWeek, undefined],
                  ["Done", r.completed, undefined],
                ] as const
              ).map(([label, value, tone]) => (
                <div key={label} className="min-w-0 rounded-xl bg-surface-2 px-1 py-1.5">
                  <dt className="truncate text-[11px] text-muted">{label}</dt>
                  <dd className="text-sm"><Num value={value} tone={tone} /></dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

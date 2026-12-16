"use client";

import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/field";
import { Popover } from "@/components/ui/popover";
import { PERIOD_LABEL, REPORT_PERIODS, type ReportPeriod, type ReportQuery } from "@/lib/reports/logic";
import type { ReportFilterOptions } from "@/lib/reports/queries";

/** A plain GET form behind one button: filters land in the URL, so a report can be bookmarked or shared with a colleague. */
export function ReportFilters({ q, options, active }: { q: ReportQuery; options: ReportFilterOptions; /** How many filters are on. */ active: number }) {
  return (
    <Popover
      role="dialog"
      name="Filter reports"
      triggerClassName="td-btn sec"
      trigger={<>Filter{active > 0 && <span className="pj-count">{active}<span className="sr-only"> on</span></span>}</>}
    >
      {() => (
        <form method="get" action="/reports" className="pj-filters">
          <div>
            <label htmlFor="report-project">Project</label>
            <Select id="report-project" name="project" defaultValue={q.project ?? ""}>
              <option value="">All projects</option>
              {options.projects.map((p) => (
                <option key={p.id} value={p.id}>{p.key} · {p.name}</option>
              ))}
            </Select>
          </div>
          <div>
            <label htmlFor="report-department">Department</label>
            <Select id="report-department" name="department" defaultValue={q.department ?? ""}>
              <option value="">All departments</option>
              {options.departments.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </Select>
          </div>
          <div>
            <label htmlFor="report-period">Period</label>
            <Select id="report-period" name="period" defaultValue={q.period}>
              {(Object.keys(REPORT_PERIODS) as ReportPeriod[]).map((p) => (
                <option key={p} value={p}>{PERIOD_LABEL[p]}</option>
              ))}
            </Select>
          </div>
          <div className="mt-1 flex items-center justify-between">
            {active > 0 ? <Link href="/reports" className="td-tbtn">Reset</Link> : <span />}
            <Button type="submit">Apply</Button>
          </div>
        </form>
      )}
    </Popover>
  );
}

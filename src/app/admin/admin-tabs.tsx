"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { ScrollRow } from "@/components/ui/scroll-row";

const TABS = [
  { href: "/admin", label: "Overview", exact: true },
  { href: "/admin/workspaces", label: "Workspaces" },
  { href: "/admin/users", label: "Users" },
  { href: "/admin/audit", label: "Audit log" },
];

export function AdminTabs() {
  const pathname = usePathname();
  return (
    <ScrollRow aria-label="Admin sections">
      <div className="pj-seg w-max">
      {TABS.map((t) => {
        const active = t.exact ? pathname === t.href : pathname === t.href || pathname.startsWith(`${t.href}/`);
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
          >
            {t.label}
          </Link>
        );
      })}
      </div>
    </ScrollRow>
  );
}

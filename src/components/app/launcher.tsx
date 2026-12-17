"use client";

import { Plus, Search } from "lucide-react";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import type { NavTab } from "./nav";
import { QuickCreate, loadCreateOptions, type ProjectRef } from "./quick-create";
import { SearchDialog } from "./search-dialog";

type Open = { what: "search" } | { what: "create"; project: ProjectRef | null } | null;

const LauncherContext = createContext<{ search: () => void; create: ((project?: ProjectRef) => void) | undefined }>({ search: () => {}, create: undefined });

/** Quick create (N) and search (Ctrl+K), available on every page. */
export function Launcher({ me, tabs, canCreate, children }: { me: string; tabs: NavTab[]; canCreate: boolean; children: ReactNode }) {
  const [open, setOpen] = useState<Open>(null);
  const pathname = usePathname();
  const projectId = pathname.match(/^\/projects\/([0-9a-f-]{36})$/)?.[1] ?? null;
  const closed = useCallback(() => setOpen(null), []);

  // Whatever led to another page, the dialog doesn't stay over it.
  const [at, setAt] = useState(pathname);
  if (at !== pathname) {
    setAt(pathname);
    setOpen(null);
  }

  // Once the page has settled, get what New task needs, so it opens ready.
  useEffect(() => {
    if (!canCreate) return;
    const t = setTimeout(() => void loadCreateOptions().catch(() => {}), 1000);
    return () => clearTimeout(t);
  }, [me, canCreate]);

  const value = useMemo(
    () => ({
      search: () => setOpen({ what: "search" }),
      create: canCreate ? (project?: ProjectRef) => setOpen({ what: "create", project: project ?? null }) : undefined,
    }),
    [canCreate],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented) return;
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && key === "k") {
        e.preventDefault(); // the browser's own search box
        // Over a task panel is fine; not over another dialog.
        if (!document.querySelector("dialog[open]:not(.wp-sheet)")) value.search();
        return;
      }
      if (key !== "n" || e.ctrlKey || e.metaKey || e.altKey || e.repeat || !value.create) return;
      if ((e.target as Element | null)?.closest?.("input, textarea, select, [contenteditable]")) return;
      if (document.querySelector("dialog[open], [popover]:popover-open")) return;
      e.preventDefault();
      value.create();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [value]);

  return (
    <LauncherContext.Provider value={value}>
      {children}
      {open?.what === "search" && <SearchDialog tabs={tabs} newTask={value.create && (() => value.create?.())} onClosed={closed} />}
      {open?.what === "create" && <QuickCreate me={me} project={open.project} projectId={projectId} onClosed={closed} />}
    </LauncherContext.Provider>
  );
}

export function SearchButton() {
  const { search } = useContext(LauncherContext);
  return (
    <button type="button" className="wp-ibtn" onClick={search}>
      <Search aria-hidden />
      <span className="sr-only">Search, </span>
      <kbd>Ctrl K</kbd>
    </button>
  );
}

export type { ProjectRef };

/** Nothing for people who can't create tasks. */
export function NewTaskButton({ project, className, plus }: { /** Create it in this project. */ project?: ProjectRef; className?: string; /** The round button on phones. */ plus?: boolean }) {
  const { create } = useContext(LauncherContext);
  if (!create) return null;
  return (
    <button type="button" className={plus ? "wp-fab" : className} onClick={() => create(project)} title={plus ? undefined : "New task (N)"}>
      {plus ? <><Plus aria-hidden /><span className="sr-only">New task</span></> : "New task"}
    </button>
  );
}

"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * Small dropdown menu: opens on click, closes on Escape, outside click or
 * choosing an item. Arrow keys move between items.
 */
export function Menu({
  trigger,
  label,
  children,
  align = "end",
  side = "bottom",
  className,
}: {
  trigger: ReactNode;
  /** Accessible name. Leave out when the trigger's visible text already names it. */
  label?: string;
  children: ReactNode;
  align?: "start" | "end";
  /** Open above the trigger, e.g. for menus at the bottom of the screen. */
  side?: "top" | "bottom";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault(); // close only the menu, not a task panel around it
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    menuRef.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const onMenuKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [],
    );
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <div ref={rootRef} className={cn("relative", className)}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        aria-label={label}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center rounded-lg focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)]"
      >
        {trigger}
      </button>
      {open && (
        <div
          ref={menuRef}
          id={id}
          role="menu"
          onKeyDown={onMenuKeyDown}
          onClick={(e) => {
            // Close on the next tick, not synchronously: closing unmounts the
            // items, and a submit button inside a <form> (e.g. Sign out) must
            // still be in the page when the browser submits the form.
            if ((e.target as HTMLElement).closest("[role=menuitem]")) {
              setTimeout(() => setOpen(false), 0);
            }
          }}
          className={cn(
            "absolute z-50 min-w-56 rounded-2xl border border-line bg-surface/90 p-1.5 shadow-lg backdrop-blur-xl backdrop-saturate-150 animate-pop-in",
            side === "top" ? "bottom-full mb-2" : "top-full mt-2",
            align === "end" ? "right-0" : "left-0",
          )}
        >
          {children}
        </div>
      )}
    </div>
  );
}

export const menuItemClass =
  "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-fg hover:bg-surface-hover focus:bg-surface-hover focus:outline-none disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4 [&_svg]:text-muted";

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="px-2.5 py-2 text-xs text-muted">{children}</div>;
}

export function MenuSeparator() {
  return <div role="separator" className="my-1 h-px bg-line" />;
}

"use client";

import { Check } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { cn } from "@/lib/cn";

/**
 * A floating panel on the browser's popover element: it sits above dialogs,
 * and Escape or a click outside closes it. Its content exists only while open.
 * Focus goes to [data-autofocus], else the first control.
 */
export function Popover({
  trigger,
  triggerClassName,
  label,
  field,
  name,
  role = "menu",
  disabled,
  children,
}: {
  trigger: ReactNode;
  triggerClassName?: string;
  /** Accessible name of the button, if its text isn't enough. */
  label?: string;
  /** For a button showing a value: what the value is, read out before it. */
  field?: string;
  /** Accessible name of the panel. */
  name: string;
  role?: "menu" | "dialog";
  disabled?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const place = () => {
      const b = button.current?.getBoundingClientRect();
      const p = pop.current;
      if (!b || !p) return;
      const [w, h] = [p.offsetWidth, p.offsetHeight];
      // The page's own edge: the space kept for the scrollbar isn't drawn on.
      const edge = document.documentElement.getBoundingClientRect().right;
      const x = Math.max(10, Math.min(b.left, edge - w - 10));
      const below = b.bottom + 6 + h <= window.innerHeight - 10;
      const y = below ? b.bottom + 6 : Math.max(10, b.top - h - 6);
      p.style.left = `${x}px`;
      p.style.top = `${y}px`;
      p.style.transformOrigin = `${b.left + b.width / 2 - x}px ${below ? 0 : h}px`;
    };
    place();
    const p = pop.current;
    const size = new ResizeObserver(place);
    if (p) size.observe(p);
    window.addEventListener("resize", place);
    return () => {
      size.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [open]);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const items = [...(pop.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? [])];
    if (items.length === 0) return;
    e.preventDefault();
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[e.key === "ArrowDown" ? (i + 1) % items.length : (i <= 0 ? items.length : i) - 1].focus();
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        popoverTarget={id}
        aria-haspopup={role}
        aria-expanded={open}
        aria-label={label}
        disabled={disabled}
        className={triggerClassName}
      >
        {field && <span className="sr-only">{field}: </span>}
        {trigger}
      </button>
      <div
        ref={pop}
        id={id}
        popover="auto"
        role={role}
        aria-label={name}
        className="wp-pop"
        onKeyDown={onKeyDown}
        onBeforeToggle={(e) => {
          // Render the content first, so it can be measured and focused.
          if (e.newState === "open") flushSync(() => setOpen(true));
        }}
        onToggle={(e) => {
          if (e.newState === "closed") return setOpen(false);
          // Only now: something not shown yet can't take the focus.
          const p = e.currentTarget;
          (p.querySelector<HTMLElement>("[data-autofocus]") ?? p.querySelector<HTMLElement>("button, input, textarea, a"))?.focus({ preventScroll: true });
        }}
      >
        {open && children(() => document.getElementById(id)?.hidePopover())}
      </div>
    </>
  );
}

/** One choice in a popover menu. */
export function PopItem({ onClick, checked, hint, className, children }: {
  onClick: () => void;
  /** Set for "one of these" menus: marks the current choice. */
  checked?: boolean;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button type="button" role={checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={checked} onClick={onClick} className={cn("wp-it", className)}>
      {children}
      {checked ? <Check className="ml-auto size-4" aria-hidden /> : hint && <small>{hint}</small>}
    </button>
  );
}

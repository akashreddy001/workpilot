"use client";

import { createContext, useCallback, useContext, useLayoutEffect, useRef, type ReactNode } from "react";

import { cn } from "@/lib/cn";
import { reducedMotion } from "@/lib/motion";

import { ToastHost } from "./toast";

const EXIT_MS = 180;

const CloseContext = createContext<() => void>(() => {});
/** Fade out the dialog around this component. */
export const useCloseModal = () => useContext(CloseContext);

/**
 * The floating dialog of quick create and search: near the top on desktop, a
 * sheet at the bottom on phones. It is open for as long as it is rendered;
 * `onClosed` is called once it has faded out. Focus starts at [data-autofocus].
 */
export function Modal({ label, className, onClosed, children }: { label: string; className?: string; onClosed: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const closing = useRef(false);

  useLayoutEffect(() => {
    const el = ref.current;
    el?.showModal();
    el?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => el?.close();
  }, []);

  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    ref.current?.classList.add("closing");
    setTimeout(onClosed, reducedMotion() ? 0 : EXIT_MS);
  }, [onClosed]);

  return (
    <dialog
      ref={ref}
      aria-label={label}
      className={cn("wp-modal", className)}
      onCancel={(e) => {
        if (e.target !== ref.current) return;
        e.preventDefault();
        close();
      }}
      // Pressed outside (not: a text selection that ends outside).
      onPointerDown={(e) => {
        if (e.target !== ref.current) return;
        const r = e.currentTarget.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
      }}
    >
      <CloseContext.Provider value={close}>{children}</CloseContext.Provider>
      <ToastHost inPanel />
    </dialog>
  );
}

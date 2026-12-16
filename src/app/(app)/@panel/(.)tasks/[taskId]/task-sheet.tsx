"use client";

import { X } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, type PointerEvent, type ReactNode } from "react";

import { ToastHost } from "@/components/app/toast";
import { reducedMotion } from "@/lib/motion";

const EXIT_MS = 300;

/**
 * The slide-over around a task: from the right on desktop, from the bottom on
 * phones (drag the handle down to close). A native modal dialog, so focus
 * stays inside and returns to the link that opened it. Closing goes back in
 * history to the page underneath.
 *
 * After a link leads elsewhere, Next keeps showing a slot's last content, so
 * the sheet goes by the address: no task in it, no panel. (The usual catch-all
 * page returning null makes Next 16.4 repeat its prefetch endlessly.)
 */
export function TaskSheet({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const closing = useRef(false);
  const router = useRouter();
  const pathname = usePathname();
  const shown = /^\/tasks\/[^/]+$/.test(pathname);

  // Next keeps recently visited pages mounted but hidden; leaving must close
  // the dialog, or the page behind would stay blocked.
  useLayoutEffect(() => {
    const el = ref.current;
    closing.current = false;
    el?.classList.remove("closing");
    if (el && !el.open) el.showModal();
    return () => el?.close();
  }, [pathname]);

  function close() {
    const el = ref.current;
    if (!el || closing.current) return;
    closing.current = true;
    el.style.removeProperty("translate");
    el.classList.add("closing");
    setTimeout(() => {
      el.close();
      router.back();
    }, reducedMotion() ? 0 : EXIT_MS);
  }

  function onGrab(e: PointerEvent<HTMLDivElement>) {
    const el = ref.current;
    const grab = e.currentTarget;
    if (!el) return;
    const y0 = e.clientY;
    let dy = 0;
    grab.setPointerCapture(e.pointerId);
    el.classList.add("grabbed");
    const move = (ev: globalThis.PointerEvent) => {
      dy = Math.max(0, ev.clientY - y0);
      el.style.setProperty("translate", `0 ${dy}px`);
    };
    const up = () => {
      grab.removeEventListener("pointermove", move);
      grab.removeEventListener("pointerup", up);
      grab.removeEventListener("pointercancel", up);
      el.classList.remove("grabbed");
      if (dy > 110) close();
      else el.style.removeProperty("translate");
    };
    grab.addEventListener("pointermove", move);
    grab.addEventListener("pointerup", up);
    grab.addEventListener("pointercancel", up);
  }

  // Coming back to a task that was left through a link: the slot still holds
  // what it loaded then, so load it again.
  const left = useRef(false);
  useEffect(() => {
    if (!shown) left.current = true;
    else if (left.current) {
      left.current = false;
      router.refresh();
    }
  }, [shown, router]);

  if (!shown) return null;
  return (
    <dialog
      ref={ref}
      className="wp-sheet"
      aria-label="Task"
      onCancel={(e) => {
        if (e.target !== ref.current) return; // a dialog or file picker inside
        e.preventDefault();
        close();
      }}
      onClick={(e) => e.target === ref.current && close()}
    >
      <div className="wp-grab" onPointerDown={onGrab} aria-hidden />
      <button type="button" className="wp-x" aria-label="Close" onClick={close}>
        <X aria-hidden />
      </button>
      {children}
      <ToastHost inPanel />
    </dialog>
  );
}

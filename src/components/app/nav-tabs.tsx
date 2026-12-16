"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { cn } from "@/lib/cn";
import { animateSpring } from "@/lib/motion";

import type { NavTab } from "./nav";
import { TabIcon } from "./tab-icon";

const SPRING = { stiffness: 520, damping: 40 };

/**
 * The main tabs: a pill on desktop ("top"), a floating bar on phones
 * ("bottom"). The indicator springs to the current tab and can be dragged.
 */
export function NavTabs({ tabs, unread, placement }: { tabs: NavTab[]; unread: number; placement: "top" | "bottom" }) {
  const pathname = usePathname();
  const router = useRouter();
  const root = useRef<HTMLElement>(null);
  const ind = useRef<HTMLSpanElement>(null);
  const hov = useRef<HTMLSpanElement>(null);
  const at = useRef<{ x: number; w: number; v: number } | null>(null);
  const stop = useRef<() => void>(() => {});
  const dragged = useRef(false);
  // The tab just chosen is current at once, until the new page has loaded.
  const [chosen, setChosen] = useState<{ href: string; from: string } | null>(null);
  const matched = tabs.find((t) => t.match.some((m) => pathname === m || pathname.startsWith(`${m}/`)))?.href;
  const current = chosen?.from === pathname ? chosen.href : matched;

  function place(animate: boolean) {
    const el = root.current?.querySelector<HTMLElement>("[aria-current=page]");
    const pill = ind.current;
    if (!pill) return;
    stop.current();
    pill.style.opacity = el && el.offsetWidth ? "1" : "0";
    if (!el || !el.offsetWidth) {
      at.current = null;
      return;
    }
    const x = el.offsetLeft;
    const w = el.offsetWidth;
    const from = animate ? at.current : null;
    const now = { x: from?.x ?? x, w: from?.w ?? w, v: 0 };
    at.current = now;
    const draw = () => {
      pill.style.transform = `translateX(${now.x}px)`;
      pill.style.width = `${now.w}px`;
    };
    draw();
    const a = animateSpring(now.x, x, { ...SPRING, velocity: from?.v ?? 0 }, (n) => { now.x = n; draw(); });
    const b = animateSpring(now.w, w, SPRING, (n) => { now.w = n; draw(); });
    stop.current = () => { a(); b(); };
  }

  useLayoutEffect(() => place(true), [current, unread]);
  useEffect(() => {
    const onResize = () => place(false);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      stop.current();
    };
  }, []);

  function choose(href: string) {
    setChosen({ href, from: pathname });
  }

  function onPointerDown(e: PointerEvent<HTMLElement>) {
    const link = (e.target as HTMLElement).closest("a");
    const nav = root.current;
    const pill = ind.current;
    if (!nav || !pill || e.button > 0 || link?.getAttribute("aria-current") !== "page") return;
    stop.current();
    const links = [...nav.querySelectorAll("a")];
    const width = pill.offsetWidth;
    const startX = e.clientX;
    const x0 = at.current?.x ?? link.offsetLeft;
    const min = links[0].offsetLeft;
    const end = links[links.length - 1];
    const max = end.offsetLeft + end.offsetWidth - width;
    let [moved, x, v, lastX, lastT] = [false, x0, 0, startX, performance.now()];
    const move = (ev: globalThis.PointerEvent) => {
      const dx = ev.clientX - startX;
      if (!moved && Math.abs(dx) < 4) return;
      if (!moved) {
        moved = true;
        nav.classList.add("dragging");
        nav.setPointerCapture(ev.pointerId);
      }
      x = x0 + dx;
      if (x < min) x = min - (min - x) * 0.3;
      if (x > max) x = max + (x - max) * 0.3;
      pill.style.transform = `translateX(${x}px)`;
      const t = performance.now();
      v = ((ev.clientX - lastX) / Math.max(8, t - lastT)) * 1000;
      [lastX, lastT] = [ev.clientX, t];
      const mid = x + width / 2;
      links.forEach((l) => l.classList.toggle("peek", mid >= l.offsetLeft && mid < l.offsetLeft + l.offsetWidth));
    };
    const up = (ev: globalThis.PointerEvent) => {
      nav.removeEventListener("pointermove", move);
      nav.removeEventListener("pointerup", up);
      nav.removeEventListener("pointercancel", up);
      if (!moved) return;
      nav.classList.remove("dragging");
      links.forEach((l) => l.classList.remove("peek"));
      dragged.current = true;
      setTimeout(() => (dragged.current = false), 60);
      at.current = { x, w: width, v };
      const mid = x + width / 2 + v * 0.06;
      const gap = (l: HTMLElement) => Math.abs(l.offsetLeft + l.offsetWidth / 2 - mid);
      const best = ev.type === "pointercancel" ? link : links.reduce((a, b) => (gap(b) < gap(a) ? b : a));
      if (best === link) return place(true);
      const href = tabs[links.indexOf(best)].href;
      choose(href);
      router.push(href);
    };
    nav.addEventListener("pointermove", move);
    nav.addEventListener("pointerup", up);
    nav.addEventListener("pointercancel", up);
  }

  function onKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const links = [...e.currentTarget.querySelectorAll("a")];
    const i = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (i < 0) return;
    e.preventDefault();
    links[(i + (e.key === "ArrowRight" ? 1 : -1) + links.length) % links.length].focus();
  }

  function onPointerOver(e: PointerEvent<HTMLElement>) {
    const link = (e.target as HTMLElement).closest("a");
    const h = hov.current;
    if (!link || !h || e.pointerType === "touch") return;
    const first = !root.current?.classList.contains("hovering");
    if (first) h.style.transition = "none";
    h.style.transform = `translateX(${link.offsetLeft}px)`;
    h.style.width = `${link.offsetWidth}px`;
    if (first) {
      void h.offsetWidth;
      h.style.transition = "";
      root.current?.classList.add("hovering");
    }
  }

  return (
    <nav
      ref={root}
      aria-label="Main"
      className={cn("wp-tabs", placement === "top" ? "wp-seg" : "wp-tabbar")}
      onPointerDown={onPointerDown}
      onPointerOver={onPointerOver}
      onPointerLeave={() => root.current?.classList.remove("hovering")}
      onKeyDown={onKeyDown}
      onClickCapture={(e) => {
        if (!dragged.current) return;
        e.preventDefault();
        e.stopPropagation();
      }}
      onDragStart={(e) => e.preventDefault()}
    >
      {placement === "top" && <span ref={hov} className="hov" aria-hidden />}
      <span ref={ind} className="ind" aria-hidden />
      {tabs.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          draggable={false}
          aria-current={current === t.href ? "page" : undefined}
          onClick={(e) => {
            if (!e.metaKey && !e.ctrlKey && !e.shiftKey && pathname !== t.href) choose(t.href);
          }}
        >
          {placement === "bottom" && <TabIcon name={t.icon} />}
          {t.label}
          {t.icon === "inbox" && unread > 0 && (
            <span className="bd">
              {unread > 99 ? "99+" : unread}
              <span className="sr-only"> unread</span>
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
}

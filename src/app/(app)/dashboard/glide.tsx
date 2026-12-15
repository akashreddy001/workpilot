"use client";

import { Component, createRef, type ReactNode } from "react";

import { reducedMotion } from "@/lib/motion";

type Places = Map<string, { x: number; y: number }>;

/**
 * When the page's data changes, everything marked data-glide moves smoothly
 * from where it was to where it is now. (A class component: only these can
 * measure the page right before React changes it.)
 */
export class Glide extends Component<{ className?: string; children: ReactNode }> {
  private box = createRef<HTMLDivElement>();

  /** Not the opened day: its rows are the same tasks again. */
  private items() {
    return this.box.current?.querySelectorAll<HTMLElement>("[data-glide]:not(.td-dlg *)") ?? [];
  }

  private measure(): Places {
    const places: Places = new Map();
    const origin = this.box.current?.getBoundingClientRect();
    if (!origin?.width) return places;
    for (const el of this.items()) {
      const r = el.getBoundingClientRect();
      places.set(el.dataset.glide!, { x: r.left - origin.left, y: r.top - origin.top });
    }
    return places;
  }

  getSnapshotBeforeUpdate(): Places {
    return this.measure();
  }

  componentDidUpdate(_props: unknown, _state: unknown, before: Places) {
    if (before.size === 0 || reducedMotion()) return;
    const easing = getComputedStyle(document.documentElement).getPropertyValue("--ease-spring").trim() || "ease-out";
    const now = this.measure();
    for (const el of this.items()) {
      const was = before.get(el.dataset.glide!);
      const is = now.get(el.dataset.glide!);
      if (!was || !is) continue;
      const [dx, dy] = [was.x - is.x, was.y - is.y];
      if (Math.abs(dx) + Math.abs(dy) < 1) continue;
      el.style.animation = "none"; // it was already here: no entrance
      el.animate({ transform: [`translate(${dx}px, ${dy}px)`, "none"] }, { duration: 600, easing });
    }
  }

  render() {
    return <div ref={this.box} className={this.props.className}>{this.props.children}</div>;
  }
}

"use client";

import { useLayoutEffect, useRef } from "react";

import { animateSpring } from "@/lib/motion";

const C = 2 * Math.PI * 21;

/** How the work stands: done, in review, in progress. The arcs draw themselves in, then move with each change. */
export function ProgressRing({ done, inReview, inProgress, total, label, countReview }: {
  done: number;
  inReview: number;
  inProgress: number;
  total: number;
  label: string;
  /** Count submitted work too (for employees, submitting is their part). */
  countReview: boolean;
}) {
  const arcs = useRef<SVGSVGElement>(null);
  const number = useRef<HTMLElement>(null);
  const drawn = useRef([0, 0, 0, 0]);
  const count = countReview ? done + inReview : done;
  const percent = total ? Math.round((count / total) * 100) : 0;

  useLayoutEffect(() => {
    const from = drawn.current;
    const to = [done / (total || 1), inReview / (total || 1), inProgress / (total || 1), percent];
    return animateSpring(0, 1000, { stiffness: 140, damping: 24 }, (v) => {
      const k = Math.min(1, Math.max(0, v / 1000));
      const now = from.map((f, i) => f + (to[i] - f) * k);
      drawn.current = now;
      let at = 0;
      arcs.current?.querySelectorAll<SVGCircleElement>(".arc").forEach((arc, i) => {
        arc.style.strokeDasharray = `${now[i] > 0 ? Math.max(0, now[i] * C - 2) : 0} ${C}`;
        arc.style.strokeDashoffset = String(-at * C);
        at += now[i];
      });
      if (number.current) number.current.textContent = `${Math.round(now[3])}%`;
    });
  }, [done, inReview, inProgress, total, percent]);

  if (total === 0) return null;
  return (
    <div className="td-pring" role="img" aria-label={`${count} of ${total} ${label}: ${done} done, ${inReview} in review, ${inProgress} in progress`}>
      <svg ref={arcs} viewBox="0 0 50 50" aria-hidden>
        <circle className="bg" cx="25" cy="25" r="21" />
        {["done", "in_review", "in_progress"].map((s) => <circle key={s} className={`arc ${s}`} cx="25" cy="25" r="21" strokeDasharray={`0 ${C}`} />)}
      </svg>
      <div aria-hidden>
        {/* The effect above writes the number, so React must not. */}
        <b ref={number} suppressHydrationWarning />
        <small>{count} of {total} {label}</small>
        <p>
          <span><i className="done" />{done} done</span>
          <span><i className="in_review" />{inReview} in review</span>
          <span><i className="in_progress" />{inProgress} in progress</span>
        </p>
      </div>
    </div>
  );
}

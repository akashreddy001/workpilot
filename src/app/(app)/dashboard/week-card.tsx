"use client";

import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { ToastHost } from "@/components/app/toast";
import { addDays, formatDay, mondayOf, relativeDay, weekDays, weekRange, type DayCount, type DayGroup } from "@/lib/dashboard/today";
import { animateSpring, reducedMotion } from "@/lib/motion";

import { TaskRow } from "./rows";

const MAX_WEEKS = 520;

/** The week at a glance: a dot under each day with open work. A day opens into its list of tasks. */
export function WeekCard({ days, today, label, me }: { days: DayCount[]; today: string; label: string; me: string }) {
  const [week, setWeek] = useState({ offset: 0, from: 0 });
  const [open, setOpen] = useState<string | null>(null);
  const monday = addDays(mondayOf(today), week.offset * 7);
  const go = (to: number) => setWeek({ offset: Math.max(-MAX_WEEKS, Math.min(MAX_WEEKS, to)), from: Math.sign(to - week.offset) });

  return (
    <section className="td-card" aria-label={label}>
      <h2>
        {label}
        <span className="td-range" aria-live="polite">{weekRange(monday)}</span>
        <span className="td-wnav">
          {week.offset !== 0 && <button type="button" className="td-tbtn" onClick={() => go(0)}>This week</button>}
          <button type="button" className="orb" aria-label="Previous week" onClick={() => go(week.offset - 1)}><ChevronLeft aria-hidden /></button>
          <button type="button" className="orb" aria-label="Next week" onClick={() => go(week.offset + 1)}><ChevronRight aria-hidden /></button>
        </span>
      </h2>
      <div key={monday} className={`td-wk ${week.from > 0 ? "next" : week.from < 0 ? "prev" : ""}`} role="group" aria-label={label}>
        {weekDays(monday).map((day, i) => {
          const due = days.find((d) => d.day === day);
          const late = day < today && due?.active;
          return (
            <button
              key={day}
              type="button"
              data-day={day}
              className={`td-day${i > 4 ? " wknd" : ""}${open === day ? " open" : ""}`}
              aria-haspopup="dialog"
              aria-current={day === today ? "date" : undefined}
              aria-label={`${formatDay(day, { weekday: "long", month: "long", day: "numeric" })}${day === today ? ", today" : ""}${due ? `, ${due.open} ${due.open === 1 ? "task" : "tasks"} due` : ""}`}
              onClick={() => setOpen(day)}
            >
              {/* Drawn by the stylesheet: "M" isn't part of the spoken name. */}
              <span aria-hidden data-letter={formatDay(day, { weekday: "narrow" })} />
              <b aria-hidden>{Number(day.slice(8))}</b>
              <i className={due ? (late ? "late" : "has") : undefined} aria-hidden />
            </button>
          );
        })}
      </div>
      {open && <DayDialog key={open} day={open} today={today} me={me} version={days} onClosed={() => setOpen(null)} />}
    </section>
  );
}

type Loaded = { groups: DayGroup[]; more: number };

/** A day's tasks, in a panel that grows out of the day and folds back into it. */
function DayDialog({ day, today, me, version, onClosed }: { day: string; today: string; me: string; /** Changes when the page's data does. */ version: unknown; onClosed: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const [data, setData] = useState<Loaded | "failed" | null>(null);

  useEffect(() => {
    const stop = new AbortController();
    fetch(`/dashboard/day?day=${day}`, { signal: stop.signal })
      .then((r) => (r.ok ? (r.json() as Promise<Loaded>) : Promise.reject(new Error(String(r.status)))))
      .then(setData)
      .catch(() => !stop.signal.aborted && setData((d) => (d && d !== "failed" ? d : "failed")));
    return () => stop.abort();
  }, [day, version]);

  /** Grow the empty shell from the day's circle to the panel, or back. */
  function morph(opening: boolean, done: () => void): (() => void) | undefined {
    const dot = document.querySelector<HTMLElement>(`.td-day[data-day="${day}"] b`);
    const box = shell.current;
    const panel = card.current;
    if (!dot || !box || !panel || reducedMotion()) {
      done();
      return;
    }
    const from = dot.getBoundingClientRect();
    const draw = (v: number) => {
      const k = Math.max(-0.02, v / 1000);
      const to = panel.getBoundingClientRect(); // its height changes when the tasks arrive
      const mix = (a: number, b: number) => `${Math.max(0, a + (b - a) * k)}px`;
      const fill = Math.min(1, Math.max(0, opening ? k * 2.2 : k * 1.6 - 0.2)) * 100;
      Object.assign(box.style, {
        display: "block",
        left: mix(from.left, to.left),
        top: mix(from.top, to.top),
        width: mix(from.width, to.width),
        height: mix(from.height, to.height),
        borderRadius: mix(from.width / 2, 26),
        background: `color-mix(in srgb, var(--surface) ${fill}%, var(--accent-solid))`,
        opacity: opening ? "1" : String(Math.min(1, k * 4 + 0.15)),
      });
    };
    let ended = false;
    draw(opening ? 0 : 1000);
    panel.classList.add("morph");
    const stop = opening ? animateSpring(0, 1000, { stiffness: 101, damping: 17 }, draw) : animateSpring(1000, 0, { stiffness: 155, damping: 24 }, draw);
    const end = () => {
      if (ended) return;
      ended = true;
      stop();
      box.style.display = "none";
      panel.classList.remove("morph");
      done();
    };
    setTimeout(end, opening ? 590 : 490);
    return end;
  }

  // Before paint. The clean-up also closes it when the page is hidden: Next
  // keeps visited pages mounted, and an open dialog would block the next one.
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    card.current?.focus({ preventScroll: true });
    busy.current = true;
    const end = morph(true, () => {
      busy.current = false;
    });
    return () => {
      end?.();
      el.close();
    };
    // Once per opening: the parent keys this by day.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function close() {
    const el = ref.current;
    if (!el || busy.current) return;
    busy.current = true;
    el.classList.add("closing");
    setTimeout(
      () =>
        morph(false, () => {
          el.close();
          onClosed();
        }),
      reducedMotion() ? 0 : 80,
    );
  }

  const rel = relativeDay(day, today);
  const weekday = formatDay(day, { weekday: "long" });
  const date = formatDay(day, { month: "long", day: "numeric" });
  const loaded = data && data !== "failed" ? data : null;
  const open = loaded ? loaded.more + loaded.groups.reduce((n, g) => n + (g.label === "Completed" || g.label === "In review" ? 0 : g.tasks.length), 0) : 0;

  return (
    <dialog
      ref={ref}
      className="td-dlg"
      aria-label={`Tasks for ${weekday}, ${date}`}
      onCancel={(e) => {
        // Not one that bubbled up from something inside.
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        close();
      }}
      onClick={(e) => e.target === e.currentTarget && close()}
    >
      <div ref={shell} className="td-shell" aria-hidden />
      <div ref={card} className="td-pop" tabIndex={-1}>
        <div className="td-poph">
          <div>
            <p className="td-rel">{rel}</p>
            <h3>{weekday === rel ? date : `${weekday}, ${date}`}</h3>
            <p className="td-sum" role="status">
              {data === "failed" ? "Couldn’t load this day. Close it and try again." : !loaded ? "Loading…" : open ? `${open} ${open === 1 ? "task" : "tasks"} to finish by then` : "Nothing left to finish by then"}
            </p>
          </div>
          <button type="button" className="wp-x" aria-label="Close" onClick={close}><X aria-hidden /></button>
        </div>
        <div className="td-popb">
          {loaded?.groups.map((g) => (
            <section key={g.label} aria-label={g.label} className={g.late ? "late" : undefined}>
              <h4>{g.label} <span>{g.tasks.length}</span></h4>
              <ul className="td-list">
                {g.tasks.map((t) => <TaskRow key={t.id} task={t} me={me} today={today} status />)}
              </ul>
            </section>
          ))}
          {loaded && loaded.groups.length === 0 && <p className="td-none">No tasks are due by this day.</p>}
          {loaded && loaded.more > 0 && <p className="td-none">And {loaded.more} more due earlier.</p>}
        </div>
      </div>
      <ToastHost inPanel />
    </dialog>
  );
}

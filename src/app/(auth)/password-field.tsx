"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { controlClass } from "@/components/ui/field";
import { cn } from "@/lib/cn";

import { playFailure, playSuccess, revealFrom } from "./password-motion";
import { PasswordToggleButton } from "./password-toggle";

/**
 * What the server said about the last attempt. `n` changes on every answer,
 * so the same outcome twice plays twice. Success only ever comes from here.
 */
export type PasswordOutcome = { kind: "error" | "success"; n: number } | null;

const REDUCE = "(prefers-reduced-motion: reduce)";
const subscribe = (cb: () => void) => {
  const m = window.matchMedia(REDUCE);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};
const useReducedMotion = () =>
  useSyncExternalStore(subscribe, () => window.matchMedia(REDUCE).matches, () => true);

/** Dot spacing and the field's inner padding, in px. */
const PITCH = 12;
const PAD = 14;

type Phase = "typing" | "breaking" | "checking";

/**
 * Edge's own reveal button can't show text that is hidden here, so it is left
 * out. Kept inline: the CSS build doesn't accept this Edge-only selector.
 */
const NO_REVEAL = ".ui-pw-input::-ms-reveal,.ui-pw-input::-ms-clear{display:none}";

/**
 * The sign-in password field. The real input stays in place for typing,
 * password managers, keyboard and screen readers; its text is hidden and a
 * row of dots is drawn over it from the length alone. When the server answers,
 * a layer above the page takes the dots over (see password-motion.ts).
 */
export function PasswordField({
  error,
  outcome,
  onSuccessShown,
  onErrorShown,
}: {
  error?: string;
  outcome: PasswordOutcome;
  /** Called once the checkmark has been seen; the form navigates then. */
  onSuccessShown: () => void;
  /** Called when the refusal's message should appear (answer number). */
  onErrorShown: (n: number) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const dotEls = useRef(new Map<number, HTMLSpanElement>());
  const reduced = useReducedMotion();

  const [count, setCount] = useState(0);
  const [focused, setFocused] = useState(false);
  const [visible, setVisible] = useState(false);
  const [width, setWidth] = useState(0);
  // The answer whose fallen dots have been cleared away.
  const [settled, setSettled] = useState(-1);
  const phase: Phase =
    outcome?.kind === "success" ? "checking" : outcome?.kind === "error" && settled !== outcome.n ? "breaking" : "typing";
  // While the dots are in flight, the field shows neither them nor its line.
  const handedOff = phase === "checking" || (phase === "breaking" && !reduced);
  // Typing after a refusal takes the line back to blue.
  const [editedAfter, setEditedAfter] = useState(-1);

  const sync = useCallback(() => setCount(input.current?.value.length ?? 0), []);

  // Password managers may fill the field without a keystroke.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    sync();
    const onAnim = (e: AnimationEvent) => e.animationName === "ui-autofill" && sync();
    el.addEventListener("animationstart", onAnim);
    el.form?.addEventListener("submit", sync, true);
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => {
      el.removeEventListener("animationstart", onAnim);
      el.form?.removeEventListener("submit", sync, true);
      ro.disconnect();
    };
  }, [sync]);

  const room = Math.max(1, Math.floor((width - PAD * 2) / PITCH));
  const first = Math.max(0, count - room);
  const shown = Array.from({ length: count - first }, (_, k) => first + k);

  const lineState =
    outcome?.kind === "success"
      ? "success"
      : outcome?.kind === "error" && editedAfter !== outcome.n
        ? "error"
        : focused
          ? "focus"
          : "idle";

  // Where the dots are now, for the layer that takes them over. Positions only.
  const dotCentres = () =>
    shown
      .map((i) => dotEls.current.get(i)?.getBoundingClientRect())
      .filter((r): r is DOMRect => Boolean(r))
      .map((r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 }));

  // The dots have left the field (refused): it may be cleared and typed in.
  const [launched, setLaunched] = useState(-1);

  // A refusal: the line becomes a sling, gathers the dots and flings them away.
  useLayoutEffect(() => {
    if (outcome?.kind !== "error") return;
    const n = outcome.n;
    const launch = () => {
      const el = input.current;
      // Emptied only now, once the dots have left. Not a keystroke, so it stays red.
      if (el) el.value = "";
      setCount(0);
      setLaunched(n);
    };
    const field = box.current?.getBoundingClientRect();
    const dots = dotCentres();
    if (!field || !dots.length || reduced) {
      queueMicrotask(() => {
        launch();
        onErrorShown(n);
        setSettled(n);
      });
      return;
    }
    return playFailure({
      dots,
      field,
      onLaunch: launch,
      onReveal: () => onErrorShown(n),
      onSettled: () => setSettled(n),
    });
    // Plays once per answer; the dots are read as they were at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcome, reduced]);

  // Confirmed by the server: the dots curl into a ring and become a checkmark,
  // then the app opens from inside the ring.
  useLayoutEffect(() => {
    if (outcome?.kind !== "success") return;
    const field = box.current?.getBoundingClientRect();
    const sheet = box.current?.closest(".ui-sheet")?.getBoundingClientRect();
    const button = box.current?.closest("form")?.querySelector("button[type=submit]")?.getBoundingClientRect();
    const dots = dotCentres();
    if (reduced || !field || !sheet || !button || !dots.length) {
      const t = window.setTimeout(onSuccessShown, reduced ? 450 : 0);
      return () => window.clearTimeout(t);
    }
    // Large, as in the reference, but always clear of the button below.
    const room = (button.top - sheet.top) / 2 - 24;
    const radius = Math.round(Math.max(44, Math.min(sheet.width * 0.3, room, 124)));
    const center = { x: sheet.left + sheet.width / 2, y: Math.round((sheet.top + button.top) / 2) };
    const solo = box.current?.closest(".ui-solo");
    const from = location.pathname;
    const stop = playSuccess({
      dots,
      field,
      center,
      radius,
      onFade: () => solo?.setAttribute("data-done", ""),
      onOpen: (removeLayer) => revealFrom(center, radius, removeLayer, onSuccessShown, from),
    });
    return () => {
      stop();
      solo?.removeAttribute("data-done");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcome, reduced]);

  return (
    <div>
      <label htmlFor="password" className="block text-sm font-medium text-fg">
        Password
      </label>
      <style>{NO_REVEAL}</style>
      <div
        ref={box}
        className="ui-pw mt-1.5"
        data-state={lineState}
        data-phase={phase}
        data-handed-off={handedOff || undefined}
        data-revealed={visible || undefined}
      >
        <input
          ref={input}
          id="password"
          name="password"
          type={visible ? "text" : "password"}
          autoComplete="current-password"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "password-error" : undefined}
          readOnly={phase === "checking" || (outcome?.kind === "error" && launched !== outcome.n)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onInput={() => {
            sync();
            if (outcome) setEditedAfter(outcome.n);
          }}
          onChange={sync}
          className={cn(controlClass, "ui-pw-input h-11 pr-11")}
        />
        {!visible && (
          <div aria-hidden className="ui-pw-dots">
            {shown.map((i) => (
              <span key={i} className="ui-pw-slot" style={{ transform: `translateX(${(i - first) * PITCH}px)` }}>
                <span
                  className="ui-pw-dot"
                  ref={(el) => {
                    if (el) dotEls.current.set(i, el);
                    else dotEls.current.delete(i);
                  }}
                />
              </span>
            ))}
            {focused && phase === "typing" && (
              <span className="ui-pw-caret" style={{ transform: `translateX(${(count - first) * PITCH}px)` }} />
            )}
          </div>
        )}
        <PasswordToggleButton
          visible={visible}
          onToggle={() => setVisible((v) => !v)}
          disabled={phase === "checking"}
        />
        {reduced && (
          <svg aria-hidden className="ui-pw-check" viewBox="-16 -16 32 32" width="32" height="32">
            <circle r="14" />
            <path d="M-6.5 0.5 L-2 5 L7 -5" />
          </svg>
        )}
        <svg aria-hidden className="ui-pw-line" viewBox="0 0 100 12" preserveAspectRatio="none">
          <path d="M1 2 L99 2" vectorEffect="non-scaling-stroke" />
        </svg>
      </div>
      {error && phase !== "breaking" && (
        <p key={outcome?.n} id="password-error" className="ui-rise mt-1 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** A small ring that turns inside a button while it works. */
export function Spinner() {
  return <span aria-hidden className="ui-spin" />;
}

"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { controlClass } from "@/components/ui/field";
import { cn } from "@/lib/cn";

/** What the line under the password says. Only the server's answer turns it green. */
export type PasswordLine = "idle" | "error" | "success";

const REDUCE = "(prefers-reduced-motion: reduce)";
const subscribe = (cb: () => void) => {
  const m = window.matchMedia(REDUCE);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};
const useReducedMotion = () =>
  useSyncExternalStore(subscribe, () => window.matchMedia(REDUCE).matches, () => true);

const FLAT = "M1 2 Q50 2 99 2";
const SAG = "M1 2 Q50 12 99 2";

/**
 * The password input with a thin line under it: blue while focused, red with
 * a soft sag when the server refuses the sign-in or the field is empty, green
 * once the server has signed the person in.
 */
export function PasswordField({
  error,
  line,
  attempt,
}: {
  error?: string;
  line: PasswordLine;
  /** Changes on every refused attempt, so the sag plays again. */
  attempt: number;
}) {
  const [focused, setFocused] = useState(false);
  // Typing after a refusal takes the line back to blue.
  const [editedAfter, setEditedAfter] = useState(-1);
  const reduced = useReducedMotion();
  const sag = useRef<SVGAnimateElement>(null);

  const state =
    line === "success" ? "success" : line === "error" && editedAfter !== attempt ? "error" : focused ? "focus" : "idle";

  useEffect(() => {
    if (state === "error" && !reduced) sag.current?.beginElement();
  }, [state, attempt, reduced]);

  return (
    <div>
      <label htmlFor="password" className="block text-sm font-medium text-fg">
        Password
      </label>
      <div className="ui-pw mt-1.5" data-state={state}>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "password-error" : undefined}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onInput={() => setEditedAfter(attempt)}
          className={cn(controlClass, "h-11")}
        />
        <svg aria-hidden className="ui-pw-line" viewBox="0 0 100 12" preserveAspectRatio="none">
          <path d={FLAT} vectorEffect="non-scaling-stroke">
            {reduced ? null : (
              <animate
                ref={sag}
                attributeName="d"
                values={`${FLAT};${SAG};${FLAT}`}
                keyTimes="0;0.38;1"
                calcMode="spline"
                keySplines="0.3 0.7 0.4 1;0.3 0.7 0.4 1"
                dur="0.56s"
                begin="indefinite"
                fill="freeze"
              />
            )}
          </path>
        </svg>
      </div>
      {error && (
        <p key={attempt} id="password-error" className="ui-rise mt-1 text-sm text-danger">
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

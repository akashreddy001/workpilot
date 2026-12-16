"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import type { TaskActionState } from "@/app/(app)/tasks/actions";
import { cn } from "@/lib/cn";

type Call = () => Promise<TaskActionState>;
type Toast = { id: number; text: string; error?: boolean; undo?: () => void };
type Act = (call: Call, done: string, undo?: Call) => Promise<TaskActionState>;

const ToastContext = createContext<{ toast: Toast | null; dismiss: () => void; act: Act }>({
  toast: null,
  dismiss: () => {},
  act: (call) => call(),
});

const SHOW_MS = 6000;
let lastId = 0;

/**
 * Short confirmations with Undo. Undo runs the opposite change through the
 * same server action, so it follows the same permission rules.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const dismiss = useCallback(() => setToast(null), []);
  const act = useCallback<Act>(async function act(call, done, undo) {
    let result: TaskActionState;
    try {
      result = await call();
    } catch {
      result = { error: "Couldn't reach WorkPilot. Check your connection and try again." };
    }
    const error = result?.error ?? Object.values(result?.fieldErrors ?? {})[0];
    setToast({
      id: ++lastId,
      text: error ?? done,
      error: Boolean(error),
      undo: !error && undo ? () => void act(undo, "Undone", undefined) : undefined,
    });
    return error && !result?.error ? { ...result, error } : result;
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(dismiss, SHOW_MS);
    return () => clearTimeout(t);
  }, [toast, dismiss]);

  const value = useMemo(() => ({ toast, dismiss, act }), [toast, dismiss, act]);
  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>;
}

/** Run a server action and say what happened. */
export const useAct = () => useContext(ToastContext).act;

/**
 * Where the message shows: once in the app frame, and once inside an open
 * task panel (everything outside a modal dialog can't be clicked).
 */
export function ToastHost({ inPanel = false }: { inPanel?: boolean }) {
  const { toast, dismiss } = useContext(ToastContext);
  return (
    <div role="status" className={cn("wp-toasts", inPanel && "in-panel")}>
      {toast && (
        <div key={toast.id} className="wp-toast">
          <span>{toast.text}</span>
          {toast.undo && (
            <button type="button" onClick={() => { dismiss(); toast.undo?.(); }}>Undo</button>
          )}
        </div>
      )}
    </div>
  );
}

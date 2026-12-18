"use client";

import { useRef, type ReactNode } from "react";

import { endSession, signOut } from "./actions";

/**
 * A sign-out form. The session is ended first; then the sign-in page is
 * loaded in full, so no signed-in page (or its state) stays in memory to be
 * shown again. Without JavaScript the form posts to `signOut`, which
 * redirects on the server.
 */
export function SignOutForm({ className, children }: { className?: string; children: ReactNode }) {
  const busy = useRef(false);
  return (
    <form
      action={signOut}
      className={className}
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy.current) return;
        busy.current = true;
        try {
          await endSession();
        } finally {
          window.location.replace("/login");
        }
      }}
    >
      {children}
    </form>
  );
}

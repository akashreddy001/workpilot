"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";

/** Link between sign-in and sign-up that keeps the `next` destination (e.g. an invitation). */
export function SwitchAuthLink({ href, children }: { href: "/login" | "/signup"; children: React.ReactNode }) {
  const next = useSearchParams().get("next");
  return (
    <Link
      href={next ? `${href}?next=${encodeURIComponent(next)}` : href}
      className="font-medium text-accent underline underline-offset-2 hover:text-accent-hover"
    >
      {children}
    </Link>
  );
}

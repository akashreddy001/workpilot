import type { Metadata } from "next";

import { ButtonLink } from "@/components/ui/button";

export const metadata: Metadata = { title: "Page not found · WorkPilot" };

// Shown for unknown addresses, and for items that don't exist or that the
// signed-in person isn't allowed to see (pages call notFound() rather than
// reveal that something exists).
export default function NotFound() {
  return (
    <main className="ui-solo">
      <div className="ui-sheet text-center">
        <h1>Page not found</h1>
        <p>
          This page doesn&apos;t exist, or you don&apos;t have access to it. If someone sent you this link, check
          you&apos;re signed in with the right account.
        </p>
        <div className="mt-6 flex flex-col gap-2.5">
          <ButtonLink href="/dashboard">Go to Today</ButtonLink>
          <ButtonLink href="/login" variant="secondary">Sign in</ButtonLink>
        </div>
      </div>
    </main>
  );
}

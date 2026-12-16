import type { Metadata } from "next";
import { Suspense } from "react";

import { ButtonLink } from "@/components/ui/button";

export const metadata: Metadata = { title: "Link problem · WorkPilot" };

// Where /auth/confirm sends people whose email link didn't work. The reason
// is only "expired" or "invalid"; nothing else from the link is shown.
const TEXT = {
  expired: {
    title: "That link has expired",
    // Supabase also reports unknown and already-used links as expired.
    body: "Email links work once, for one hour. If you've already used this one to confirm your email, just sign in. Otherwise, ask for a new link below.",
  },
  invalid: {
    title: "That link didn’t work",
    body: "It may have been used already, or copied only in part. If you've already confirmed your email, just sign in. Otherwise, ask for a new link below.",
  },
} as const;

type Props = { searchParams: Promise<{ reason?: string | string[] }> };

// The card's wording depends on the URL, so it's read inside a Suspense
// boundary (the page shell itself is prerendered).
async function Message({ searchParams }: Props) {
  const { reason } = await searchParams;
  const text = reason === "expired" ? TEXT.expired : TEXT.invalid;
  return (
    <>
      <h1>{text.title}</h1>
      <p>{text.body}</p>
    </>
  );
}

export default function AuthErrorPage({ searchParams }: Props) {
  return (
    <main className="ui-solo">
      <div className="ui-sheet">
        <Suspense fallback={<div className="h-20" />}>
          <Message searchParams={searchParams} />
        </Suspense>
        <div className="mt-6 flex flex-col gap-2.5">
          <ButtonLink href="/resend-confirmation">Send a new confirmation link</ButtonLink>
          <ButtonLink href="/forgot-password" variant="secondary">Send a new password-reset link</ButtonLink>
          <ButtonLink href="/login" variant="secondary">Go to sign in</ButtonLink>
        </div>
      </div>
    </main>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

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

const primary =
  "block w-full rounded-md bg-zinc-900 px-4 py-2 text-center text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-200";
const secondary =
  "block w-full rounded-md border border-zinc-300 px-4 py-2 text-center text-sm font-medium text-zinc-900 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-50 dark:hover:bg-zinc-800";

type Props = { searchParams: Promise<{ reason?: string | string[] }> };

// The card's wording depends on the URL, so it's read inside a Suspense
// boundary (the page shell itself is prerendered).
async function Message({ searchParams }: Props) {
  const { reason } = await searchParams;
  const text = reason === "expired" ? TEXT.expired : TEXT.invalid;
  return (
    <>
      <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-50">{text.title}</h1>
      <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{text.body}</p>
    </>
  );
}

export default function AuthErrorPage({ searchParams }: Props) {
  return (
    <main className="flex flex-1 items-center justify-center bg-zinc-50 px-4 py-12 dark:bg-zinc-950">
      <div className="w-full max-w-sm rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <Suspense fallback={<div className="h-20" />}>
          <Message searchParams={searchParams} />
        </Suspense>
        <div className="mt-6 space-y-3">
          <Link href="/resend-confirmation" className={primary}>
            Send a new confirmation link
          </Link>
          <Link href="/forgot-password" className={secondary}>
            Send a new password-reset link
          </Link>
          <Link href="/login" className={secondary}>
            Go to sign in
          </Link>
        </div>
      </div>
    </main>
  );
}

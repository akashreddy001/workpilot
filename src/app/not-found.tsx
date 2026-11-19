import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Page not found · WorkPilot" };

// Shown for unknown addresses, and for items that don't exist or that the
// signed-in person isn't allowed to see (pages call notFound() rather than
// reveal that something exists).
export default function NotFound() {
  return (
    <main className="flex flex-1 items-center justify-center bg-zinc-50 px-4 py-12 dark:bg-zinc-950">
      <div className="w-full max-w-sm rounded-xl border border-zinc-200 bg-white p-6 text-center shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <p className="text-sm font-medium text-zinc-500 dark:text-zinc-400">404</p>
        <h1 className="mt-1 text-xl font-semibold text-zinc-900 dark:text-zinc-50">Page not found</h1>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
          This page doesn&apos;t exist, or you don&apos;t have access to it. If someone sent you this link, check
          you&apos;re signed in with the right account.
        </p>
        <div className="mt-6 space-y-3">
          <Link
            href="/dashboard"
            className="block w-full rounded-md bg-zinc-900 px-4 py-2 text-center text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            Go to your dashboard
          </Link>
          <Link
            href="/login"
            className="block w-full rounded-md border border-zinc-300 px-4 py-2 text-center text-sm font-medium text-zinc-900 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-50 dark:hover:bg-zinc-800"
          >
            Sign in
          </Link>
        </div>
      </div>
    </main>
  );
}

import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Link problem · WorkPilot" };

export default function AuthErrorPage() {
  return (
    <main className="flex flex-1 items-center justify-center px-4 py-12">
      <div className="max-w-sm text-center">
        <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-50">
          That link didn’t work
        </h1>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
          It may have expired or already been used. Try signing in, or sign up
          again to get a new confirmation email.
        </p>
        <Link
          href="/login"
          className="mt-6 inline-block rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white dark:bg-zinc-50 dark:text-zinc-900"
        >
          Go to sign in
        </Link>
      </div>
    </main>
  );
}

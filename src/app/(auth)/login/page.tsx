import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { AuthCard } from "../ui";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in · WorkPilot" };

export default function LoginPage() {
  return (
    <AuthCard
      title="Sign in"
      subtitle="Welcome back to WorkPilot."
      footer={
        <>
          New to WorkPilot?{" "}
          <Link href="/signup" className="font-medium text-zinc-900 underline dark:text-zinc-50">
            Create an account
          </Link>
        </>
      }
    >
      {/* useSearchParams reads the URL at request time, so it needs a boundary. */}
      <Suspense fallback={<div className="h-56" />}>
        <LoginForm />
      </Suspense>
    </AuthCard>
  );
}

import type { Metadata } from "next";
import { Suspense } from "react";

import { AuthCard } from "../ui";
import { SwitchAuthLink } from "../switch-link";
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
          <Suspense fallback={<span>Create an account</span>}>
            <SwitchAuthLink href="/signup">Create an account</SwitchAuthLink>
          </Suspense>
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

import type { Metadata } from "next";
import { Suspense } from "react";

import { AuthCard } from "../ui";
import { SwitchAuthLink } from "../switch-link";
import { SignupForm } from "./signup-form";

export const metadata: Metadata = { title: "Create account · WorkPilot" };

export default function SignupPage() {
  return (
    <AuthCard
      title="Create your account"
      subtitle="Start organizing projects and tasks with your team."
      footer={
        <>
          Already have an account?{" "}
          <Suspense fallback={<span>Sign in</span>}>
            <SwitchAuthLink href="/login">Sign in</SwitchAuthLink>
          </Suspense>
        </>
      }
    >
      {/* useSearchParams reads the URL at request time, so it needs a boundary. */}
      <Suspense fallback={<div className="h-72" />}>
        <SignupForm />
      </Suspense>
    </AuthCard>
  );
}

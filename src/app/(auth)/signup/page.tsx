import type { Metadata } from "next";
import Link from "next/link";

import { AuthCard } from "../ui";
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
          <Link href="/login" className="font-medium text-zinc-900 underline dark:text-zinc-50">
            Sign in
          </Link>
        </>
      }
    >
      <SignupForm />
    </AuthCard>
  );
}

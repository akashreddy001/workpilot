import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { AuthCard, FormAlert } from "@/app/(auth)/ui";
import { isRecentRecovery } from "@/lib/account/schemas";
import { requireUser } from "@/lib/auth/dal";

import { ResetPasswordForm } from "./reset-form";

export const metadata: Metadata = { title: "Choose a new password · WorkPilot", referrer: "no-referrer" };

async function ResetGate() {
  const user = await requireUser();
  if (!isRecentRecovery(user.claims)) {
    return (
      <div className="space-y-4">
        <FormAlert tone="error">
          This page only works from a password reset link, within an hour of opening it.
        </FormAlert>
        <p className="text-sm text-muted">
          To change your password while signed in, go to{" "}
          <Link href="/account" className="font-medium text-accent underline underline-offset-2 hover:text-accent-hover">your account</Link>.
        </p>
      </div>
    );
  }
  return <ResetPasswordForm />;
}

export default function ResetPasswordPage() {
  return (
    <AuthCard
      title="Choose a new password"
      subtitle="You'll be signed out everywhere and can sign in with the new password."
      footer={<Link href="/forgot-password" className="underline">Need a new link?</Link>}
    >
      <Suspense fallback={<div className="h-40" />}>
        <ResetGate />
      </Suspense>
    </AuthCard>
  );
}

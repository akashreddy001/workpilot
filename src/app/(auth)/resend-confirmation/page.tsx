import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { safeNext } from "@/lib/auth/email-links";

import { ResendConfirmationForm } from "../resend-form";
import { AuthCard } from "../ui";

export const metadata: Metadata = { title: "Confirm your email · WorkPilot" };

type Props = { searchParams: Promise<{ next?: string | string[] }> };

async function Form({ searchParams }: Props) {
  const { next } = await searchParams;
  return <ResendConfirmationForm next={safeNext(typeof next === "string" ? next : "")} />;
}

export default function ResendConfirmationPage({ searchParams }: Props) {
  return (
    <AuthCard
      title="Confirm your email"
      subtitle="Enter the email you signed up with and we'll send a new confirmation link."
      footer={
        <>
          Already confirmed?{" "}
          <Link href="/login" className="font-medium text-accent underline underline-offset-2 hover:text-accent-hover">
            Sign in
          </Link>
        </>
      }
    >
      {/* `next` comes from the URL, read at request time inside a boundary. */}
      <Suspense fallback={<div className="h-32" />}>
        <Form searchParams={searchParams} />
      </Suspense>
    </AuthCard>
  );
}

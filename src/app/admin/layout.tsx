import { ArrowLeft, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";

import { Skeleton } from "@/components/ui/display";
import { requireSuperAdmin } from "@/lib/auth/platform";

import { AdminTabs } from "./admin-tabs";

// The Super Admin console lives OUTSIDE the workspace app: a platform operator
// may have no workspace at all. Every page below is gated by requireSuperAdmin
// (non-admins get a 404, so the console's existence isn't revealed).

async function Gate({ children }: { children: ReactNode }) {
  const admin = await requireSuperAdmin();
  return (
    <div className="min-h-dvh bg-bg">
      <header className="sticky top-0 z-30 border-b border-line bg-surface/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-2">
            <span className="inline-flex size-7 items-center justify-center rounded-lg bg-fg text-bg">
              <ShieldCheck className="size-4" aria-hidden />
            </span>
            <span className="text-[15px] font-semibold tracking-tight text-fg">Admin console</span>
          </div>
          <div className="flex items-center gap-3 text-sm">
            <span className="hidden max-w-64 truncate align-middle text-muted sm:inline-block" title={admin.email ?? undefined}>{admin.email}</span>
            <Link href="/dashboard" className="inline-flex items-center gap-1.5 text-muted hover:text-fg">
              <ArrowLeft className="size-4" aria-hidden /> Back to app
            </Link>
          </div>
        </div>
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <AdminTabs />
        </div>
      </header>
      <main id="main" className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8">{children}</main>
    </div>
  );
}

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<div className="mx-auto max-w-6xl space-y-4 p-8"><Skeleton className="h-10 w-64" /><Skeleton className="h-64 rounded-xl" /></div>}>
      <Gate>{children}</Gate>
    </Suspense>
  );
}

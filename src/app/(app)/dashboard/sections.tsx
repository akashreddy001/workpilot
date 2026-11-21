import { Undo2, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { ItemList } from "@/components/app/work-items";
import { Badge, Card, CardHeader, EmptyState, PageHeader, Skeleton } from "@/components/ui/display";
import type { ReviewQueueItem } from "@/lib/tasks/reviews";

/** Dashboard heading shared by all roles. */
export function DashboardHeader({
  firstName,
  workspaceName,
  roleLabel,
  description,
}: {
  firstName: string;
  workspaceName: string;
  roleLabel: string;
  description: string;
}) {
  return (
    <PageHeader
      eyebrow={
        <span className="flex items-center gap-2 text-sm text-muted">
          {workspaceName}
          <Badge tone="accent">{roleLabel}</Badge>
        </span>
      }
      title={`Welcome back, ${firstName}`}
      description={description}
    />
  );
}

/** A card with a title and either a list or an empty state. */
export function Panel({
  title,
  description,
  isEmpty,
  emptyIcon,
  emptyTitle,
  emptyDescription,
  children,
  className,
}: {
  title: string;
  description?: string;
  isEmpty: boolean;
  emptyIcon: LucideIcon;
  emptyTitle: string;
  emptyDescription?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <Card className={className}>
      <CardHeader title={title} description={description} />
      {isEmpty ? (
        <EmptyState
          icon={emptyIcon}
          title={emptyTitle}
          description={emptyDescription}
          className="py-10"
        />
      ) : (
        children
      )}
    </Card>
  );
}

/**
 * Tasks sent back to this person with feedback (review workflow). Hidden when
 * there are none, so it only shows up when there's something to fix.
 */
export function ChangesRequestedPanel({ items }: { items: ReviewQueueItem[] }) {
  if (items.length === 0) return null;
  return (
    <Card>
      <CardHeader title="Changes requested" description="Sent back to you with feedback. Make the changes, then submit for review again." />
      <ItemList>
        {items.map((t) => (
          <li key={t.id} className="relative px-5 py-3 transition-colors hover:bg-surface-hover/60">
            <p className="flex items-center gap-2 text-sm font-medium text-fg">
              <Undo2 className="size-4 shrink-0 text-warning" aria-hidden />
              <Link
                href={`/tasks/${t.id}`}
                className="truncate after:absolute after:inset-0 hover:underline focus-visible:outline-none focus-visible:after:ring-4 focus-visible:after:ring-[var(--ring)]"
              >
                {t.title}
              </Link>
              <span className="shrink-0 font-mono text-xs font-normal text-muted">{t.projectKey}-{t.number}</span>
            </p>
            {t.note && <p className="mt-1 line-clamp-2 pl-6 text-sm text-muted">“{t.note}”</p>}
          </li>
        ))}
      </ItemList>
    </Card>
  );
}

export function StatGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">{children}</div>;
}

export function DashboardSkeleton() {
  return (
    <div className="space-y-8" aria-busy="true" aria-label="Loading dashboard">
      <div className="space-y-2">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-[116px] rounded-xl" />
        ))}
      </div>
      <div className="grid gap-6 xl:grid-cols-3">
        <Skeleton className="h-80 rounded-xl xl:col-span-2" />
        <Skeleton className="h-80 rounded-xl" />
      </div>
    </div>
  );
}

import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Badge, Card, CardHeader, EmptyState, PageHeader, Skeleton } from "@/components/ui/display";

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

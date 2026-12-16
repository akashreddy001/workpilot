import { Skeleton } from "@/components/ui/display";

export function PanelSkeleton() {
  return (
    <div className="space-y-5 px-5.5 py-5" aria-busy>
      <span className="sr-only" role="status">Loading task…</span>
      <Skeleton className="h-4 w-40" />
      <Skeleton className="h-7 w-4/5" />
      <Skeleton className="h-44 rounded-2xl" />
      <Skeleton className="h-24 rounded-2xl" />
    </div>
  );
}

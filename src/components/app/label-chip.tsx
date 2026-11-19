import { cn } from "@/lib/cn";
import { CHIP_CLASS, chipOverflow, type Label } from "@/lib/labels/logic";

/** One label as a small coloured chip. Long names are cut with "…" (full name on hover). */
export function LabelChip({ label, className }: { label: Pick<Label, "name" | "color">; className?: string }) {
  return (
    <span
      title={label.name}
      className={cn(
        "inline-flex max-w-40 items-center truncate rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset",
        CHIP_CLASS[label.color],
        className,
      )}
    >
      {label.name}
    </span>
  );
}

/** Up to `max` chips, then "+N" for the rest (names in its tooltip and for screen readers). */
export function LabelChips({ labels, max = 3, className }: { labels: Label[]; max?: number; className?: string }) {
  if (labels.length === 0) return null;
  const { shown, hidden } = chipOverflow(labels, max);
  const rest = labels.slice(max).map((l) => l.name).join(", ");
  return (
    <span className={cn("flex min-w-0 flex-wrap items-center gap-1", className)}>
      <span className="sr-only">Labels: </span>
      {shown.map((l) => (
        <LabelChip key={l.id} label={l} />
      ))}
      {hidden > 0 && (
        <span title={rest} className="rounded-full bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium text-muted">
          +{hidden}
          <span className="sr-only"> more: {rest}</span>
        </span>
      )}
    </span>
  );
}

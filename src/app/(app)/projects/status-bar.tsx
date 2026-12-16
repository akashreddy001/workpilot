export type StatusCounts = { done: number; inReview: number; inProgress: number; todo: number; overdue: number };

export function countsOf(p: { done: number; inReview: number; inProgress: number; open: number; overdue: number }): StatusCounts {
  return { done: p.done, inReview: p.inReview, inProgress: p.inProgress, todo: p.open - p.inReview - p.inProgress, overdue: p.overdue };
}

const PARTS = [["d", "done", "done"], ["v", "inReview", "in review"], ["p", "inProgress", "in progress"], ["t", "todo", "to do"]] as const;

/** How a project's tasks stand, as one bar in the status colours. */
export function StatusBar({ counts }: { counts: StatusCounts }) {
  const total = counts.done + counts.inReview + counts.inProgress + counts.todo;
  return (
    <span
      role="img"
      aria-label={total ? PARTS.map(([, k, l]) => `${counts[k]} ${l}`).join(", ") : "No tasks"}
      className={`pj-dist${total ? "" : " none"}`}
    >
      {/* Shares of 1, so the bar can grow from nothing. Empty parts leave no gap. */}
      {PARTS.map(([c, k]) => counts[k] > 0 && <i key={c} className={c} style={{ "--g": counts[k] / total } as React.CSSProperties} />)}
    </span>
  );
}

export function StatusLegend({ counts }: { counts: StatusCounts }) {
  return (
    <span className="pj-stat">
      {PARTS.map(([c, k, l]) => counts[k] > 0 && <span key={c} className={`lg-${c}`}><i className={c} aria-hidden /><b>{counts[k]}</b> {l}</span>)}
      {counts.overdue > 0 && <span className="late"><i aria-hidden /><b>{counts.overdue}</b> overdue</span>}
    </span>
  );
}

/** The project's mark: the first letters of its key. */
export function ProjectGlyph({ projectKey, large }: { projectKey: string; large?: boolean }) {
  return <span className={`pj-glyph${large ? " l" : ""}`} aria-hidden>{projectKey.slice(0, 2)}</span>;
}

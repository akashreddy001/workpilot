/** The small status mark: empty, half, ringed or filled. Decorative; always next to the status in words. */
export function StatusDot({ status }: { status: "todo" | "in_progress" | "in_review" | "done" | "cancelled" }) {
  return <span className={`wp-sdot ${status}`} aria-hidden />;
}

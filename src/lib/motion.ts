export type Spring = { stiffness: number; damping: number; velocity?: number };

export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Animate a number with a spring (mass 1). Calls `onUpdate` every frame and
 * once with the exact target at the end. Returns a function that stops it.
 * With reduced motion it jumps straight to the target.
 */
export function animateSpring(from: number, to: number, { stiffness, damping, velocity = 0 }: Spring, onUpdate: (value: number) => void): () => void {
  if (reducedMotion() || (from === to && velocity === 0)) {
    onUpdate(to);
    return () => {};
  }
  let x = from;
  let v = velocity;
  let last = performance.now();
  let frame = requestAnimationFrame(function tick(now) {
    // Small fixed steps stay stable after a dropped frame.
    let left = Math.min(0.064, Math.max(0, (now - last) / 1000));
    last = now;
    while (left > 0) {
      const dt = Math.min(0.004, left);
      v += (-stiffness * (x - to) - damping * v) * dt;
      x += v * dt;
      left -= dt;
    }
    if (Math.abs(x - to) < 0.1 && Math.abs(v) < 2) {
      onUpdate(to);
      return;
    }
    onUpdate(x);
    frame = requestAnimationFrame(tick);
  });
  return () => cancelAnimationFrame(frame);
}

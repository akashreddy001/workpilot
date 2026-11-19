// Rate limit rules and the failed sign-in guard (pure, unit tested).
// Enforcement against the database lives in rate-limit.ts.

export type Limit = { max: number; seconds: number; message: string };

export const LIMITS = {
  comment: [
    { max: 10, seconds: 60, message: "You're commenting very quickly. Wait a minute and try again." },
    { max: 300, seconds: 3600, message: "You've reached the limit of 300 comments an hour. Try again later." },
  ],
  task: [
    { max: 30, seconds: 60, message: "You're creating tasks very quickly. Wait a minute and try again." },
    { max: 500, seconds: 3600, message: "You've reached the limit of 500 new tasks an hour. Try again later." },
  ],
  upload: [
    { max: 20, seconds: 600, message: "You've started 20 uploads in 10 minutes. Wait a few minutes and try again." },
    { max: 200, seconds: 86_400, message: "You've reached the limit of 200 uploads a day. Try again tomorrow." },
  ],
  invite: [
    { max: 20, seconds: 3600, message: "You've sent 20 invitations in the last hour. Try again later." },
    { max: 100, seconds: 86_400, message: "You've reached the limit of 100 invitations a day. Try again tomorrow." },
  ],
} satisfies Record<string, Limit[]>;

export type LimitKind = keyof typeof LIMITS;

/** The first limit that `counts` (one per limit, same order) has reached, if any. Pure. */
export function exceeded(limits: Limit[], counts: number[]): Limit | null {
  return limits.find((l, i) => counts[i] >= l.max) ?? null;
}

// ---------- Failed sign-ins (best effort) ----------
// Supabase Auth already limits sign-in attempts per IP. This adds a per
// email+IP lock after repeated failures, kept in this server process's memory:
// it resets on restart and isn't shared between instances, so it's a speed
// bump, not the main protection.

const FAIL_WINDOW_MS = 15 * 60_000;
const FAIL_MAX = 10;
const failures = new Map<string, number[]>();

export const failedLoginGuard = {
  isLocked(key: string, now = Date.now()): boolean {
    const recent = (failures.get(key) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);
    if (recent.length === 0) failures.delete(key);
    else failures.set(key, recent);
    return recent.length >= FAIL_MAX;
  },
  recordFailure(key: string, now = Date.now()): void {
    const recent = (failures.get(key) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);
    recent.push(now);
    failures.set(key, recent);
    // Keep memory bounded.
    if (failures.size > 10_000) failures.delete(failures.keys().next().value!);
  },
  clear(key: string): void {
    failures.delete(key);
  },
};

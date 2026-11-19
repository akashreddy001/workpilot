import { z } from "zod";

export const PASSWORD_MIN = 8;
// bcrypt (used by Supabase Auth) ignores everything after 72 bytes.
export const PASSWORD_MAX_BYTES = 72;

export const displayNameSchema = z
  .string()
  .trim()
  .min(2, "Enter at least 2 characters.")
  .max(80, "Use 80 characters or fewer.");

const newPassword = z
  .string()
  .min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`)
  .refine((v) => new TextEncoder().encode(v).length <= PASSWORD_MAX_BYTES, "That password is too long.");

function matching<T extends { password: string; confirm: string }>(v: T, ctx: z.RefinementCtx) {
  if (v.password !== v.confirm) ctx.addIssue({ code: "custom", path: ["confirm"], message: "The passwords don't match." });
}

/** Changing the password while signed in: the current one is required. */
export const passwordChangeSchema = z
  .object({ current: z.string().min(1, "Enter your current password."), password: newPassword, confirm: z.string() })
  .superRefine((v, ctx) => {
    matching(v, ctx);
    if (v.current && v.current === v.password) {
      ctx.addIssue({ code: "custom", path: ["password"], message: "Choose a password different from your current one." });
    }
  });

/** Setting a new password from a recovery link. */
export const passwordResetSchema = z.object({ password: newPassword, confirm: z.string() }).superRefine(matching);

export const resetRequestSchema = z.object({
  email: z.string().trim().toLowerCase().max(320).email("Enter a valid email address."),
});

const RECOVERY_WINDOW_SECONDS = 60 * 60;

/**
 * Was this session opened from an email link (proof the person controls the
 * inbox) within the last hour? Supabase records how a session was
 * authenticated in the token's `amr` claim: "recovery" for the PKCE reset
 * flow, "otp" for token-hash email links. A normal sign-in is "password", so a
 * borrowed or stolen signed-in session can't set a new password here without
 * the current one.
 */
export function isRecentRecovery(claims: Record<string, unknown>, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  const amr = claims.amr;
  if (!Array.isArray(amr)) return false;
  return amr.some((entry) => {
    const e = entry as { method?: unknown; timestamp?: unknown };
    return (
      (e?.method === "recovery" || e?.method === "otp") &&
      typeof e.timestamp === "number" &&
      nowSeconds - e.timestamp >= -60 &&
      nowSeconds - e.timestamp <= RECOVERY_WINDOW_SECONDS
    );
  });
}

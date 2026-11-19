// Links in Supabase auth emails (sign-up confirmation, password reset).
//
// Pure functions, so the rules are unit-tested. The /auth/confirm route and
// the auth actions use them. Nothing here depends on how the email is
// delivered, so turning production email on later needs no code change:
//   - the app builds `<site>/auth/confirm?next=<path>` and passes it to
//     Supabase as the redirect;
//   - the email template appends `&token_hash=…&type=email|recovery`
//     (docs/supabase-email-templates.md);
//   - /auth/confirm checks the token on the server and sends the person on.

export const DEFAULT_NEXT = "/dashboard";
export const RESET_PASSWORD_PATH = "/reset-password";

/** Only same-site relative paths, so `next` can never send someone off-site. */
export function safeNext(value: unknown, fallback = DEFAULT_NEXT): string {
  const next = typeof value === "string" ? value : "";
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  // Control characters (tabs, newlines) are stripped by URL parsers and could
  // turn "/\t/evil.example" into "//evil.example".
  if (/[\u0000-\u001f\u007f]/.test(next)) return fallback;
  return next;
}

/** The redirect address given to Supabase for confirmation and reset emails. */
export function confirmLink(origin: string, next: string): string {
  return `${origin.replace(/\/+$/, "")}/auth/confirm?next=${encodeURIComponent(safeNext(next))}`;
}

// The only link types WorkPilot sends. Magic links, invites and email changes
// are not used, so those tokens are refused here even if one were issued.
const LINK_TYPES = ["email", "signup", "recovery"] as const;
export type EmailLinkType = (typeof LINK_TYPES)[number];

export type EmailLinkAuth = {
  verifyOtp(params: { type: EmailLinkType; token_hash: string }): Promise<{ error: { code?: string } | null }>;
  exchangeCodeForSession(code: string): Promise<{ error: { code?: string } | null }>;
};

export type EmailLinkFailure = "expired" | "invalid";
export type EmailLinkResult = { ok: true; path: string } | { ok: false; reason: EmailLinkFailure };

/**
 * Checks the token in an email link and decides where to send the person.
 * A reset link always lands on the new-password form, whatever `next` says.
 */
export async function resolveEmailLink(params: URLSearchParams, auth: EmailLinkAuth): Promise<EmailLinkResult> {
  const tokenHash = params.get("token_hash");
  const type = params.get("type");
  const code = params.get("code");
  const next = safeNext(params.get("next"));

  let error: { code?: string } | null;
  let isRecovery = false;
  if (tokenHash && type) {
    if (!(LINK_TYPES as readonly string[]).includes(type)) return { ok: false, reason: "invalid" };
    isRecovery = type === "recovery";
    ({ error } = await auth.verifyOtp({ type: type as EmailLinkType, token_hash: tokenHash }));
  } else if (code) {
    // Supabase's default template (PKCE flow).
    ({ error } = await auth.exchangeCodeForSession(code));
  } else {
    return { ok: false, reason: "invalid" };
  }

  if (error) return { ok: false, reason: error.code === "otp_expired" ? "expired" : "invalid" };
  return { ok: true, path: isRecovery ? RESET_PASSWORD_PATH : next };
}

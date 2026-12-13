// Outgoing email, behind one small interface so features don't depend on the
// provider.
//
// Senders never throw: a failure returns { sent: false, reason }, and the
// feature falls back to showing a link the user can copy (invites do this).
//
// Configuration (server-side only):
//   EMAIL_PROVIDER  unset or "disabled" -> nothing is sent
//                   "resend"            -> Resend's HTTP API
//                   "log"               -> development only: the email is
//                                          printed to the server console
//                                          instead of sent. Refused when
//                                          NODE_ENV is "production", because
//                                          invitation links are secrets.
//   RESEND_API_KEY  a Resend key with "sending access" only (secret)
//   EMAIL_FROM      e.g. "WorkPilot <no-reply@workpilot.example.com>", on a
//                   domain verified in Resend
//
// Supabase's own emails (sign-up confirmation, password reset) don't go
// through here: Supabase sends them via Resend's SMTP (runbook, Resend setup).

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  /** Resend remembers it for 24 h and won't send the same email twice. */
  idempotencyKey?: string;
};

/**
 * On failure, `code` is Resend's error name (or "network_error"/"timeout"),
 * `retryable` says whether trying again later can succeed, and
 * `retryAfterSeconds` is Resend's retry-after header, when given.
 */
export type EmailResult =
  | { sent: true }
  | { sent: false; reason: string; code?: string; retryable?: boolean; retryAfterSeconds?: number };

export interface EmailSender {
  send(message: EmailMessage): Promise<EmailResult>;
}

export const disabledEmailSender: EmailSender = {
  async send() {
    return { sent: false, reason: "Email delivery isn't set up yet." };
  },
};

const NOT_SENT = "The email couldn't be sent.";
const RESEND_URL = "https://api.resend.com/emails";
const TIMEOUT_MS = 10_000;

type Env = Record<string, string | undefined>;

/** A sender that uses Resend's HTTP API. `fetchImpl` is for tests. */
export function resendEmailSender(
  config: { apiKey: string; from: string },
  fetchImpl: typeof fetch = fetch,
): EmailSender {
  return {
    async send({ to, subject, text, idempotencyKey }) {
      try {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
        };
        if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
        const res = await fetchImpl(RESEND_URL, {
          method: "POST",
          headers,
          // A subject is one line; drop any line breaks from user-supplied names.
          body: JSON.stringify({ from: config.from, to: [to], subject: subject.replace(/[\r\n]+/g, " "), text }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (res.ok) return { sent: true };
        // Log the status and Resend's error name only: no key, no recipient.
        const name = await res
          .json()
          .then((b: { name?: unknown }) => (typeof b?.name === "string" ? b.name : "unknown"))
          .catch(() => "unknown");
        console.error(JSON.stringify({ level: "error", event: "email_failed", provider: "resend", status: res.status, error: name }));
        const retryAfter = Number(res.headers?.get?.("retry-after"));
        return {
          sent: false,
          reason: NOT_SENT,
          code: errorCode(name),
          retryable: isRetryable(res.status, name),
          ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfterSeconds: retryAfter } : {}),
        };
      } catch (error) {
        const kind = error instanceof Error ? error.name : "unknown";
        console.error(JSON.stringify({ level: "error", event: "email_failed", provider: "resend", error: kind }));
        // Network trouble or our timeout: the email may or may not have gone
        // out; a retry with the same idempotency key is safe.
        return { sent: false, reason: NOT_SENT, code: kind === "TimeoutError" ? "timeout" : "network_error", retryable: true };
      }
    },
  };
}

/** A short, safe code for logs and the database: lowercase letters, digits, _. */
function errorCode(name: string) {
  const code = name.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 64);
  return code || "unknown";
}

/**
 * Worth trying again later: rate limits and quotas (429), Resend's own
 * trouble (5xx), and an idempotent request still in progress (409
 * concurrent_idempotent_requests). Everything else (bad key, unverified
 * domain, invalid request) won't fix itself.
 */
export function isRetryable(status: number, name: string) {
  if (status === 429 || status >= 500) return true;
  return status === 409 && name === "concurrent_idempotent_requests";
}

/** Development only: prints the email to the server console instead of sending it. */
export function logEmailSender(write: (line: string) => void = console.info): EmailSender {
  return {
    async send({ to, subject, text }) {
      const lines = ["--- email (EMAIL_PROVIDER=log, not sent) ---", `To: ${to}`, `Subject: ${subject.replace(/[\r\n]+/g, " ")}`, "", text, "--- end of email ---"];
      write(lines.join("\n"));
      return { sent: true };
    },
  };
}

/** The configured sender. An unknown provider is a deployment mistake, so it throws. */
export function getEmailSender(provider = process.env.EMAIL_PROVIDER, env: Env = process.env): EmailSender {
  if (!provider || provider === "disabled") return disabledEmailSender;
  if (provider === "log") {
    if (env.NODE_ENV === "production") {
      console.error(JSON.stringify({ level: "error", event: "email_misconfigured", provider, problem: "log provider is for development only" }));
      return { send: async () => ({ sent: false, reason: NOT_SENT }) };
    }
    return logEmailSender();
  }
  if (provider === "resend") {
    const apiKey = env.RESEND_API_KEY?.trim();
    const from = env.EMAIL_FROM?.trim();
    if (!apiKey || !from) {
      console.error(JSON.stringify({ level: "error", event: "email_misconfigured", provider, missing: [!apiKey && "RESEND_API_KEY", !from && "EMAIL_FROM"].filter(Boolean) }));
      return { send: async () => ({ sent: false, reason: NOT_SENT }) };
    }
    return resendEmailSender({ apiKey, from });
  }
  throw new Error(`EMAIL_PROVIDER "${provider}" isn't implemented.`);
}

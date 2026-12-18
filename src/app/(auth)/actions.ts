"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { resetRequestSchema } from "@/lib/account/schemas";
import { confirmLink, RESET_PASSWORD_PATH, safeNext } from "@/lib/auth/email-links";
import { failedLoginGuard } from "@/lib/security/limits";
import { createClient } from "@/lib/supabase/server";

export type AuthFormState =
  | {
      error?: string;
      fieldErrors?: Partial<Record<"name" | "email" | "password", string>>;
      message?: string;
      email?: string;
      name?: string;
      /** Sign-in refused because the email isn't confirmed yet: offer a resend. */
      needsConfirmation?: boolean;
      /** Where to land after confirming, kept for a resend; or after signing in. */
      next?: string;
      /** The server accepted the password and set the session. */
      signedIn?: boolean;
    }
  | undefined;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Base address for links in auth emails. The configured site address wins;
// the request's Origin header is only a development fallback (Supabase also
// refuses redirects that aren't on its allow list).
async function siteOrigin(): Promise<string> {
  return process.env.NEXT_PUBLIC_SITE_URL ?? (await headers()).get("origin") ?? "http://localhost:3000";
}

export async function login(
  _prev: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  const fieldErrors: NonNullable<AuthFormState>["fieldErrors"] = {};
  if (!EMAIL_RE.test(email)) fieldErrors.email = "Enter a valid email address.";
  if (!password) fieldErrors.password = "Enter your password.";
  if (Object.keys(fieldErrors).length) return { fieldErrors, email };

  // Best-effort lock after repeated failures for this email from this address
  // (Supabase Auth's own per-IP limits are the main protection).
  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "unknown";
  const guardKey = `${email.toLowerCase()}|${ip}`;
  const tooMany = { error: "Too many sign-in attempts. Wait a few minutes, or reset your password.", email };
  if (failedLoginGuard.isLocked(guardKey)) return tooMany;

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });

  if (error) {
    if (error.status === 429 || error.code === "over_request_rate_limit") return tooMany;
    // An outage isn't a wrong password: say so, and don't count it as a failure.
    if (error.status && error.status >= 500) {
      console.error("sign-in unavailable", error.status, error.code);
      return { error: "Sign-in isn't available right now. Please try again in a moment.", email };
    }
    failedLoginGuard.recordFailure(guardKey);
    if (error.code === "email_not_confirmed") {
      // Only reached with the right password, so this reveals nothing new.
      return {
        error: "Confirm your email first. Check your inbox for the link.",
        email,
        needsConfirmation: true,
        next: safeNext(formData.get("next")),
      };
    }
    // Same message for unknown email and wrong password.
    return { error: "Incorrect email or password.", email };
  }

  failedLoginGuard.clear(guardKey);
  // The form shows a short "signed in" moment, then opens this page.
  return { signedIn: true, next: safeNext(formData.get("next")) };
}

export async function signup(
  _prev: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  const fieldErrors: NonNullable<AuthFormState>["fieldErrors"] = {};
  if (name.length < 2) fieldErrors.name = "Enter your name.";
  if (!EMAIL_RE.test(email)) fieldErrors.email = "Enter a valid email address.";
  if (password.length < 8)
    fieldErrors.password = "Use at least 8 characters.";
  if (Object.keys(fieldErrors).length) return { fieldErrors, email, name };

  // Where to land after confirming (e.g. back to an invitation).
  const next = safeNext(formData.get("next"));

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: { name },
      emailRedirectTo: confirmLink(await siteOrigin(), next),
    },
  });

  if (error) {
    if (error.code === "weak_password") {
      return { fieldErrors: { password: error.message }, email, name };
    }
    if (error.code === "email_address_invalid") {
      return {
        fieldErrors: { email: "This email address can’t be used. Try another one." },
        email,
        name,
      };
    }
    if (error.code === "email_address_not_authorized") {
      // Supabase's built-in email service only sends to project team members.
      return {
        error: "We can’t send a confirmation email to this address yet. Contact your WorkPilot admin.",
        email,
        name,
      };
    }
    if (error.code === "over_email_send_rate_limit") {
      return {
        error: "Too many sign-up emails were sent. Try again in a few minutes.",
        email,
        name,
      };
    }
    return { error: "Could not create the account. Try again.", email, name };
  }

  // Email confirmation off: Supabase returns a session right away.
  if (data.session) redirect(next);

  return {
    message: `We sent a confirmation link to ${email}. Open it to finish signing up.`,
    email,
    next,
  };
}

export async function requestPasswordReset(
  _prev: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const parsed = resetRequestSchema.safeParse({ email: String(formData.get("email") ?? "") });
  if (!parsed.success) {
    return { fieldErrors: { email: "Enter a valid email address." }, email: String(formData.get("email") ?? "") };
  }
  const { email } = parsed.data;
  const supabase = await createClient();
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: confirmLink(await siteOrigin(), RESET_PASSWORD_PATH),
  });
  // Same answer whether the account exists, the email was sent or Supabase
  // rate-limited it: Supabase only rate-limits addresses it would really
  // email, so a different message there would reveal who has an account.
  if (error?.status && error.status >= 500) {
    console.error("password reset unavailable", error.status, error.code);
    return { error: "Email can't be sent right now. Please try again in a moment.", email };
  }
  if (error) console.error("password reset request failed", error.code);
  return {
    message: `If an account exists for ${email}, we've sent it a link to reset the password. Only one email goes out per minute, so if you asked a moment ago, wait a minute before trying again.`,
  };
}

export async function resendConfirmation(
  _prev: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const email = String(formData.get("email") ?? "").trim();
  const next = safeNext(formData.get("next"));
  if (!EMAIL_RE.test(email)) return { fieldErrors: { email: "Enter a valid email address." }, email, next };

  const supabase = await createClient();
  const { error } = await supabase.auth.resend({
    type: "signup",
    email,
    options: { emailRedirectTo: confirmLink(await siteOrigin(), next) },
  });
  if (error?.status && error.status >= 500) {
    console.error("resend confirmation unavailable", error.status, error.code);
    return { error: "Email can't be sent right now. Please try again in a moment.", email, next };
  }
  if (error) console.error("resend confirmation failed", error.code);
  // Same answer whether the account exists, is already confirmed, or the
  // email was rate-limited (Supabase only rate-limits addresses it would
  // really email, so a separate message would reveal who has an account).
  return {
    message: `If ${email} has an account waiting to be confirmed, we've sent it a new link, which works for one hour. Only one email goes out per minute, so if you asked a moment ago, wait a minute before trying again.`,
    email,
    next,
  };
}

/** Ends this browser's session. The caller then loads the sign-in page. */
export async function endSession() {
  const supabase = await createClient();
  await supabase.auth.signOut();
}

/** Sign-out without JavaScript: end the session, then go to sign-in. */
export async function signOut() {
  await endSession();
  redirect("/login");
}

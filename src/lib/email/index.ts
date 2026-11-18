// Outgoing email, behind one small interface so a provider (e.g. Resend,
// Postmark, SES) can be plugged in later without touching the features.
//
// Only the "disabled" sender exists today: no email service has been chosen
// or paid for. Features must handle { sent: false } by showing the user
// another way (e.g. a link to copy).

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
};

export type EmailResult = { sent: true } | { sent: false; reason: string };

export interface EmailSender {
  send(message: EmailMessage): Promise<EmailResult>;
}

export const disabledEmailSender: EmailSender = {
  async send() {
    return { sent: false, reason: "Email delivery isn't set up yet." };
  },
};

/**
 * The configured sender. EMAIL_PROVIDER is unset (or "disabled") today; any
 * other value fails loudly until that provider is implemented and approved.
 */
export function getEmailSender(provider = process.env.EMAIL_PROVIDER): EmailSender {
  if (!provider || provider === "disabled") return disabledEmailSender;
  throw new Error(`EMAIL_PROVIDER "${provider}" isn't implemented.`);
}

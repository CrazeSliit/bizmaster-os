/**
 * Outbound email adapter (3.1). M1 ships the SMTP transport (SMTP_URL);
 * the Gmail API transport (service account) is added with the Google
 * integrations in M3 behind the same interface. Tests inject a fake.
 */
import nodemailer from "nodemailer";

export interface OutboundEmail {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  readonly name: string;
  send(message: OutboundEmail): Promise<void>;
}

const FROM = process.env.MAIL_FROM ?? "BIZmaster OS <no-reply@bizmastersolutions.lk>";

export function smtpMailer(url: string): Mailer {
  const transport = nodemailer.createTransport(url);
  return {
    name: "smtp",
    async send(m) {
      await transport.sendMail({ from: FROM, to: m.to, subject: m.subject, text: m.text });
    },
  };
}

/** The configured transport, or null when none is set up (deliveries are then marked skipped). */
export function configuredMailer(): Mailer | null {
  const url = process.env.SMTP_URL;
  return url ? smtpMailer(url) : null;
}

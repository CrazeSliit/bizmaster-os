/**
 * Outbound email adapter (3.1). SMTP transport (SMTP_URL); a Gmail API
 * transport (service account) can sit behind the same interface. Tests
 * inject a fake.
 */
import nodemailer from "nodemailer";

export interface OutboundEmail {
  to: string;
  subject: string;
  text: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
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
      await transport.sendMail({ from: FROM, to: m.to, subject: m.subject, text: m.text, attachments: m.attachments });
    },
  };
}

/** The configured transport, or null when none is set up (deliveries are then marked skipped). */
export function configuredMailer(): Mailer | null {
  const url = process.env.SMTP_URL;
  return url ? smtpMailer(url) : null;
}

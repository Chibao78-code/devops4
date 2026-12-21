// email (spec section 6.4, TL decision D13): send one message over SMTP to Mailpit, without
// authentication or TLS. Delivery is at least once: when the worker dies after the server accepted the
// message but before the job is marked done, the next attempt sends it again with the same Message-ID
// (BR-P82, A-13). The address, subject and text are never logged (BR-P92).
import type { EmailJob } from '@flashmart/jobs';
import type { Logger } from '@flashmart/telemetry';
import { createTransport } from 'nodemailer';
import { errorCode } from '../errors.ts';
import type { Attempt, JobResult } from '../runner.ts';

/** Milliseconds (BR-P66). */
export const SMTP_TIMEOUTS = {
  connectionTimeout: 5_000,
  greetingTimeout: 5_000,
  socketTimeout: 10_000,
} as const;

export interface OutgoingEmail {
  from: string;
  to: string;
  subject: string;
  text: string;
  messageId: string;
}

/** The part of a nodemailer transport the job uses; tests pass a fake. */
export interface Mailer {
  sendMail(message: OutgoingEmail): Promise<unknown>;
  close(): void;
}

export function createMailer(config: { SMTP_HOST: string; SMTP_PORT: number }): Mailer {
  return createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: false,
    ignoreTLS: true,
    ...SMTP_TIMEOUTS,
  });
}

export interface EmailDeps {
  mailer: Mailer;
  logger: Logger;
  /** EMAIL_FROM. */
  from: string;
}

export async function sendEmail(
  { mailer, logger, from }: EmailDeps,
  email: EmailJob,
  attempt: Attempt,
): Promise<JobResult> {
  const started = performance.now();
  try {
    await mailer.sendMail({
      from,
      to: email.to,
      subject: email.subject,
      text: email.text,
      messageId: email.message_id,
    });
  } catch (err) {
    logger[attempt.willRetry ? 'warn' : 'error'](
      {
        event: 'email.failed',
        order_id: email.order_id,
        kind: email.kind,
        attempt: attempt.number,
        will_retry: attempt.willRetry,
        error_code: errorCode(err),
        err,
      },
      'email.failed',
    );
    throw err;
  }
  logger.info(
    {
      event: 'email.sent',
      order_id: email.order_id,
      kind: email.kind,
      message_id: email.message_id,
      attempt: attempt.number,
      duration_ms: Math.round(performance.now() - started),
    },
    'email.sent',
  );
  return { result: 'sent' };
}

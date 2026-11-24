import { Logger } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { Resend } from 'resend';
import { emailFrom, emailProvider, type Env, type EmailProvider } from '../config/env.js';

export interface OutgoingEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface DeliveryReceipt {
  /** The provider's own id for the accepted message, for cross-referencing in their dashboard. */
  providerMessageId: string | null;
}

/**
 * A delivery failure classified for the outbox worker.
 *
 * `permanent` failures are ones no amount of retrying can fix — a malformed recipient, an
 * unverified sender domain, a revoked API key. Retrying those would burn the five attempts and
 * delay nothing but the admin finding out, so the worker fails them immediately.
 */
export class MailDeliveryError extends Error {
  constructor(
    message: string,
    readonly permanent: boolean,
    /** Honours a provider's rate-limit back-off instead of our own exponential schedule. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'MailDeliveryError';
  }
}

export interface Mailer {
  readonly provider: EmailProvider;
  /** A short, loggable description of where mail is going, with no credentials in it. */
  readonly description: string;
  send(message: OutgoingEmail): Promise<DeliveryReceipt>;
}

/**
 * Resend error names that describe the request rather than a transient fault. Taken from
 * Resend's documented error list; anything unrecognised is treated as transient so a new or
 * renamed server-side error still gets retried rather than silently dropped.
 */
const RESEND_PERMANENT_ERRORS = new Set([
  'validation_error',
  'missing_required_field',
  'invalid_from_address',
  'invalid_to_address',
  'invalid_attachment',
  'invalid_scope',
  'invalid_access',
  'invalid_api_key',
  'restricted_api_key',
  'not_found',
  'method_not_allowed',
  'invalid_idempotent_request',
  'concurrent_idempotent_requests',
  'security_error',
]);

function isPermanentResendError(name: string | undefined, statusCode: number | undefined): boolean {
  if (name && RESEND_PERMANENT_ERRORS.has(name)) return true;
  // 4xx other than 408 Timeout and 429 Too Many Requests is a problem with the request itself.
  if (statusCode && statusCode >= 400 && statusCode < 500) return statusCode !== 408 && statusCode !== 429;
  return false;
}

/** Delivery through the Resend HTTP API. */
class ResendMailer implements Mailer {
  readonly provider = 'resend' as const;
  readonly description: string;
  private readonly client: Resend;
  private readonly from: string;
  /**
   * Resend's default limit is 2 requests/second. The outbox sends a batch in a loop, so sends
   * are spaced out here rather than relying on 429s and back-off to pace us. The pacing is
   * per-process, which is enough because the outbox advisory lock means only one replica is
   * sending at a time; were that ever relaxed, replicas would each pace to the full limit and
   * the 429 back-off in `send` would become the only brake.
   */
  private static readonly MIN_INTERVAL_MS = 550;
  private nextSendAt = 0;

  constructor(
    private readonly env: Env,
    from: string,
  ) {
    this.client = new Resend(env.RESEND_API_KEY);
    this.from = from;
    this.description = `Resend API as ${from}`;
  }

  private async pace(): Promise<void> {
    const wait = this.nextSendAt - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    this.nextSendAt = Date.now() + ResendMailer.MIN_INTERVAL_MS;
  }

  async send(message: OutgoingEmail): Promise<DeliveryReceipt> {
    await this.pace();
    let result: Awaited<ReturnType<Resend['emails']['send']>>;
    try {
      result = await this.client.emails.send({
        from: this.from,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        ...(this.env.EMAIL_REPLY_TO ? { replyTo: this.env.EMAIL_REPLY_TO } : {}),
      });
    } catch (error) {
      // The SDK throws only for transport-level problems (DNS, TLS, socket). Always worth a retry.
      throw new MailDeliveryError(`Could not reach the Resend API: ${(error as Error).message}`, false);
    }
    // Resend reports API errors in the response body instead of throwing, so this must be checked.
    if (result.error) {
      const { name, message: detail } = result.error;
      const statusCode = (result.error as { statusCode?: number }).statusCode;
      const permanent = isPermanentResendError(name, statusCode);
      const retryAfterMs = name === 'rate_limit_exceeded' || statusCode === 429 ? 10_000 : undefined;
      throw new MailDeliveryError(`Resend rejected the message (${name ?? 'unknown_error'}): ${detail}`, permanent, retryAfterMs);
    }
    if (!result.data?.id) {
      throw new MailDeliveryError('Resend returned no message id, so delivery could not be confirmed.', false);
    }
    return { providerMessageId: result.data.id };
  }
}

/** Delivery through an SMTP relay. Kept for local Mailpit and self-hosted relays. */
class SmtpMailer implements Mailer {
  readonly provider = 'smtp' as const;
  readonly description: string;
  private readonly transporter: Transporter;

  constructor(
    private readonly env: Env,
    private readonly from: string,
  ) {
    this.transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } : undefined,
      connectionTimeout: 10_000,
      socketTimeout: 20_000,
    });
    this.description = `SMTP ${env.SMTP_HOST}:${env.SMTP_PORT} as ${from}`;
  }

  async send(message: OutgoingEmail): Promise<DeliveryReceipt> {
    try {
      const info = await this.transporter.sendMail({
        from: this.from,
        replyTo: this.env.EMAIL_REPLY_TO,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
      });
      return { providerMessageId: info.messageId ?? null };
    } catch (error) {
      const code = (error as { responseCode?: number }).responseCode;
      // 5xx SMTP replies are permanent rejections; 4xx are "try again later".
      throw new MailDeliveryError((error as Error).message, Boolean(code && code >= 500 && code < 600));
    }
  }
}

/**
 * Builds the mailer for the current configuration, or returns null when no sender or transport
 * is configured — in which case the outbox records messages as SKIPPED rather than pretending.
 */
export function createMailer(env: Env, logger?: Logger): Mailer | null {
  const provider = emailProvider(env);
  const from = emailFrom(env);
  if (provider === 'none' || !from) {
    logger?.warn(
      'Email delivery is not configured. Set RESEND_API_KEY and MAIL_FROM (recommended) or SMTP_HOST and MAIL_FROM. Messages will be recorded as SKIPPED and not delivered.',
    );
    return null;
  }
  if (provider === 'resend') return new ResendMailer(env, from);
  return new SmtpMailer(env, from);
}

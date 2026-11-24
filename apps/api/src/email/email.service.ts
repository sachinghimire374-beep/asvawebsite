import { BadRequestException, Inject, Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ENV, type Env } from '../config/env.js';
import { EmailStatus } from '../generated/prisma/client.js';
import { LOCKS, withAdvisoryLock } from '../common/locks.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { createMailer, MailDeliveryError, type Mailer } from './mailer.js';
import type { RenderedEmail } from './templates.js';

const MAX_ATTEMPTS = 5;
const BATCH_SIZE = 20;
/**
 * How long a claimed message may sit in SENDING before another worker treats it as abandoned.
 * It only has to outlast one delivery attempt — comfortably more than the SMTP socket timeout
 * and any provider back-off — because the attempt is already counted at claim time.
 */
const CLAIM_LEASE_MS = 5 * 60_000;

/** Conservative recipient check: a single @, no spaces, a dotted domain. */
export function isEmailAddress(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(value);
}

/** A message claimed by this worker, with `attempts` already including the attempt in progress. */
interface ClaimedMessage {
  id: string;
  toAddress: string;
  subject: string;
  html: string;
  text: string;
  category: string;
  attempts: number;
}

export interface EnqueueOptions {
  /**
   * Idempotency key. A message whose key is already in the outbox is silently dropped, so a
   * retried or duplicated request can never deliver the same notification twice. With several
   * recipients the key is suffixed per address.
   */
  dedupeKey?: string;
  /** Links candidate-facing mail to its application so delivery status shows in the admin. */
  applicationId?: string;
}

/**
 * Outbox-based email delivery. `enqueue` stores the message; a scheduled worker hands it to the
 * configured transport (Resend when RESEND_API_KEY is set, otherwise SMTP) and retries transient
 * failures with exponential back-off. When no transport is configured, messages are stored as
 * SKIPPED and a warning is logged — nothing is ever reported as sent unless the provider
 * accepted it.
 */
@Injectable()
export class EmailService implements OnModuleInit {
  private readonly logger = new Logger(EmailService.name);
  private mailer: Mailer | null = null;

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit(): void {
    this.mailer = createMailer(this.env, this.logger);
    if (this.mailer) this.logger.log(`Email delivery ready: ${this.mailer.description}`);
  }

  get configured(): boolean {
    return this.mailer !== null;
  }

  /** `resend`, `smtp` or `none` — lets the admin explain why mail is not going out. */
  get provider(): string {
    return this.mailer?.provider ?? 'none';
  }

  async enqueue(to: string | string[], email: RenderedEmail, category: string, options: EnqueueOptions = {}): Promise<void> {
    const recipients = [...new Set((Array.isArray(to) ? to : [to]).filter((address) => isEmailAddress(address)))];
    if (!recipients.length) {
      this.logger.warn(`Email not queued: no valid recipient address (category=${category})`);
      return;
    }
    const status = this.configured ? EmailStatus.PENDING : EmailStatus.SKIPPED;
    const { count } = await this.prisma.emailMessage.createMany({
      // `dedupeKey` is unique, so a duplicate enqueue is skipped instead of raising.
      skipDuplicates: true,
      data: recipients.map((toAddress, index) => ({
        dedupeKey: options.dedupeKey ? (recipients.length > 1 ? `${options.dedupeKey}#${index}` : options.dedupeKey) : null,
        applicationId: options.applicationId ?? null,
        toAddress,
        subject: email.subject,
        html: email.html,
        text: email.text,
        category,
        status,
        lastError: this.configured ? null : 'Email delivery is not configured on the API server',
      })),
    });
    if (options.dedupeKey && count < recipients.length) {
      this.logger.log(`Duplicate notification suppressed: already queued (category=${category}, dedupeKey=${options.dedupeKey})`);
    }
    if (!this.configured) {
      this.logger.warn(`Email not sent: no mail transport is configured (category=${category}, recipients=${recipients.length})`);
    }
  }

  /**
   * Puts a FAILED or SKIPPED message back in the queue for immediate delivery. Used by the
   * admin "retry" action; a message that is pending or already sent is left alone.
   */
  async retry(id: string): Promise<{ id: string; status: EmailStatus }> {
    const message = await this.prisma.emailMessage.findUnique({ where: { id }, select: { id: true, status: true } });
    if (!message) throw new NotFoundException('Email message not found');
    if (message.status === EmailStatus.SENT) {
      throw new BadRequestException({ code: 'ALREADY_SENT', message: 'This email was already delivered.' });
    }
    // A worker is holding this message right now. Re-queueing it would hand the same message to
    // a second send, so the candidate could receive it twice.
    if (message.status === EmailStatus.SENDING) {
      throw new BadRequestException({ code: 'ALREADY_SENDING', message: 'This email is being delivered right now. Refresh in a moment to see the outcome.' });
    }
    if (!this.mailer) {
      throw new BadRequestException({
        code: 'EMAIL_NOT_CONFIGURED',
        message: 'No mail transport is configured on the API server (set RESEND_API_KEY and MAIL_FROM), so this email cannot be sent.',
      });
    }
    const updated = await this.prisma.emailMessage.update({
      where: { id },
      data: { status: EmailStatus.PENDING, attempts: 0, lastError: null, nextAttemptAt: new Date() },
      select: { id: true, status: true },
    });
    // Deliver now rather than waiting for the next cron tick, so the admin sees the outcome.
    await this.processOutbox();
    return updated;
  }

  @Cron(CronExpression.EVERY_30_SECONDS, { name: 'email-outbox', disabled: process.env.SCHEDULER_ENABLED === 'false' })
  async processOutbox(): Promise<number> {
    const mailer = this.mailer;
    if (!mailer) return 0;
    // Claiming and delivering are deliberately separate: the provider call must not happen
    // inside the claiming transaction. A batch of 20 messages against an unreachable relay
    // takes minutes, which would blow the transaction timeout and roll back every attempt
    // count and error message written along the way — leaving the same batch to be retried,
    // identically, for ever. Outside it, each outcome is committed on its own.
    const batch = await this.claimBatch();
    let sent = 0;
    for (const message of batch) if (await this.deliver(mailer, message)) sent++;
    return sent;
  }

  /**
   * Marks up to `BATCH_SIZE` due messages as SENDING and returns them. The advisory lock makes
   * the read-then-mark pair atomic across replicas, and the transaction holds nothing but those
   * two statements, so it commits in milliseconds.
   */
  private async claimBatch(): Promise<ClaimedMessage[]> {
    const now = new Date();
    const claimed = await withAdvisoryLock(this.prisma, LOCKS.EMAIL_OUTBOX, async (tx) => {
      const due = await tx.emailMessage.findMany({
        // An expired lease on a SENDING row means the worker that claimed it never came back
        // (crash, redeploy, lost connection), so the message is due again.
        where: { status: { in: [EmailStatus.PENDING, EmailStatus.SENDING] }, nextAttemptAt: { lte: now } },
        orderBy: { createdAt: 'asc' },
        take: BATCH_SIZE,
        select: { id: true, toAddress: true, subject: true, html: true, text: true, category: true, attempts: true },
      });
      if (!due.length) return [];
      await tx.emailMessage.updateMany({
        where: { id: { in: due.map((message) => message.id) } },
        // The attempt is counted here rather than after the send, so a message that kills the
        // worker mid-delivery still exhausts its attempts instead of being retried for ever.
        data: { status: EmailStatus.SENDING, attempts: { increment: 1 }, nextAttemptAt: new Date(now.getTime() + CLAIM_LEASE_MS) },
      });
      return due.map((message) => ({ ...message, attempts: message.attempts + 1 }));
    });
    return claimed ?? [];
  }

  /** Delivers one claimed message and records the outcome. Returns true when it was accepted. */
  private async deliver(mailer: Mailer, message: ClaimedMessage): Promise<boolean> {
    const { id, toAddress, subject, html, text, category, attempts } = message;
    try {
      const { providerMessageId } = await mailer.send({ to: toAddress, subject, html, text });
      await this.prisma.emailMessage.update({
        where: { id },
        data: { status: EmailStatus.SENT, sentAt: new Date(), lastError: null, provider: mailer.provider, providerMessageId },
      });
      return true;
    } catch (error) {
      // A permanent rejection is not worth four more attempts: fail it now so the admin sees
      // the real reason on the application instead of a message that sits "pending" for hours.
      const permanent = error instanceof MailDeliveryError && error.permanent;
      const failed = permanent || attempts >= MAX_ATTEMPTS;
      const retryAfterMs = (error instanceof MailDeliveryError && error.retryAfterMs) || 2 ** attempts * 60_000;
      const reason = (error as Error).message.slice(0, 500);
      await this.prisma.emailMessage.update({
        where: { id },
        data: {
          status: failed ? EmailStatus.FAILED : EmailStatus.PENDING,
          lastError: reason,
          nextAttemptAt: new Date(Date.now() + retryAfterMs),
          provider: mailer.provider,
        },
      });
      // The reason is interpolated into the message rather than passed as a log field, so the
      // formatter can never drop it: a bare "Email delivery failed" line is undiagnosable.
      this.logger.error(
        `Email delivery ${failed ? (permanent ? 'rejected permanently' : 'failed, giving up') : 'failed, will retry'} via ` +
          `${mailer.provider}: ${reason} (id=${id}, to=${toAddress}, category=${category}, attempt=${attempts}/${MAX_ATTEMPTS})`,
      );
      return false;
    }
  }
}

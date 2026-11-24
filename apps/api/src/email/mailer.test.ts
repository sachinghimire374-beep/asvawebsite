import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../config/env.js';
import { emailProvider, isEmailConfigured, senderAddress } from '../config/env.js';

const send = vi.fn();
vi.mock('resend', () => ({ Resend: class { emails = { send } } }));

const { createMailer, MailDeliveryError } = await import('./mailer.js');

const env = (over: Partial<Env>) => ({ SMTP_PORT: 587, SMTP_SECURE: false, ...over }) as Env;

describe('provider selection', () => {
  it('prefers Resend when its key is present, even alongside SMTP settings', () => {
    expect(emailProvider(env({ RESEND_API_KEY: 're_test_key_1234', MAIL_FROM: 'noreply@asva.com.np', SMTP_HOST: 'smtp.gmail.com' }))).toBe('resend');
  });

  it('falls back to SMTP when no Resend key is set', () => {
    expect(emailProvider(env({ SMTP_HOST: 'localhost', MAIL_FROM: 'noreply@asva.com.np' }))).toBe('smtp');
  });

  it('is unconfigured without a sender, however complete the transport is', () => {
    expect(emailProvider(env({ RESEND_API_KEY: 're_test_key_1234' }))).toBe('none');
    expect(isEmailConfigured(env({ RESEND_API_KEY: 're_test_key_1234' }))).toBe(false);
    expect(createMailer(env({ RESEND_API_KEY: 're_test_key_1234' }))).toBeNull();
  });

  it('is unconfigured without a transport, however complete the sender is', () => {
    expect(emailProvider(env({ MAIL_FROM: 'noreply@asva.com.np' }))).toBe('none');
  });

  it('honours the legacy EMAIL_FROM when MAIL_FROM is unset, and prefers MAIL_FROM when both are set', () => {
    expect(senderAddress(env({ EMAIL_FROM: 'old@asva.com.np' }))).toBe('old@asva.com.np');
    expect(senderAddress(env({ MAIL_FROM: 'noreply@asva.com.np', EMAIL_FROM: 'old@asva.com.np' }))).toBe('noreply@asva.com.np');
  });
});

describe('Resend delivery', () => {
  const mailer = () => createMailer(env({ RESEND_API_KEY: 're_test_key_1234', MAIL_FROM: 'noreply@asva.com.np', EMAIL_FROM_NAME: 'ASVA Innovation Lab' }))!;
  const message = { to: 'candidate@example.com', subject: 'Interview Invitation', html: '<p>hi</p>', text: 'hi' };

  beforeEach(() => {
    send.mockReset();
    vi.useFakeTimers();
  });

  /**
   * Sends and advances the pacing timer. The result handlers are attached synchronously, before
   * the timers run, so a rejection is never momentarily unhandled.
   */
  const sendNow = async (mail = mailer()) => {
    const settled = mail.send(message).then(
      (value) => () => value,
      (error: unknown) => () => {
        throw error;
      },
    );
    await vi.runAllTimersAsync();
    return (await settled)();
  };

  it('sends from the named address and returns the provider message id', async () => {
    send.mockResolvedValue({ data: { id: 'abc-123' }, error: null });
    await expect(sendNow()).resolves.toEqual({ providerMessageId: 'abc-123' });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ from: '"ASVA Innovation Lab" <noreply@asva.com.np>', to: 'candidate@example.com', text: 'hi' }));
  });

  it('treats a rejection reported in the response body as a failure, not a success', async () => {
    // Resend reports API errors in the body rather than throwing; missing this would mark
    // an undelivered message as SENT.
    send.mockResolvedValue({ data: null, error: { name: 'validation_error', message: 'The asva.com.np domain is not verified.' } });
    await expect(sendNow()).rejects.toMatchObject({ permanent: true, message: expect.stringContaining('not verified') });
  });

  it('fails permanently on a 4xx and transiently on a 5xx', async () => {
    send.mockResolvedValue({ data: null, error: { name: 'invalid_access', message: 'denied', statusCode: 403 } });
    await expect(sendNow()).rejects.toMatchObject({ permanent: true });
    send.mockResolvedValue({ data: null, error: { name: 'internal_server_error', message: 'oops', statusCode: 500 } });
    await expect(sendNow()).rejects.toMatchObject({ permanent: false });
  });

  it('retries a rate limit after the provider back-off rather than failing', async () => {
    send.mockResolvedValue({ data: null, error: { name: 'rate_limit_exceeded', message: 'Too many requests', statusCode: 429 } });
    await expect(sendNow()).rejects.toMatchObject({ permanent: false, retryAfterMs: 10_000 });
  });

  it('retries a network failure', async () => {
    send.mockRejectedValue(new Error('ECONNRESET'));
    await expect(sendNow()).rejects.toMatchObject({ permanent: false, message: expect.stringContaining('ECONNRESET') });
  });

  it('refuses to report success when no message id comes back', async () => {
    send.mockResolvedValue({ data: null, error: null });
    await expect(sendNow()).rejects.toBeInstanceOf(MailDeliveryError);
  });

  it('paces consecutive sends to stay under the provider rate limit', async () => {
    send.mockResolvedValue({ data: { id: 'x' }, error: null });
    const mail = mailer();
    await sendNow(mail);
    const second = mail.send(message);
    expect(send).toHaveBeenCalledTimes(1); // still waiting out the interval
    await vi.runAllTimersAsync();
    await second;
    expect(send).toHaveBeenCalledTimes(2);
  });
});

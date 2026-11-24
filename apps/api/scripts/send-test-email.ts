/**
 * Sends a real test email through the configured transport, to check that delivery works
 * before trusting it with candidate mail. It uses the same mailer and templates as the running
 * API, so a success here means the sender, the DNS records and the API key are all good.
 *
 *   npm run mail:test -w @asva/api                        # simulated: Resend accepts and discards
 *   npm run mail:test -w @asva/api -- you@example.com     # real delivery to that address
 *
 * It deliberately bypasses the database outbox: this checks delivery, not queueing, so it can
 * be run against a deployment without touching any data.
 */
import { existsSync } from 'node:fs';
import { config } from 'dotenv';
import { emailProvider, loadEnv, senderAddress } from '../src/config/env.js';
import { createMailer, MailDeliveryError } from '../src/email/mailer.js';
import { renderEmail } from '../src/email/templates.js';

for (const file of ['.env', '../../.env']) if (existsSync(file)) config({ path: file, quiet: true });

/** Resend accepts this address and simulates a delivery without anything reaching an inbox. */
const SIMULATED = 'delivered@resend.dev';

async function main() {
  const to = process.argv[2] ?? SIMULATED;
  const env = loadEnv();
  const mailer = createMailer(env);

  console.log(`Provider : ${emailProvider(env)}`);
  console.log(`Sender   : ${senderAddress(env) ?? '(none)'}`);
  console.log(`Recipient: ${to}${to === SIMULATED ? ' (simulated — nothing reaches an inbox)' : ''}`);

  if (!mailer) {
    console.error('\nNo mail transport is configured. Set RESEND_API_KEY and MAIL_FROM, or SMTP_HOST and MAIL_FROM.');
    process.exitCode = 1;
    return;
  }
  console.log(`Transport: ${mailer.description}\n`);

  // The real interview-invitation layout, so the test also shows how the template renders.
  const email = renderEmail('Test — Interview Invitation – ASVA Innovation Lab', {
    companyName: 'Asva Innovation Lab Pvt. Ltd.',
    siteUrl: env.FRONTEND_URL.replace(/\/$/, ''),
    preheader: 'Delivery test for the recruitment notification system.',
    notice: 'This is a test message sent to verify email delivery. No interview has been scheduled.',
    heading: 'Email delivery test',
    paragraphs: [
      'If you are reading this, the recruitment notification system can deliver mail.',
      'This uses the same template as a real interview invitation.',
    ],
    rows: [
      ['Sent at', new Date().toISOString()],
      ['Transport', mailer.provider],
      ['From', senderAddress(env) ?? ''],
    ],
    signOff: ['Kind regards,', 'Recruitment Team — ASVA Innovation Lab'],
    footerNote: 'Automated delivery test. No action is required.',
  });

  const startedAt = Date.now();
  try {
    const { providerMessageId } = await mailer.send({ to, subject: email.subject, html: email.html, text: email.text });
    console.log(`ACCEPTED in ${Date.now() - startedAt}ms`);
    console.log(`Provider message id: ${providerMessageId}`);
    console.log('\nThe provider accepted the message. Check its dashboard for the delivery result.');
  } catch (error) {
    const permanent = error instanceof MailDeliveryError && error.permanent;
    console.error(`\nREJECTED after ${Date.now() - startedAt}ms (${permanent ? 'permanent — retrying will not help' : 'transient — a retry may succeed'})`);
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}

await main();

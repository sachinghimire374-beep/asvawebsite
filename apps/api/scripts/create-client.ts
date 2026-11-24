/**
 * Creates a client-portal account with an owner who can sign in straight away.
 *
 *   npm run client:create -- --account "Acme Ltd" --email owner@acme.com --name "Acme Owner"
 *
 * Normally clients are onboarded from Admin → Client accounts, which emails an invitation
 * link. This script exists for the cases where that is not practical: the first smoke test
 * of a new environment, or a deployment with no mail provider configured. The password is
 * read from a hidden prompt, or from CLIENT_PASSWORD for non-interactive use.
 */
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { config } from 'dotenv';
import { PrismaPg } from '@prisma/adapter-pg';
import argon2 from 'argon2';
import { checkPasswordStrength, emailSchema } from '@asva/shared';
import { PrismaClient } from '../src/generated/prisma/client.js';

for (const file of ['.env', '../../.env']) if (existsSync(file)) config({ path: file, quiet: true });

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

function prompt(question: string, hidden = false): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      const write = (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput;
      (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
        write.call(rl, s.startsWith(question) ? s : '*');
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer);
    });
  });
}

const slugify = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  try {
    const accountName = (arg('account') ?? (await prompt('Client organisation name: '))).trim();
    if (!accountName) throw new Error('An organisation name is required');
    const slug = slugify(arg('slug') ?? accountName);
    if (!slug) throw new Error('Could not derive a slug from the organisation name — pass --slug');

    const email = emailSchema.parse(arg('email') ?? (await prompt('Owner email: ')));
    const name = (arg('name') ?? (await prompt('Owner full name: '))).trim();
    if (!name) throw new Error('A name is required');

    let password = process.env.CLIENT_PASSWORD;
    if (!password) {
      password = await prompt('Password (min 12 chars, mixed character types): ', true);
      const confirm = await prompt('Confirm password: ', true);
      if (password !== confirm) throw new Error('Passwords do not match');
    }
    const problems = checkPasswordStrength(password, email);
    if (problems.length) throw new Error(`Weak password:\n - ${problems.join('\n - ')}`);

    const existing = await prisma.clientUser.findUnique({ where: { email }, select: { accountId: true } });
    const account = await prisma.clientAccount.upsert({
      where: { slug },
      create: { name: accountName, slug },
      update: { name: accountName, status: 'ACTIVE' },
    });
    if (existing && existing.accountId !== account.id) {
      throw new Error(`${email} already belongs to a different client account. Portal emails are unique across all accounts.`);
    }

    const passwordHash = await argon2.hash(password, { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
    const now = new Date();
    const user = await prisma.clientUser.upsert({
      where: { email },
      create: { accountId: account.id, email, name, passwordHash, role: 'OWNER', emailVerifiedAt: now, passwordChangedAt: now },
      update: { name, passwordHash, role: 'OWNER', isActive: true, failedLoginAttempts: 0, lockedUntil: null, passwordChangedAt: now },
    });
    // Resetting the password invalidates any session the account already had, as a reset does in the portal.
    await prisma.clientSession.updateMany({
      where: { clientUserId: user.id, revokedAt: null },
      data: { revokedAt: now, revokedReason: 'password-changed' },
    });
    await prisma.auditLog.create({
      data: { actorEmail: 'system:cli', action: 'client.user.created', targetType: 'ClientUser', targetId: user.id, metadata: { email, account: account.slug, role: 'OWNER', via: 'client:create' } },
    });
    console.log(`\n✔ Client owner ready: ${email}  (${account.name} / ${account.slug})`);
    console.log(`  Sign in at ${process.env.FRONTEND_URL ?? 'http://localhost:3000'}/client/login`);
    console.log('  Add websites for this account from Admin → Client accounts.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(`\n✖ ${(error as Error).message}`);
  process.exitCode = 1;
});

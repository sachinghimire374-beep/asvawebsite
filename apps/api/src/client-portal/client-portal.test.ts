import { describe, expect, it } from 'vitest';
import { capabilitiesForRole, CLIENT_CAPABILITIES, effectiveCapabilities } from '@asva/shared';
import { envSchema } from '../config/env.js';
import { MissingEncryptionKeyError, SecretBox, secretAad } from './secret-box.js';

const KEY = 'dGVzdC1vbmx5LWtleS1tYXRlcmlhbC1mb3ItYWVzLTI1Ng==';

function box(key?: string): SecretBox {
  return new SecretBox({ CLIENT_SECRET_ENCRYPTION_KEY: key } as never);
}

describe('SecretBox', () => {
  it('round-trips a secret', () => {
    const b = box(KEY);
    const aad = secretAad('11111111-1111-1111-1111-111111111111', 'panelPassword');
    const sealed = b.encrypt('s3cret-panel-pw', aad);
    expect(sealed).not.toContain('s3cret-panel-pw');
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(b.decrypt(sealed, aad)).toBe('s3cret-panel-pw');
  });

  it('produces a different ciphertext each time (random IV)', () => {
    const b = box(KEY);
    const aad = secretAad('site-a', 'whmApiToken');
    expect(b.encrypt('same-value', aad)).not.toBe(b.encrypt('same-value', aad));
  });

  it('refuses a ciphertext bound to another site or field', () => {
    const b = box(KEY);
    const sealed = b.encrypt('pw', secretAad('site-a', 'panelPassword'));
    expect(() => b.decrypt(sealed, secretAad('site-b', 'panelPassword'))).toThrow(/could not be decrypted/i);
    expect(() => b.decrypt(sealed, secretAad('site-a', 'whmApiToken'))).toThrow(/could not be decrypted/i);
  });

  it('refuses a tampered ciphertext', () => {
    const b = box(KEY);
    const aad = secretAad('site-a', 'panelPassword');
    const [version, iv, tag, ciphertext] = b.encrypt('pw', aad).split('.');
    const flipped = `${ciphertext.slice(0, -2)}${ciphertext.at(-1)}${ciphertext.at(-2)}`;
    expect(() => b.decrypt([version, iv, tag, flipped].join('.'), aad)).toThrow();
  });

  it('refuses a secret sealed with a different key', () => {
    const sealed = box(KEY).encrypt('pw', secretAad('site-a', 'panelPassword'));
    const other = box('a-completely-different-passphrase-at-least-32-chars');
    expect(() => other.decrypt(sealed, secretAad('site-a', 'panelPassword'))).toThrow(/different encryption key|could not be decrypted/i);
  });

  it('accepts a passphrase as well as a raw 32-byte key', () => {
    const b = box('a-passphrase-of-at-least-32-characters-long');
    const aad = secretAad('site-a', 'panelPassword');
    expect(b.decrypt(b.encrypt('pw', aad), aad)).toBe('pw');
  });

  it('reports itself unconfigured and refuses to store anything without a key', () => {
    const b = box(undefined);
    expect(b.configured).toBe(false);
    expect(() => b.encrypt('pw', 'aad')).toThrow(MissingEncryptionKeyError);
  });
});

describe('client capabilities', () => {
  it('gives owners every capability and viewers only read access', () => {
    expect(capabilitiesForRole('OWNER')).toContain(CLIENT_CAPABILITIES.CREDENTIALS_REVEAL);
    expect(capabilitiesForRole('MANAGER')).toContain(CLIENT_CAPABILITIES.PANEL_LAUNCH);
    expect(capabilitiesForRole('MANAGER')).not.toContain(CLIENT_CAPABILITIES.CREDENTIALS_REVEAL);
    expect(capabilitiesForRole('VIEWER')).toEqual([CLIENT_CAPABILITIES.SITE_VIEW]);
  });

  it('lets a per-site grant narrow a role but never widen it', () => {
    expect(effectiveCapabilities('MANAGER', [CLIENT_CAPABILITIES.SITE_VIEW])).toEqual([CLIENT_CAPABILITIES.SITE_VIEW]);
    // A grant naming a capability the role lacks does not confer it.
    expect(effectiveCapabilities('VIEWER', [CLIENT_CAPABILITIES.PANEL_LAUNCH, CLIENT_CAPABILITIES.SITE_VIEW])).toEqual([CLIENT_CAPABILITIES.SITE_VIEW]);
    // An empty grant means "whatever the role allows".
    expect(effectiveCapabilities('MANAGER', [])).toEqual(capabilitiesForRole('MANAGER'));
  });
});

describe('client portal environment', () => {
  const base = {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    JWT_ACCESS_SECRET: 'x'.repeat(40),
    TOKEN_HASH_SECRET: 'y'.repeat(40),
  };

  it('defaults the portal on and needs no encryption key outside production', () => {
    const env = envSchema.parse(base);
    expect(env.CLIENT_PORTAL_ENABLED).toBe(true);
    expect(env.CLIENT_SECRET_ENCRYPTION_KEY).toBeUndefined();
  });

  it('rejects a short encryption key', () => {
    const result = envSchema.safeParse({ ...base, CLIENT_SECRET_ENCRYPTION_KEY: 'too-short' });
    expect(result.success).toBe(false);
  });

  it('requires an encryption key in production when the portal is enabled', () => {
    const prod = { ...base, NODE_ENV: 'production', COOKIE_SECURE: 'true' };
    expect(envSchema.safeParse(prod).success).toBe(false);
    expect(envSchema.safeParse({ ...prod, CLIENT_PORTAL_ENABLED: 'false' }).success).toBe(true);
    expect(envSchema.safeParse({ ...prod, CLIENT_SECRET_ENCRYPTION_KEY: KEY }).success).toBe(true);
  });

  it('refuses to reuse a token secret as the encryption key in production', () => {
    const result = envSchema.safeParse({
      ...base,
      NODE_ENV: 'production',
      COOKIE_SECURE: 'true',
      CLIENT_SECRET_ENCRYPTION_KEY: base.JWT_ACCESS_SECRET,
    });
    expect(result.success).toBe(false);
  });
});

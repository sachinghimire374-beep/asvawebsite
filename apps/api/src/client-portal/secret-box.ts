import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';

/**
 * Authenticated encryption for the hosting-panel secrets stored against a client site.
 *
 * Format: `v1.<iv base64url>.<authTag base64url>.<ciphertext base64url>`. The version prefix
 * makes a future key rotation or algorithm change readable without a schema migration, and the
 * GCM tag means a tampered-with ciphertext fails loudly instead of decrypting to garbage.
 *
 * `aad` binds a ciphertext to the row it belongs to (the site id and the field name), so a
 * value copied from one site's column into another's — by a bad migration or a SQL-level
 * attacker — will not decrypt.
 */
const VERSION = 'v1';
const IV_BYTES = 12;

export class MissingEncryptionKeyError extends Error {
  constructor() {
    super(
      'CLIENT_SECRET_ENCRYPTION_KEY is not configured, so hosting panel credentials cannot be stored or read. ' +
        'Generate one with `openssl rand -base64 32` and set it on the API.',
    );
    this.name = 'MissingEncryptionKeyError';
  }
}

@Injectable()
export class SecretBox {
  private readonly logger = new Logger(SecretBox.name);
  private readonly key: Buffer | null;

  constructor(@Inject(ENV) env: Env) {
    this.key = env.CLIENT_SECRET_ENCRYPTION_KEY ? deriveKey(env.CLIENT_SECRET_ENCRYPTION_KEY) : null;
    if (!this.key) this.logger.warn('CLIENT_SECRET_ENCRYPTION_KEY is unset: client site credentials cannot be stored.');
  }

  get configured(): boolean {
    return this.key !== null;
  }

  private requireKey(): Buffer {
    if (!this.key) throw new MissingEncryptionKeyError();
    return this.key;
  }

  encrypt(plaintext: string, aad: string): string {
    const key = this.requireKey();
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return [VERSION, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
  }

  decrypt(payload: string, aad: string): string {
    const key = this.requireKey();
    const [version, iv, tag, ciphertext] = payload.split('.');
    if (version !== VERSION || !iv || !tag || !ciphertext) {
      throw new InternalServerErrorException({ code: 'SECRET_UNREADABLE', message: 'The stored credential could not be read. Ask ASVA to set it again.' });
    }
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), { authTagLength: 16 });
      decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8');
    } catch (error) {
      // Wrong key, wrong row, or tampering. Never echo the ciphertext.
      this.logger.error({ err: error, aad }, 'Failed to decrypt a stored client credential');
      throw new InternalServerErrorException({
        code: 'SECRET_UNREADABLE',
        message: 'The stored credential could not be decrypted. It may have been saved with a different encryption key.',
      });
    }
  }
}

/** Field label for the AAD, e.g. `site:<id>:panelPassword`. */
export function secretAad(siteId: string, field: 'panelPassword' | 'whmApiToken'): string {
  return `site:${siteId}:${field}`;
}

/**
 * Accepts a base64, base64url or hex key, or any passphrase of at least 32 characters, and
 * always folds it to exactly 32 bytes. Raw 32-byte keys are used as-is; anything else is hashed,
 * so a short or low-entropy value cannot silently become a weak AES key.
 */
function deriveKey(value: string): Buffer {
  for (const encoding of ['base64url', 'base64', 'hex'] as const) {
    try {
      const decoded = Buffer.from(value, encoding);
      if (decoded.length === 32 && decoded.toString(encoding).replace(/=+$/, '') === value.replace(/=+$/, '')) return decoded;
    } catch {
      // try the next encoding
    }
  }
  return createHash('sha256').update(`asva-client-secret:${value}`).digest();
}

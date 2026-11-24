import { z } from 'zod';

const bool = (fallback: boolean) =>
  z
    .enum(['true', 'false', '1', '0', ''])
    .optional()
    .transform((v) => (v === undefined || v === '' ? fallback : v === 'true' || v === '1'));

const optional = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : undefined));

const isProd = process.env.NODE_ENV === 'production';

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().default(4000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    TRUST_PROXY: z.coerce.number().int().min(0).default(1),

    FRONTEND_URL: z.url().default('http://localhost:3000'),
    API_PUBLIC_URL: z.url().default('http://localhost:4000'),
    CORS_ORIGINS: z.string().default(''),

    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

    JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(14),
    TOKEN_HASH_SECRET: z.string().min(32, 'TOKEN_HASH_SECRET must be at least 32 characters'),
    COOKIE_SECURE: bool(isProd),
    COOKIE_DOMAIN: optional,

    /**
     * Client portal. When disabled every `/client/*` route answers 404, so the feature can be
     * shipped dark. The portal has its own cookies, sessions and JWT audience; its signing key
     * is derived from JWT_ACCESS_SECRET so no extra secret is needed for sessions.
     */
    CLIENT_PORTAL_ENABLED: bool(true),
    /**
     * AES-256-GCM key for the hosting panel credentials stored against a client site
     * (`openssl rand -base64 32`). Without it the portal still works, but no panel credential
     * can be saved or read. Keep it out of the database backups' blast radius.
     */
    CLIENT_SECRET_ENCRYPTION_KEY: optional,
    /** How long a portal-issued cPanel/WHM single-sign-on URL stays valid, in seconds. */
    PANEL_SESSION_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),

    /**
     * Resend API key (`re_…`). When set, mail is delivered through the Resend HTTP API and the
     * SMTP_* settings are ignored. Server-side only — it is never sent to the browser.
     */
    RESEND_API_KEY: optional,
    /**
     * Sender address, e.g. `noreply@asva.com.np`. Preferred over the older EMAIL_FROM, which is
     * still honoured so existing deployments keep working.
     */
    MAIL_FROM: optional,

    SMTP_HOST: optional,
    SMTP_PORT: z.coerce.number().int().default(587),
    SMTP_SECURE: bool(false),
    SMTP_USER: optional,
    SMTP_PASSWORD: optional,
    EMAIL_FROM: optional,
    /** Display name for the sender, e.g. `ASVA Innovation Lab <noreply@asva.com.np>`. */
    EMAIL_FROM_NAME: optional,
    EMAIL_REPLY_TO: optional,

    STORAGE_PROVIDER: z.enum(['local', 's3']).default('local'),
    STORAGE_LOCAL_DIR: z.string().default('storage'),
    STORAGE_BUCKET: optional,
    STORAGE_REGION: z.string().default('auto'),
    STORAGE_ENDPOINT: optional,
    STORAGE_ACCESS_KEY: optional,
    STORAGE_SECRET_KEY: optional,
    STORAGE_FORCE_PATH_STYLE: bool(false),
    STORAGE_PUBLIC_URL: optional,

    MEDIA_MAX_IMAGE_MB: z.coerce.number().min(1).max(50).default(10),
    MEDIA_MAX_DOCUMENT_MB: z.coerce.number().min(1).max(50).default(10),
    RESUME_MAX_MB: z.coerce.number().min(1).max(20).default(5),

    WEB_REVALIDATE_URL: optional,
    REVALIDATE_SECRET: optional,

    TURNSTILE_SECRET_KEY: optional,
    SWAGGER_ENABLED: bool(!isProd),
    SCHEDULER_ENABLED: bool(true),
    FORM_MIN_FILL_SECONDS: z.coerce.number().min(0).max(60).default(3),

    RETENTION_CONTACT_DAYS: z.coerce.number().int().min(30).default(730),
    RETENTION_INQUIRY_DAYS: z.coerce.number().int().min(30).default(1095),
    RETENTION_APPLICATION_DAYS: z.coerce.number().int().min(30).default(365),
    RETENTION_AUDIT_DAYS: z.coerce.number().int().min(90).default(730),
    RETENTION_EMAIL_DAYS: z.coerce.number().int().min(7).default(90),
  })
  .superRefine((env, ctx) => {
    if (env.STORAGE_PROVIDER === 's3') {
      for (const key of ['STORAGE_BUCKET', 'STORAGE_ACCESS_KEY', 'STORAGE_SECRET_KEY'] as const) {
        if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required when STORAGE_PROVIDER=s3` });
      }
    }
    if (env.RESEND_API_KEY && !/^re_[A-Za-z0-9_-]{8,}$/.test(env.RESEND_API_KEY)) {
      ctx.addIssue({ code: 'custom', path: ['RESEND_API_KEY'], message: 'A Resend API key looks like `re_…`. Check the value was copied in full.' });
    }
    if (env.RESEND_API_KEY && !(env.MAIL_FROM ?? env.EMAIL_FROM)) {
      ctx.addIssue({ code: 'custom', path: ['MAIL_FROM'], message: 'MAIL_FROM is required when RESEND_API_KEY is set (e.g. noreply@asva.com.np, on a domain verified in Resend).' });
    }
    if (env.CLIENT_SECRET_ENCRYPTION_KEY && env.CLIENT_SECRET_ENCRYPTION_KEY.length < 32) {
      ctx.addIssue({
        code: 'custom',
        path: ['CLIENT_SECRET_ENCRYPTION_KEY'],
        message: 'Use at least 32 characters; generate one with `openssl rand -base64 32`',
      });
    }
    if (env.NODE_ENV === 'production') {
      if (env.CLIENT_PORTAL_ENABLED && !env.CLIENT_SECRET_ENCRYPTION_KEY) {
        ctx.addIssue({
          code: 'custom',
          path: ['CLIENT_SECRET_ENCRYPTION_KEY'],
          message: 'Required when CLIENT_PORTAL_ENABLED is true: panel credentials must not be stored unencrypted',
        });
      }
      if (env.CLIENT_SECRET_ENCRYPTION_KEY && (env.CLIENT_SECRET_ENCRYPTION_KEY === env.JWT_ACCESS_SECRET || env.CLIENT_SECRET_ENCRYPTION_KEY === env.TOKEN_HASH_SECRET)) {
        ctx.addIssue({ code: 'custom', path: ['CLIENT_SECRET_ENCRYPTION_KEY'], message: 'Use a dedicated key, not one of the token secrets' });
      }
      if (!env.COOKIE_SECURE) ctx.addIssue({ code: 'custom', path: ['COOKIE_SECURE'], message: 'COOKIE_SECURE must be true in production' });
      if (env.JWT_ACCESS_SECRET === env.TOKEN_HASH_SECRET) {
        ctx.addIssue({ code: 'custom', path: ['TOKEN_HASH_SECRET'], message: 'Use different secrets for JWT_ACCESS_SECRET and TOKEN_HASH_SECRET' });
      }
      if (/change-me|example|placeholder/i.test(env.JWT_ACCESS_SECRET + env.TOKEN_HASH_SECRET)) {
        ctx.addIssue({ code: 'custom', path: ['JWT_ACCESS_SECRET'], message: 'Replace placeholder secrets before running in production' });
      }
    }
  });

export type Env = z.output<typeof envSchema>;

export const ENV = Symbol('ENV');

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join('.') || 'env'}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${lines}\nSee .env.example for documentation.`);
  }
  return result.data;
}

/** Which transport delivers mail. `none` means nothing is sent and messages are SKIPPED. */
export type EmailProvider = 'resend' | 'smtp' | 'none';

/** The bare sender address. MAIL_FROM is preferred; EMAIL_FROM is the legacy name for it. */
export function senderAddress(env: Env): string | undefined {
  return env.MAIL_FROM?.trim() || env.EMAIL_FROM?.trim() || undefined;
}

/**
 * Resend wins when its key is present, because it needs no SMTP credentials and reports
 * per-message failures precisely. SMTP remains available for local Mailpit and for deployments
 * that prefer their own relay. Either way a sender address is mandatory.
 */
export function emailProvider(env: Env): EmailProvider {
  if (!senderAddress(env)) return 'none';
  if (env.RESEND_API_KEY) return 'resend';
  if (env.SMTP_HOST) return 'smtp';
  return 'none';
}

export function isEmailConfigured(env: Env): boolean {
  return emailProvider(env) !== 'none';
}

/**
 * The From header. The sender may already carry a display name (`Name <addr>`); when it is a
 * bare address and EMAIL_FROM_NAME is set, the two are combined. Quotes and CRLF in the name
 * are stripped so it can never break out of the header.
 */
export function emailFrom(env: Env): string | undefined {
  const address = senderAddress(env);
  if (!address) return undefined;
  const name = env.EMAIL_FROM_NAME?.replace(/["\r\n<>]/g, '').trim();
  if (!name || address.includes('<')) return address;
  return `"${name}" <${address}>`;
}

export function allowedOrigins(env: Env): string[] {
  return [env.FRONTEND_URL, ...env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)].map((o) => new URL(o).origin);
}

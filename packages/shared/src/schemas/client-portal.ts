import { z } from 'zod';
import {
  CLIENT_ACCOUNT_STATUSES,
  CLIENT_SITE_ENVIRONMENTS,
  CLIENT_SITE_STATUSES,
  CONTROL_PANEL_PROVIDERS,
} from '../enums.js';
import { ALL_CLIENT_CAPABILITIES, CLIENT_USER_ROLES } from '../client-portal.js';
import { passwordSchema } from './auth.js';
import { emailSchema, idSchema, listQuerySchema, optionalPhone, optionalText, requiredText, slugSchema } from './common.js';

export const optionalIdSchema = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v ? v : null))
  .refine((v) => v === null || idSchema.safeParse(v).success, 'Invalid identifier');

/*
 * Two types per schema, following the convention elsewhere in this package:
 *   `Ã¢â‚¬Â¦Input`  Ã¢â‚¬â€ what a form holds before validation (`z.input`), used by react-hook-form.
 *   `Ã¢â‚¬Â¦Values` Ã¢â‚¬â€ what the API receives after validation, with defaults applied (`z.output`).
 * Services take `Ã¢â‚¬Â¦Values`, so a defaulted field is never typed as possibly undefined there.
 */

/* ------------------------------------------------------------------ client-facing */

export const clientLoginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required').max(128),
});
export type ClientLoginInput = z.input<typeof clientLoginSchema>;
export type ClientLoginValues = z.output<typeof clientLoginSchema>;

/**
 * Reason for opening the panel. Recorded on the access log so ASVA can answer "who changed
 * this and why" without having to read the hosting provider's own logs.
 */
export const panelSessionSchema = z.object({
  reason: optionalText(200).optional(),
});
export type PanelSessionInput = z.input<typeof panelSessionSchema>;
export type PanelSessionValues = z.output<typeof panelSessionSchema>;

/** Revealing stored credentials is re-authenticated with the client's own password. */
export const revealCredentialsSchema = z.object({
  password: z.string().min(1, 'Confirm your password to continue').max(128),
  reason: optionalText(200).optional(),
});
export type RevealCredentialsInput = z.input<typeof revealCredentialsSchema>;
export type RevealCredentialsValues = z.output<typeof revealCredentialsSchema>;

export const clientSupportRequestSchema = z.object({
  siteId: idSchema.nullish().transform((v) => v ?? null),
  subject: requiredText(150, 'Subject'),
  message: z.string().trim().min(10, 'Please describe what you need in at least 10 characters').max(5000),
});
export type ClientSupportRequestInput = z.input<typeof clientSupportRequestSchema>;
export type ClientSupportRequestValues = z.output<typeof clientSupportRequestSchema>;

/* ------------------------------------------------------------------ admin-facing */

export const clientAccountSchema = z.object({
  name: requiredText(150, 'Client name'),
  slug: slugSchema,
  contactEmail: emailSchema.nullish().transform((v) => v ?? null),
  contactPhone: optionalPhone,
  status: z.enum(CLIENT_ACCOUNT_STATUSES).default('ACTIVE'),
  notes: optionalText(2000),
  assignedManagerId: optionalIdSchema,
});
export type ClientAccountInput = z.input<typeof clientAccountSchema>;
export type ClientAccountValues = z.output<typeof clientAccountSchema>;

export const clientAccountQuerySchema = listQuerySchema.extend({
  status: z.enum(CLIENT_ACCOUNT_STATUSES).optional(),
  assignedManagerId: z.union([idSchema, z.literal('unassigned')]).optional(),
});
export type ClientAccountQuery = z.output<typeof clientAccountQuerySchema>;

/** Fields a Client Manager may update on their own assigned client accounts. */
export const clientManagerAccountUpdateSchema = z.object({
  name: requiredText(150, 'Client name').optional(),
  contactEmail: z
    .string()
    .trim()
    .nullable()
    .transform((v) => (v ? v.toLowerCase() : null))
    .refine((v) => v === null || emailSchema.safeParse(v).success, 'Enter a valid email address')
    .optional(),
  contactPhone: z
    .string()
    .trim()
    .max(32)
    .nullable()
    .transform((v) => (v ? v : null))
    .refine((v) => v === null || (/^\+?[0-9\s\-()]{7,24}$/.test(v) && v.replace(/\D/g, '').length >= 7), 'Enter a valid phone number including country code')
    .optional(),
  status: z.enum(CLIENT_ACCOUNT_STATUSES).optional(),
  notes: z
    .string()
    .trim()
    .max(2000, 'Must be at most 2000 characters')
    .nullable()
    .transform((v) => (v ? v : null))
    .optional(),
});
export type ClientManagerAccountUpdateInput = z.input<typeof clientManagerAccountUpdateSchema>;
export type ClientManagerAccountUpdateValues = z.output<typeof clientManagerAccountUpdateSchema>;

export const clientManagerNoteSchema = z.object({
  note: requiredText(2000, 'Note'),
});
export type ClientManagerNoteInput = z.input<typeof clientManagerNoteSchema>;
export type ClientManagerNoteValues = z.output<typeof clientManagerNoteSchema>;

export const clientManagerActivityQuerySchema = listQuerySchema.extend({
  clientId: idSchema.optional(),
  type: z.enum(['all', 'audit', 'panel']).default('all'),
  from: z.string().optional(),
  to: z.string().optional(),
});
export type ClientManagerActivityQuery = z.output<typeof clientManagerActivityQuerySchema>;

export const clientUserInviteSchema = z.object({
  email: emailSchema,
  name: requiredText(100, 'Name'),
  role: z.enum(CLIENT_USER_ROLES).default('MANAGER'),
});
export type ClientUserInviteInput = z.input<typeof clientUserInviteSchema>;
export type ClientUserInviteValues = z.output<typeof clientUserInviteSchema>;

export const clientUserUpdateSchema = z.object({
  name: requiredText(100, 'Name').optional(),
  role: z.enum(CLIENT_USER_ROLES).optional(),
  isActive: z.boolean().optional(),
});
export type ClientUserUpdateInput = z.input<typeof clientUserUpdateSchema>;
export type ClientUserUpdateValues = z.output<typeof clientUserUpdateSchema>;

/**
 * A hostname, with no scheme or path. Kept strict so it can be rendered as a link and compared
 * against the panel URL without further parsing.
 */
export const domainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(253)
  .refine(
    (v) => /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/.test(v),
    'Enter a domain name such as example.com (no https:// and no trailing path)',
  );

export const clientSiteSchema = z.object({
  name: requiredText(150, 'Site name'),
  primaryDomain: domainSchema,
  environment: z.enum(CLIENT_SITE_ENVIRONMENTS).default('PRODUCTION'),
  status: z.enum(CLIENT_SITE_STATUSES).default('LIVE'),
  panelProvider: z.enum(CONTROL_PANEL_PROVIDERS).default('CPANEL'),
  /** Where the client is sent when no single-sign-on session can be created. */
  panelUrl: z
    .string()
    .trim()
    .max(500)
    .nullish()
    .transform((v) => (v ? v : null))
    .refine((v) => v === null || /^https:\/\/[^\s]+$/.test(v), 'The panel URL must start with https://'),
  panelUsername: optionalText(150),
  notes: optionalText(2000),
});
export type ClientSiteInput = z.input<typeof clientSiteSchema>;
export type ClientSiteValues = z.output<typeof clientSiteSchema>;

/**
 * Secrets are written through their own endpoint and permission, never returned by any read
 * endpoint, and an empty string clears the stored value.
 */
export const clientSiteSecretsSchema = z
  .object({
    /** Panel password, used for the credential-reveal flow and as the SSO fallback. */
    panelPassword: z.string().max(300).optional(),
    /**
     * WHM/cPanel API token (`whmUser:token`) used to mint one-time panel sessions so the
     * password never has to leave the server.
     */
    whmHost: z
      .string()
      .trim()
      .max(253)
      .optional()
      .transform((v) => (v ? v : undefined)),
    whmUsername: z.string().trim().max(150).optional(),
    whmApiToken: z.string().max(300).optional(),
    /** `true` wipes every stored secret for the site. */
    clear: z.boolean().optional(),
  })
  .refine(
    (v) => v.clear || v.panelPassword !== undefined || v.whmApiToken !== undefined,
    'Provide a panel password or a WHM API token, or set clear to remove the stored secrets',
  );
export type ClientSiteSecretsInput = z.input<typeof clientSiteSecretsSchema>;
export type ClientSiteSecretsValues = z.output<typeof clientSiteSecretsSchema>;

export const clientSiteAccessSchema = z.object({
  siteId: idSchema,
  /** Empty array means "everything the role allows"; otherwise the role is narrowed to these. */
  capabilities: z.array(z.enum(ALL_CLIENT_CAPABILITIES as [string, ...string[]])).max(20).default([]),
});
export type ClientSiteAccessInput = z.input<typeof clientSiteAccessSchema>;
export type ClientSiteAccessValues = z.output<typeof clientSiteAccessSchema>;

/**
 * Turning a won project inquiry into a live portal client, in one step: the organisation, its
 * first website, and the owner who will be invited to sign in.
 *
 * The admin UI prefills every field from the inquiry, but each one stays editable â€” the domain in
 * particular is rarely known at enquiry time, and the company name on a lead is often informal.
 */
export const inquiryConversionSchema = z.object({
  /** The organisation. */
  accountName: requiredText(150, 'Client name'),
  slug: slugSchema,
  /** The website ASVA built. `BUILDING` lets the client in before launch. */
  siteName: requiredText(150, 'Site name'),
  primaryDomain: domainSchema,
  environment: z.enum(CLIENT_SITE_ENVIRONMENTS).default('PRODUCTION'),
  siteStatus: z.enum(CLIENT_SITE_STATUSES).default('BUILDING'),
  /** The first portal login. Always an OWNER: someone has to be able to invite their colleagues. */
  ownerEmail: emailSchema,
  ownerName: requiredText(100, 'Owner name'),
  /** Skip the invitation email, e.g. when ASVA will hand the link over in person. */
  skipInvitation: z.boolean().default(false),
  /** Optional Client Manager assigned at conversion time. */
  assignedManagerId: optionalIdSchema,
});
export type InquiryConversionInput = z.input<typeof inquiryConversionSchema>;
export type InquiryConversionValues = z.output<typeof inquiryConversionSchema>;

/* ------------------------------------------------------------------ read models */

export interface ClientSiteSummary {
  id: string;
  name: string;
  primaryDomain: string;
  environment: string;
  status: string;
  panelProvider: string;
  /** Whether a portal-issued panel session is possible for this site. */
  panelSsoAvailable: boolean;
  panelUrlAvailable: boolean;
  hasStoredCredentials: boolean;
  capabilities: string[];
  lastAccessedAt: string | null;
  updatedAt: string;
}

export interface PanelSession {
  /** Absolute URL to open. One-time when it came from the provider's SSO API. */
  url: string;
  /** `sso` means a one-time provider session; `redirect` means the plain panel URL. */
  kind: 'sso' | 'redirect';
  expiresAt: string | null;
}

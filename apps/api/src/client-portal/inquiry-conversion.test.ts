import { describe, expect, it, vi } from 'vitest';
import { inquiryConversionSchema } from '@asva/shared';
import { ClientAdminService } from './client-admin.service.js';

/**
 * The sales-to-portal handoff. These tests pin the rules that protect the funnel — a lead is
 * converted only when won, only once, and never into a half-provisioned client.
 */

const WON_INQUIRY = {
  id: '11111111-1111-1111-1111-111111111111',
  status: 'WON',
  fullName: 'Asha Rai',
  email: 'asha@acme.com',
  phone: '+9779800000000',
  companyName: 'Acme Ltd',
  clientAccount: null,
};

const VALID = {
  accountName: 'Acme Ltd',
  slug: 'acme-ltd',
  siteName: 'Acme website',
  primaryDomain: 'acme.com',
  environment: 'PRODUCTION',
  siteStatus: 'BUILDING',
  ownerEmail: 'asha@acme.com',
  ownerName: 'Asha Rai',
  skipInvitation: false,
} as const;

const ACTOR = { id: 'actor-1', name: 'Staff Member', email: 's@asva.com', sessionId: 's', roles: [], permissions: [] };
const META = { ip: null, userAgent: null } as never;

/** A Prisma stand-in that records what the service tried to write. */
function harness(overrides: { inquiry?: unknown; slugTaken?: boolean; emailTaken?: boolean } = {}) {
  const created: Record<string, unknown[]> = { clientAccount: [], clientSite: [], clientUser: [], inquiryActivity: [] };
  const tx = {
    clientAccount: { create: vi.fn(({ data }) => { created.clientAccount.push(data); return Promise.resolve({ id: 'acc-1', ...data }); }) },
    clientSite: { create: vi.fn(({ data }) => { created.clientSite.push(data); return Promise.resolve({ id: 'site-1', ...data, panelProvider: 'CPANEL', whmHost: null, whmUsername: null, panelUsername: null, panelPasswordEncrypted: null, whmApiTokenEncrypted: null }); }) },
    clientUser: { create: vi.fn(({ data }) => { created.clientUser.push(data); return Promise.resolve({ id: 'user-1', ...data, passwordHash: null }); }) },
    inquiryActivity: { create: vi.fn(({ data }) => { created.inquiryActivity.push(data); return Promise.resolve(data); }) },
  };
  const prisma = {
    projectInquiry: { findUnique: vi.fn().mockResolvedValue('inquiry' in overrides ? overrides.inquiry : WON_INQUIRY) },
    clientAccount: { findUnique: vi.fn().mockResolvedValue(overrides.slugTaken ? { id: 'other' } : null) },
    clientUser: { findUnique: vi.fn().mockResolvedValue(overrides.emailTaken ? { id: 'other' } : null) },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const audit = { log: vi.fn().mockResolvedValue(undefined) };
  const clientAuth = { createInvitationLink: vi.fn().mockResolvedValue('https://asva.test/client/accept-invite?token=abc') };
  const notifications = { clientInvitation: vi.fn().mockResolvedValue(undefined) };
  const email = { configured: true };
  const secrets = { configured: false };

  const service = new ClientAdminService(
    prisma as never,
    audit as never,
    clientAuth as never,
    notifications as never,
    email as never,
    secrets as never,
  );
  return { service, prisma, audit, clientAuth, notifications, created, tx };
}

describe('inquiryConversionSchema', () => {
  it('defaults a new site to in-development so a client can be let in before launch', () => {
    const parsed = inquiryConversionSchema.parse({ ...VALID, environment: undefined, siteStatus: undefined });
    expect(parsed.siteStatus).toBe('BUILDING');
    expect(parsed.environment).toBe('PRODUCTION');
  });

  it('rejects a domain that carries a scheme or a path', () => {
    expect(inquiryConversionSchema.safeParse({ ...VALID, primaryDomain: 'https://acme.com' }).success).toBe(false);
    expect(inquiryConversionSchema.safeParse({ ...VALID, primaryDomain: 'acme.com/pricing' }).success).toBe(false);
    expect(inquiryConversionSchema.safeParse({ ...VALID, primaryDomain: 'acme.com' }).success).toBe(true);
  });

  it('rejects a slug that is not url-safe', () => {
    expect(inquiryConversionSchema.safeParse({ ...VALID, slug: 'Acme Ltd' }).success).toBe(false);
  });
});

describe('ClientAdminService.convertInquiry', () => {
  it('creates the account, website, owner and activity in one transaction', async () => {
    const h = harness();
    const result = await h.service.convertInquiry(WON_INQUIRY.id, VALID as never, ACTOR as never, META);

    expect(h.prisma.$transaction).toHaveBeenCalledOnce();
    expect(h.created.clientAccount).toHaveLength(1);
    expect(h.created.clientSite).toHaveLength(1);
    expect(h.created.clientUser).toHaveLength(1);
    expect(h.created.inquiryActivity).toHaveLength(1);

    // The link back to the lead is what makes the funnel traceable.
    expect(h.created.clientAccount[0]).toMatchObject({ inquiryId: WON_INQUIRY.id, slug: 'acme-ltd' });
    // Contact details come from the lead, not the form, so they cannot drift.
    expect(h.created.clientAccount[0]).toMatchObject({ contactEmail: WON_INQUIRY.email, contactPhone: WON_INQUIRY.phone });
    // The first login must be able to invite colleagues.
    expect(h.created.clientUser[0]).toMatchObject({ role: 'OWNER', email: VALID.ownerEmail });
    expect(h.created.inquiryActivity[0]).toMatchObject({ type: 'CONVERTED' });

    expect(h.notifications.clientInvitation).toHaveBeenCalledOnce();
    expect(h.audit.log).toHaveBeenCalledOnce();
    // Email is configured here, so the raw link is not echoed back to the admin.
    expect(result.invitationLink).toBeUndefined();
    expect(result.site).not.toHaveProperty('panelPasswordEncrypted');
  });

  it('refuses a lead that is not won, and writes nothing', async () => {
    const h = harness({ inquiry: { ...WON_INQUIRY, status: 'QUALIFIED' } });
    await expect(h.service.convertInquiry(WON_INQUIRY.id, VALID as never, ACTOR as never, META)).rejects.toThrow(/mark the inquiry as won/i);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses to convert the same lead twice', async () => {
    const h = harness({ inquiry: { ...WON_INQUIRY, clientAccount: { id: 'acc-0', name: 'Acme Ltd' } } });
    await expect(h.service.convertInquiry(WON_INQUIRY.id, VALID as never, ACTOR as never, META)).rejects.toThrow(/already been converted/i);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a duplicate slug or a portal email already in use before writing anything', async () => {
    const slug = harness({ slugTaken: true });
    await expect(slug.service.convertInquiry(WON_INQUIRY.id, VALID as never, ACTOR as never, META)).rejects.toThrow(/slug/i);
    expect(slug.prisma.$transaction).not.toHaveBeenCalled();

    const mail = harness({ emailTaken: true });
    await expect(mail.service.convertInquiry(WON_INQUIRY.id, VALID as never, ACTOR as never, META)).rejects.toThrow(/already exists/i);
    expect(mail.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('reports a missing inquiry rather than creating an orphan client', async () => {
    const h = harness({ inquiry: null });
    await expect(h.service.convertInquiry(WON_INQUIRY.id, VALID as never, ACTOR as never, META)).rejects.toThrow(/not found/i);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('hands back the invitation link when the email is deliberately skipped', async () => {
    const h = harness();
    const result = await h.service.convertInquiry(WON_INQUIRY.id, { ...VALID, skipInvitation: true } as never, ACTOR as never, META);
    expect(h.notifications.clientInvitation).not.toHaveBeenCalled();
    expect(result.invitationLink).toContain('accept-invite');
  });
});

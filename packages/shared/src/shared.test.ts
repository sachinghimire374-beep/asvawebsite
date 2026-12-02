import { describe, expect, it } from 'vitest';
import {
  ADMIN_PORTAL_PERMISSIONS,
  canTransitionApplication,
  canTransitionLead,
  canUsePortal,
  checkPasswordStrength,
  clientAccountSchema,
  clientManagerAccountUpdateSchema,
  contactSubmissionSchema,
  createUserSchema,
  csvCell,
  DEFAULT_INTERVIEW_TIMEZONE,
  DEFAULT_ROLES,
  DEFAULT_SETTINGS,
  hasPermission,
  interviewScheduleSchema,
  isPubliclyVisible,
  isAdminPortalAccount,
  isClientManagerAccount,
  isValidTimeZone,
  isReservedSlug,
  isSafeHref,
  portalFor,
  projectInquirySchema,
  resolvePublication,
  SETTINGS_SCHEMAS,
  slugify,
  SETTINGS_GROUPS,
  utcToZonedParts,
  zonedTimeToUtc,
} from './index.js';

describe('slugify', () => {
  it('normalises titles to URL-safe slugs', () => {
    expect(slugify('Custom Software Development')).toBe('custom-software-development');
    expect(slugify('  UI/UX  Design & Research ')).toBe('ui-ux-design-and-research');
    expect(slugify('Café — Ñandú!')).toBe('cafe-nandu');
  });
  it('flags reserved slugs', () => {
    expect(isReservedSlug('admin')).toBe(true);
    expect(isReservedSlug('Services')).toBe(true);
    expect(isReservedSlug('privacy-policy')).toBe(false);
  });
});

describe('isSafeHref', () => {
  it.each(['/about', '#contact', 'https://example.com', 'mailto:a@b.co', 'tel:+9779800000000'])('accepts %s', (href) => {
    expect(isSafeHref(href)).toBe(true);
  });
  it.each(['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', '//evil.com', '/\\evil.com', 'ftp://x', 'java\nscript:x'])(
    'rejects %s',
    (href) => {
      expect(isSafeHref(href)).toBe(false);
    },
  );
});

describe('permissions', () => {
  it('gives administrators every permission and restricts other roles', () => {
    expect(hasPermission(DEFAULT_ROLES.ADMINISTRATOR.permissions, ['settings.manage', 'users.manage'])).toBe(true);
    expect(hasPermission(DEFAULT_ROLES.EDITOR.permissions, 'pages.manage')).toBe(true);
    expect(hasPermission(DEFAULT_ROLES.EDITOR.permissions, 'inquiries.read')).toBe(false);
    expect(hasPermission(DEFAULT_ROLES.SALES_MANAGER.permissions, 'inquiries.export')).toBe(true);
    expect(hasPermission(DEFAULT_ROLES.SALES_MANAGER.permissions, 'applications.read')).toBe(false);
    expect(hasPermission(DEFAULT_ROLES.HR_MANAGER.permissions, 'applications.resume')).toBe(true);
    expect(hasPermission(DEFAULT_ROLES.HR_MANAGER.permissions, 'settings.manage')).toBe(false);
    expect(hasPermission(DEFAULT_ROLES.CLIENT_MANAGER.permissions, 'assigned-clients.manage')).toBe(true);
    expect(hasPermission(DEFAULT_ROLES.CLIENT_MANAGER.permissions, 'clients.manage')).toBe(false);
    expect(hasPermission(DEFAULT_ROLES.CLIENT_MANAGER.permissions, 'dashboard.view')).toBe(false);
  });
  it('keeps the Admin CMS and the Client Manager portal mutually exclusive', () => {
    // Administrators run the Asva website; the Client Manager portal is a separate account so that
    // a client's own website is managed only by the manager assigned to it.
    expect(hasPermission(DEFAULT_ROLES.ADMINISTRATOR.permissions, 'assigned-clients.manage')).toBe(false);
    expect(ADMIN_PORTAL_PERMISSIONS).not.toContain('assigned-clients.manage');

    expect(portalFor(DEFAULT_ROLES.ADMINISTRATOR.permissions)).toBe('admin');
    expect(portalFor(DEFAULT_ROLES.CLIENT_MANAGER.permissions)).toBe('client-manager');
    expect(portalFor([])).toBeNull();

    expect(canUsePortal(DEFAULT_ROLES.ADMINISTRATOR.permissions, 'client-manager')).toBe(false);
    expect(canUsePortal(DEFAULT_ROLES.CLIENT_MANAGER.permissions, 'admin')).toBe(false);
    for (const role of ['EDITOR', 'SALES_MANAGER', 'HR_MANAGER', 'CLIENT_SUCCESS'] as const) {
      expect(canUsePortal(DEFAULT_ROLES[role].permissions, 'client-manager')).toBe(false);
    }

    // A client manager who is also handed an admin permission would belong to both portals: the
    // API refuses that combination when roles or users are edited.
    expect(isAdminPortalAccount(['assigned-clients.manage', 'dashboard.view'])).toBe(true);
    expect(isClientManagerAccount(['assigned-clients.manage', 'dashboard.view'])).toBe(true);
  });
  it('normalises role keys (e.g. client_manager -> CLIENT_MANAGER) and validates manager schemas', () => {
    const parsed = createUserSchema.safeParse({
      email: 'manager@asva.com',
      name: 'Client Manager',
      roles: ['client_manager' as never],
    });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.roles).toEqual(['CLIENT_MANAGER']);

    const account = clientAccountSchema.safeParse({
      name: 'Acme Corp',
      slug: 'acme-corp',
      assignedManagerId: '',
    });
    expect(account.success).toBe(true);
    expect(account.success && account.data.assignedManagerId).toBeNull();

    const managerUpdate = clientManagerAccountUpdateSchema.safeParse({
      name: 'Acme Corp Updated',
      status: 'ACTIVE',
      notes: 'Monthly review completed',
    });
    expect(managerUpdate.success).toBe(true);
  });
});

describe('workflow transitions', () => {
  it('enforces the lead pipeline', () => {
    expect(canTransitionLead('NEW', 'CONTACTED')).toBe(true);
    expect(canTransitionLead('PROPOSAL_SENT', 'WON')).toBe(true);
    expect(canTransitionLead('NEW', 'WON')).toBe(false);
    expect(canTransitionLead('WON', 'NEW')).toBe(false);
    expect(canTransitionLead('ARCHIVED', 'NEW')).toBe(true);
  });
  it('enforces application statuses', () => {
    expect(canTransitionApplication('RECEIVED', 'UNDER_REVIEW')).toBe(true);
    expect(canTransitionApplication('RECEIVED', 'SELECTED')).toBe(false);
    expect(canTransitionApplication('WITHDRAWN', 'UNDER_REVIEW')).toBe(false);
  });
});

describe('publication', () => {
  const now = new Date('2026-01-01T00:00:00Z');
  it('publishes immediately without a date', () => {
    expect(resolvePublication({ status: 'PUBLISHED' }, null, now)).toEqual({ status: 'PUBLISHED', publishedAt: now });
  });
  it('turns a future publish date into a schedule', () => {
    const later = '2026-02-01T00:00:00.000Z';
    expect(resolvePublication({ status: 'PUBLISHED', publishedAt: later }, null, now).status).toBe('SCHEDULED');
  });
  it('rejects scheduling in the past', () => {
    expect(() => resolvePublication({ status: 'SCHEDULED', publishedAt: '2025-01-01' }, null, now)).toThrow();
  });
  it('only shows published items whose date has passed', () => {
    expect(isPubliclyVisible({ status: 'PUBLISHED', publishedAt: '2025-12-31T00:00:00Z' }, now)).toBe(true);
    expect(isPubliclyVisible({ status: 'PUBLISHED', publishedAt: '2026-06-01T00:00:00Z' }, now)).toBe(false);
    expect(isPubliclyVisible({ status: 'DRAFT', publishedAt: '2025-01-01T00:00:00Z' }, now)).toBe(false);
  });
});

describe('validation', () => {
  it('requires consent and a real message on contact submissions', () => {
    const result = contactSubmissionSchema.safeParse({ name: 'A', email: 'bad', message: 'hi' });
    expect(result.success).toBe(false);
    const ok = contactSubmissionSchema.safeParse({
      name: 'Test Visitor',
      email: 'VISITOR@Example.com ',
      message: 'I would like to discuss a project.',
      consent: true,
    });
    expect(ok.success).toBe(true);
    expect(ok.success && ok.data.email).toBe('visitor@example.com');
    expect(ok.success && ok.data.phone).toBeNull();
  });
  it('validates project inquiries end to end', () => {
    const base = {
      fullName: 'Test Visitor',
      email: 'visitor@example.com',
      phone: '+977 9800000000',
      projectType: 'Web application',
      description: 'We need a booking platform for our clinic.',
      budgetRange: 'NPR 5–15 lakh',
      timeline: '1–3 months',
      preferredContact: 'EMAIL',
      consent: true,
    };
    expect(projectInquirySchema.safeParse(base).success).toBe(true);
    expect(projectInquirySchema.safeParse({ ...base, phone: '12' }).success).toBe(false);
    expect(projectInquirySchema.safeParse({ ...base, consent: false }).success).toBe(false);
  });
  it('enforces the password policy', () => {
    expect(checkPasswordStrength('short')).not.toHaveLength(0);
    expect(checkPasswordStrength('alllowercaseletters')).not.toHaveLength(0);
    expect(checkPasswordStrength('Correct-Horse-42-battery')).toHaveLength(0);
    expect(checkPasswordStrength('Ramesh-Secret-2026', 'ramesh@example.com')).not.toHaveLength(0);
  });
  it('ships defaults that satisfy every settings schema', () => {
    for (const group of SETTINGS_GROUPS) {
      const result = SETTINGS_SCHEMAS[group].safeParse(DEFAULT_SETTINGS[group]);
      expect(result.success, `${group}: ${JSON.stringify(!result.success && result.error.issues)}`).toBe(true);
    }
  });
});

describe('interview scheduling', () => {
  it('converts Kathmandu wall-clock time to a UTC instant and back', () => {
    const utc = zonedTimeToUtc('2026-12-05', '14:30', DEFAULT_INTERVIEW_TIMEZONE);
    // Nepal is UTC+05:45 all year, so 14:30 local is 08:45 UTC.
    expect(utc.toISOString()).toBe('2026-12-05T08:45:00.000Z');
    expect(utcToZonedParts(utc, DEFAULT_INTERVIEW_TIMEZONE)).toEqual({ date: '2026-12-05', time: '14:30' });
  });

  it('round-trips midnight and zones that observe daylight saving', () => {
    const midnight = zonedTimeToUtc('2026-12-05', '00:00', DEFAULT_INTERVIEW_TIMEZONE);
    expect(utcToZonedParts(midnight, DEFAULT_INTERVIEW_TIMEZONE)).toEqual({ date: '2026-12-05', time: '00:00' });
    // New York is UTC-4 in July (EDT) and UTC-5 in January (EST).
    expect(zonedTimeToUtc('2026-07-01', '09:00', 'America/New_York').toISOString()).toBe('2026-07-01T13:00:00.000Z');
    expect(zonedTimeToUtc('2026-01-15', '09:00', 'America/New_York').toISOString()).toBe('2026-01-15T14:00:00.000Z');
  });

  it('rejects unknown time zones', () => {
    expect(isValidTimeZone(DEFAULT_INTERVIEW_TIMEZONE)).toBe(true);
    expect(isValidTimeZone('Nowhere/Invented')).toBe(false);
  });

  it('defaults to Asia/Kathmandu and requires a link online, a location on-site', () => {
    const base = { date: '2026-12-05', time: '14:30', instructions: 'Bring a photo ID.' };
    const online = interviewScheduleSchema.safeParse({ ...base, mode: 'ONLINE', meetingLink: 'https://meet.example.com/abc' });
    expect(online.success).toBe(true);
    expect(online.success && online.data.timezone).toBe(DEFAULT_INTERVIEW_TIMEZONE);
    expect(online.success && online.data.notifyApplicant).toBe(true);

    const onlineNoLink = interviewScheduleSchema.safeParse({ ...base, mode: 'ONLINE' });
    expect(onlineNoLink.success).toBe(false);
    expect(onlineNoLink.success === false && onlineNoLink.error.issues[0]?.path).toEqual(['meetingLink']);

    const onsiteNoPlace = interviewScheduleSchema.safeParse({ ...base, mode: 'ONSITE' });
    expect(onsiteNoPlace.success).toBe(false);
    expect(onsiteNoPlace.success === false && onsiteNoPlace.error.issues[0]?.path).toEqual(['location']);

    expect(interviewScheduleSchema.safeParse({ ...base, mode: 'ONSITE', location: 'Kathmandu office' }).success).toBe(true);
  });

  it('rejects malformed times, dates and modes', () => {
    const ok = { date: '2026-12-05', mode: 'ONLINE', meetingLink: 'https://meet.example.com/abc' };
    expect(interviewScheduleSchema.safeParse({ ...ok, time: '2:30 pm' }).success).toBe(false);
    expect(interviewScheduleSchema.safeParse({ ...ok, time: '25:00' }).success).toBe(false);
    expect(interviewScheduleSchema.safeParse({ ...ok, time: '14:30', date: '05/12/2026' }).success).toBe(false);
    expect(interviewScheduleSchema.safeParse({ ...ok, time: '14:30', mode: 'PHONE' }).success).toBe(false);
    expect(interviewScheduleSchema.safeParse({ ...ok, time: '14:30', timezone: 'Nowhere/Invented' }).success).toBe(false);
  });

  it('allows only shortlist-to-interview progress in the workflow', () => {
    expect(canTransitionApplication('SHORTLISTED', 'INTERVIEW')).toBe(true);
    expect(canTransitionApplication('RECEIVED', 'INTERVIEW')).toBe(false);
  });
});

describe('utilities', () => {
  it('neutralises CSV formula injection', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell(null)).toBe('');
  });
});

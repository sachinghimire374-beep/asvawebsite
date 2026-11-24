import { Inject, Injectable, Logger } from '@nestjs/common';
import { formatZonedDateTime, LABELS, type ApplicationStatus, type InterviewMode } from '@asva/shared';
import { ENV, type Env } from '../config/env.js';
import { SettingsService } from '../settings/settings.service.js';
import { EmailService } from './email.service.js';
import { renderEmail } from './templates.js';

/**
 * Composes and enqueues every transactional email. Failures here never fail the originating
 * request — submissions are already persisted — but they are logged.
 */
/**
 * Public brand name used in candidate-facing subject lines. The legal entity name from
 * settings (`general.companyName`) is still used in the body and footer.
 */
const BRAND = 'ASVA Innovation Lab';

export interface InterviewNotification {
  applicationId: string;
  fullName: string;
  email: string;
  jobTitle: string | null;
  scheduledAt: Date;
  timezone: string;
  mode: InterviewMode;
  meetingLink: string | null;
  location: string | null;
  instructions: string | null;
  version: number;
  rescheduleReason: string | null;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly email: EmailService,
    private readonly settings: SettingsService,
  ) {}

  private async context() {
    const [general, notifications] = await Promise.all([this.settings.getGroup('general'), this.settings.getGroup('notifications')]);
    return { company: general.companyName, site: this.env.FRONTEND_URL.replace(/\/$/, ''), notifications };
  }

  private async safely(label: string, fn: () => Promise<void>) {
    try {
      await fn();
    } catch (error) {
      this.logger.error({ err: error, label }, 'Failed to enqueue notification email');
    }
  }

  contactReceived(s: { id: string; name: string; email: string; phone: string | null; company: string | null; subject: string | null; message: string }) {
    return this.safely('contact', async () => {
      const { company, site, notifications } = await this.context();
      await this.email.enqueue(
        notifications.contactRecipients,
        renderEmail(`New contact message from ${s.name}`, {
          companyName: company,
          siteUrl: site,
          preheader: s.subject ?? s.message.slice(0, 80),
          heading: 'New contact form submission',
          paragraphs: ['A visitor sent a message through the website contact form.'],
          rows: [['Name', s.name], ['Email', s.email], ['Phone', s.phone], ['Company', s.company], ['Subject', s.subject], ['Message', s.message]],
          button: { label: 'Open in admin', href: `${site}/admin/contact/${s.id}` },
          footerNote: 'Internal notification. Contains personal data — do not forward outside the team.',
        }),
        'contact.notification',
      );
      if (notifications.sendSubmitterConfirmations) {
        await this.email.enqueue(
          s.email,
          renderEmail(`We received your message — ${company}`, {
            companyName: company,
            siteUrl: site,
            preheader: 'Thanks for getting in touch.',
            heading: `Thank you, ${s.name}`,
            paragraphs: ['We have received your message and a member of our team will reply as soon as possible, usually within two business days.', 'For reference, here is what you sent:'],
            rows: [['Subject', s.subject], ['Message', s.message]],
            footerNote: 'You are receiving this because you submitted the contact form on our website.',
          }),
          'contact.confirmation',
        );
      }
    });
  }

  inquiryReceived(i: { id: string; fullName: string; email: string; phone: string; companyName: string | null; projectType: string; description: string; budgetRange: string; timeline: string; preferredContact: string; hasAttachment: boolean }) {
    return this.safely('inquiry', async () => {
      const { company, site, notifications } = await this.context();
      await this.email.enqueue(
        notifications.leadRecipients,
        renderEmail(`New project inquiry: ${i.projectType} — ${i.fullName}`, {
          companyName: company,
          siteUrl: site,
          preheader: `${i.budgetRange} · ${i.timeline}`,
          heading: 'New project inquiry',
          paragraphs: ['A new lead was submitted through the Start a Project form.'],
          rows: [
            ['Name', i.fullName], ['Email', i.email], ['Phone', i.phone], ['Company', i.companyName], ['Project type', i.projectType],
            ['Budget', i.budgetRange], ['Timeline', i.timeline], ['Preferred contact', LABELS.preferredContact[i.preferredContact as keyof typeof LABELS.preferredContact]],
            ['Attachment', i.hasAttachment ? 'Yes — download from the admin panel' : 'No'], ['Description', i.description],
          ],
          button: { label: 'Open lead', href: `${site}/admin/inquiries/${i.id}` },
          footerNote: 'Internal notification. Contains personal data — do not forward outside the team.',
        }),
        'inquiry.notification',
      );
      if (notifications.sendSubmitterConfirmations) {
        await this.email.enqueue(
          i.email,
          renderEmail(`Your project inquiry — ${company}`, {
            companyName: company,
            siteUrl: site,
            preheader: 'We have received your project details.',
            heading: `Thanks for reaching out, ${i.fullName}`,
            paragraphs: ['We have received your project inquiry. Our team will review the details and contact you using your preferred method, usually within two business days.'],
            rows: [['Project type', i.projectType], ['Budget', i.budgetRange], ['Timeline', i.timeline]],
            footerNote: 'You are receiving this because you submitted a project inquiry on our website.',
          }),
          'inquiry.confirmation',
        );
      }
    });
  }

  applicationReceived(a: { id: string; fullName: string; email: string; phone: string; jobTitle: string | null }) {
    return this.safely('application', async () => {
      const { company, site, notifications } = await this.context();
      const role = a.jobTitle ?? 'General application';
      await this.email.enqueue(
        notifications.careersRecipients,
        renderEmail(`New application: ${role} — ${a.fullName}`, {
          companyName: company,
          siteUrl: site,
          preheader: role,
          heading: 'New job application',
          paragraphs: ['A candidate applied through the careers page. The resume is available in the admin panel to authorised staff.'],
          rows: [['Position', role], ['Name', a.fullName], ['Email', a.email], ['Phone', a.phone]],
          button: { label: 'Review application', href: `${site}/admin/applications/${a.id}` },
          footerNote: 'Internal notification. Contains candidate personal data — handle confidentially.',
        }),
        'application.notification',
      );
      // Always acknowledged: a candidate who uploaded a CV is told it arrived. The dedupe key
      // is the application id, so a retried submission never produces a second confirmation.
      await this.email.enqueue(
        a.email,
        renderEmail(`Application Received – ${BRAND}`, {
          companyName: company,
          siteUrl: site,
          preheader: `We have received your application and CV for ${role}.`,
          heading: `Thank you for applying, ${a.fullName}`,
          paragraphs: [
            `We have successfully received your application and your CV for the position of ${role}.`,
            'Thank you for your interest in joining our team.',
            'Our recruitment team will review your application carefully and will contact you regarding the further steps of the selection process.',
          ],
          rows: [['Applicant', a.fullName], ['Position applied for', role], ['CV / resume', 'Received successfully']],
          signOff: ['Kind regards,', `Recruitment Team — ${BRAND}`],
          footerNote: 'You are receiving this because you submitted a job application on our website.',
        }),
        'application.confirmation',
        { dedupeKey: `application.confirmation:${a.id}`, applicationId: a.id },
      );
    });
  }

  /**
   * Interview invitation, or an updated-schedule notice when `version` is above 1. The dedupe
   * key includes the version so each distinct schedule mails exactly once, however many times
   * the admin saves or the request is retried.
   */
  interviewScheduled(i: InterviewNotification) {
    return this.safely('interview', async () => {
      const { company, site } = await this.context();
      const role = i.jobTitle ?? 'the position you applied for';
      const updated = i.version > 1;
      const when = formatZonedDateTime(i.scheduledAt, i.timezone);
      const where: [string, string | null] = i.mode === 'ONLINE' ? ['Meeting link', i.meetingLink] : ['Location', i.location];
      await this.email.enqueue(
        i.email,
        renderEmail(`Interview Invitation${updated ? ' (Updated)' : ''} – ${BRAND}`, {
          companyName: company,
          siteUrl: site,
          preheader: `${updated ? 'Updated schedule: ' : ''}${when}`,
          notice: updated ? 'Updated interview schedule — this replaces the details sent to you earlier.' : undefined,
          eyebrow: updated ? 'Updated interview schedule' : 'Interview invitation',
          heading: updated ? `Your interview has been rescheduled, ${i.fullName}` : `You are invited to an interview, ${i.fullName}`,
          subheading: `Position: ${i.jobTitle ?? 'General application'}`,
          paragraphs: [
            updated
              ? `Following your application for ${role}, the schedule for your interview with us has been updated. Please use the details below; they replace any earlier arrangement.`
              : `Thank you for your interest in ${role}. We were impressed by your application and would be delighted to meet you — our recruitment team has reserved the slot below for your interview.`,
            ...(i.rescheduleReason ? [`Reason for the change: ${i.rescheduleReason}`] : []),
          ],
          highlights: [
            { label: 'Date & time', value: when, glyph: '📅' },
            { label: 'Time zone', value: i.timezone, glyph: '🕑' },
            { label: 'Interview mode', value: LABELS.interviewMode[i.mode], glyph: i.mode === 'ONLINE' ? '💻' : '📍' },
          ],
          detailsTitle: 'Interview details',
          rows: [
            ['Applicant', i.fullName],
            ['Position applied for', i.jobTitle ?? 'General application'],
            where,
            ['Additional instructions', i.instructions],
          ],
          ...(i.mode === 'ONLINE' && i.meetingLink
            ? {
                button: { label: 'Join the interview', href: i.meetingLink },
                buttonNote: `If the button does not work, copy this link into your browser: ${i.meetingLink}`,
              }
            : {}),
          callout: {
            title: 'Unable to attend at this time?',
            body: 'Simply reply to this email and let us know — our recruitment team will be happy to arrange an alternative time that suits you better.',
          },
          signOff: ['We look forward to speaking with you.', '', 'Kind regards,', `Recruitment Team — ${BRAND}`],
          footerNote: 'You are receiving this because you applied for a position with us.',
        }),
        updated ? 'interview.rescheduled' : 'interview.invitation',
        { dedupeKey: `interview.invitation:${i.applicationId}:v${i.version}`, applicationId: i.applicationId },
      );
    });
  }

  applicationStatusChanged(a: { id: string; fullName: string; email: string; jobTitle: string | null; status: ApplicationStatus }) {
    return this.safely('application-status', async () => {
      const { company, site } = await this.context();
      const role = a.jobTitle ?? 'your application';
      const messages: Partial<Record<ApplicationStatus, string>> = {
        UNDER_REVIEW: 'Your application is now being reviewed by our team.',
        SHORTLISTED: 'Good news — you have been shortlisted. We will contact you shortly about next steps.',
        INTERVIEW: 'We would like to invite you to an interview. A member of our team will contact you to arrange a time.',
        SELECTED: 'Congratulations — we would like to move forward with you. We will be in touch with the details.',
        REJECTED: 'Thank you for your interest. After careful consideration we will not be moving forward with your application at this time. We wish you every success.',
      };
      const message = messages[a.status];
      if (!message) return;
      await this.email.enqueue(
        a.email,
        renderEmail(`Update on ${a.jobTitle ? `your application for ${a.jobTitle}` : 'your application'} — ${company}`, {
          companyName: company,
          siteUrl: site,
          preheader: LABELS.applicationStatus[a.status],
          heading: `Hello ${a.fullName}`,
          paragraphs: [`An update regarding ${role}:`, message],
          footerNote: 'You are receiving this because you applied for a position with us.',
        }),
        'application.status',
        { dedupeKey: `application.status:${a.id}:${a.status}`, applicationId: a.id },
      );
    });
  }

  async passwordReset(user: { email: string; name: string }, link: string) {
    const { company, site } = await this.context();
    await this.email.enqueue(
      user.email,
      renderEmail(`Reset your ${company} admin password`, {
        companyName: company,
        siteUrl: site,
        preheader: 'This link expires in 30 minutes.',
        heading: 'Password reset requested',
        paragraphs: [`Hello ${user.name}, someone requested a password reset for your admin account.`, 'The link below expires in 30 minutes and can be used once. If you did not request this, you can ignore this email.'],
        button: { label: 'Choose a new password', href: link },
        footerNote: 'Security notice: we will never ask for your password by email.',
      }),
      'auth.password-reset',
    );
  }

  async invitation(user: { email: string; name: string }, link: string, invitedBy: string) {
    const { company, site } = await this.context();
    await this.email.enqueue(
      user.email,
      renderEmail(`You have been invited to the ${company} admin`, {
        companyName: company,
        siteUrl: site,
        preheader: `${invitedBy} invited you.`,
        heading: `Welcome, ${user.name}`,
        paragraphs: [`${invitedBy} has invited you to the website administration panel.`, 'Use the link below to set your password. It expires in 72 hours.'],
        button: { label: 'Set your password', href: link },
      }),
      'auth.invitation',
    );
  }

  // ---------------------------------------------------------------- client portal

  async clientInvitation(user: { email: string; name: string }, accountName: string, link: string, invitedBy: string) {
    const { company, site } = await this.context();
    await this.email.enqueue(
      user.email,
      renderEmail(`Your ${BRAND} client portal access`, {
        companyName: company,
        siteUrl: site,
        eyebrow: 'Client portal',
        preheader: 'Set your password to access your website.',
        heading: `Welcome, ${user.name}`,
        subheading: `You now have portal access for ${accountName}.`,
        paragraphs: [
          `${invitedBy} at ${company} has set up your client portal account. From the portal you can see the websites we manage for you and open their hosting control panel without needing to keep a separate password.`,
          'Use the button below to choose your password. The link expires in 72 hours and can be used once.',
        ],
        button: { label: 'Set your password', href: link },
        callout: {
          title: 'Keep your account secure',
          body: 'Choose a password you do not use anywhere else, and never share it. ASVA staff will never ask you for it.',
        },
        signOff: [`Client Services, ${BRAND}`],
      }),
      'client.invitation',
    );
  }

  async clientPasswordReset(user: { email: string; name: string }, link: string) {
    const { company, site } = await this.context();
    await this.email.enqueue(
      user.email,
      renderEmail(`Reset your ${BRAND} client portal password`, {
        companyName: company,
        siteUrl: site,
        eyebrow: 'Client portal',
        preheader: 'This link expires in 30 minutes.',
        heading: 'Password reset requested',
        paragraphs: [
          `Hello ${user.name}, someone requested a password reset for your client portal account.`,
          'The link below expires in 30 minutes and can be used once. If you did not request this, you can safely ignore this email — your password has not changed.',
        ],
        button: { label: 'Choose a new password', href: link },
        footerNote: 'Security notice: we will never ask for your password by email.',
      }),
      'client.password-reset',
    );
  }

  /** Internal notification: a client raised a request from inside the portal. */
  clientSupportRequest(r: { accountName: string; clientName: string; clientEmail: string; siteName: string | null; subject: string; message: string }) {
    return this.safely('client-support', async () => {
      const { company, site, notifications } = await this.context();
      await this.email.enqueue(
        notifications.contactRecipients,
        renderEmail(`Client portal request — ${r.accountName}: ${r.subject}`, {
          companyName: company,
          siteUrl: site,
          eyebrow: 'Client portal',
          preheader: r.subject,
          heading: 'New client request',
          paragraphs: [`${r.clientName} (${r.accountName}) sent a request from the client portal.`],
          rows: [
            ['Client', r.accountName],
            ['From', `${r.clientName} <${r.clientEmail}>`],
            ['Website', r.siteName],
            ['Subject', r.subject],
            ['Message', r.message],
          ],
          button: { label: 'Open client accounts', href: `${site}/admin/clients` },
          footerNote: 'Internal notification. Reply to the client directly by email.',
        }),
        'client.support-request',
      );
    });
  }

  async newsletterConfirm(email: string, link: string) {
    const { company, site } = await this.context();
    await this.email.enqueue(
      email,
      renderEmail(`Confirm your subscription — ${company}`, {
        companyName: company,
        siteUrl: site,
        preheader: 'One click to confirm.',
        heading: 'Please confirm your subscription',
        paragraphs: ['Thanks for subscribing to our newsletter. Please confirm your email address to start receiving updates.', 'If you did not subscribe, ignore this email and you will not be added.'],
        button: { label: 'Confirm subscription', href: link },
        footerNote: 'You are receiving this because this address was entered in our newsletter form.',
      }),
      'newsletter.confirm',
    );
  }
}

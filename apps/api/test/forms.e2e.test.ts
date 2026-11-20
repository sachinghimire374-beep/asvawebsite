import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { bootstrap, createUser, login } from './helpers.js';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const EXE = Buffer.from('4d5a90000300000004000000ffff0000', 'hex');

describe('Public forms, leads and careers', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());

  beforeAll(async () => {
    ({ app, prisma } = await bootstrap());
  });
  afterAll(async () => app.close());

  const inquiry = {
    fullName: 'Integration Visitor',
    email: 'visitor@example.com',
    phone: '+977 9800000000',
    companyName: 'Example Co',
    projectType: 'Web application',
    description: 'We need an online booking platform for our clinic in Pokhara.',
    budgetRange: 'NPR 5–15 lakh',
    timeline: '1–3 months',
    preferredContact: 'EMAIL',
    consent: true,
  };

  it('stores contact submissions, rejects duplicates and queues notifications', async () => {
    const body = { name: 'Contact Visitor', email: 'contact@example.com', message: 'Hello, I would like to talk about a project.', consent: true };
    await api().post('/api/v1/contact').send(body).expect(201);
    const stored = await prisma.contactSubmission.findFirstOrThrow({ where: { email: 'contact@example.com' } });
    expect(stored.isRead).toBe(false);
    expect(stored.ipHash).not.toContain('.'); // hashed, not a raw IP
    expect((await api().post('/api/v1/contact').send(body).expect(409)).body.error.code).toBe('DUPLICATE_SUBMISSION');
    // Confirmation email recorded (SKIPPED because SMTP is not configured — never reported as sent).
    const mail = await prisma.emailMessage.findFirstOrThrow({ where: { toAddress: 'contact@example.com' } });
    expect(mail.status).toBe('SKIPPED');
  });

  it('requires consent and silently drops honeypot submissions', async () => {
    await api().post('/api/v1/contact').send({ name: 'No Consent', email: 'nc@example.com', message: 'Hello there, testing consent.' }).expect(400);
    await api().post('/api/v1/contact').send({ name: 'Bot', email: 'bot@example.com', message: 'Buy now buy now buy now', consent: true, website: 'http://spam' }).expect(201);
    expect(await prisma.contactSubmission.count({ where: { email: 'bot@example.com' } })).toBe(0);
  });

  it('stores a project inquiry with an attachment and keeps it private', async () => {
    await api()
      .post('/api/v1/inquiries')
      .field('payload', JSON.stringify(inquiry))
      .attach('attachment', PDF, { filename: 'brief.pdf', contentType: 'application/pdf' })
      .expect(201);
    const lead = await prisma.projectInquiry.findFirstOrThrow({ where: { email: 'visitor@example.com' }, include: { attachment: true, activities: true } });
    expect(lead.status).toBe('NEW');
    expect(lead.attachment?.visibility).toBe('PRIVATE');
    expect(lead.activities.map((a) => a.type)).toContain('CREATED');
    // Private files are not reachable through the public media endpoint.
    await api().get(`/api/v1/media/files/${lead.attachmentId}`).expect(404);
  });

  it('rejects executables disguised as documents', async () => {
    const res = await api()
      .post('/api/v1/inquiries')
      .field('payload', JSON.stringify({ ...inquiry, email: 'exe@example.com' }))
      .attach('attachment', EXE, { filename: 'brief.pdf', contentType: 'application/pdf' })
      .expect(415);
    expect(res.body.error.code).toBe('FILE_CONTENT_MISMATCH');
    expect(await prisma.projectInquiry.count({ where: { email: 'exe@example.com' } })).toBe(0);
  });

  it('lets a sales manager work a lead through the pipeline with notes and audit history', async () => {
    const sales = await createUser(prisma, ['SALES_MANAGER']);
    const s = await login(app, sales.email);
    const lead = await prisma.projectInquiry.findFirstOrThrow({ where: { email: 'visitor@example.com' } });

    const invalid = await s.patch(`/api/v1/admin/inquiries/${lead.id}`).send({ status: 'WON' }).expect(400);
    expect(invalid.body.error.code).toBe('INVALID_TRANSITION');

    await s.patch(`/api/v1/admin/inquiries/${lead.id}`).send({ status: 'CONTACTED', assignedToId: sales.id }).expect(200);
    const withNote = await s.post(`/api/v1/admin/inquiries/${lead.id}/notes`).send({ body: 'Called the client; meeting on Friday.' }).expect(201);
    expect(withNote.body.data.notes[0].body).toContain('Friday');
    expect(withNote.body.data.activities.map((a: { type: string }) => a.type)).toEqual(expect.arrayContaining(['STATUS_CHANGED', 'ASSIGNED', 'NOTE_ADDED']));

    const csv = await s.agent.get('/api/v1/admin/inquiries/export').expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain('Integration Visitor');
    expect(await prisma.auditLog.count({ where: { action: 'inquiry.exported', actorId: sales.id } })).toBe(1);

    // Internal notes never appear on any public endpoint.
    const pub = await api().get('/api/v1/settings/public');
    expect(JSON.stringify(pub.body)).not.toContain('Friday');
  });

  it('accepts job applications with a resume and lets HR review them', async () => {
    const job = await prisma.job.create({
      data: { title: 'Test Engineer', slug: 'test-engineer', department: 'Engineering', location: 'Pokhara', employmentType: 'FULL_TIME', summary: 'Testing role', status: 'OPEN', publishedAt: new Date() },
    });
    const applicant = { fullName: 'Applicant One', email: 'applicant@example.com', phone: '+977 9811111111', consent: true };
    await api().post(`/api/v1/jobs/${job.id}/applications`).field('payload', JSON.stringify(applicant)).expect(400); // resume required
    await api().post(`/api/v1/jobs/${job.id}/applications`).field('payload', JSON.stringify(applicant)).attach('resume', PDF, { filename: 'cv.pdf', contentType: 'application/pdf' }).expect(201);

    const hr = await login(app, (await createUser(prisma, ['HR_MANAGER'])).email);
    const list = await hr.agent.get('/api/v1/admin/applications').expect(200);
    const app1 = list.body.data.find((a: { email: string }) => a.email === 'applicant@example.com');
    expect(app1).toBeTruthy();
    await hr.patch(`/api/v1/admin/applications/${app1.id}`).send({ status: 'UNDER_REVIEW', internalNotes: 'Strong portfolio', notifyApplicant: true }).expect(200);
    const resume = await hr.agent.get(`/api/v1/admin/applications/${app1.id}/resume`).expect(200);
    expect(resume.headers['content-disposition']).toMatch(/attachment/);
    expect(await prisma.auditLog.count({ where: { action: 'application.resume_downloaded' } })).toBe(1);
    expect(await prisma.emailMessage.count({ where: { toAddress: 'applicant@example.com', category: 'application.status' } })).toBe(1);

    // Closed vacancies stop accepting applications.
    await prisma.job.update({ where: { id: job.id }, data: { status: 'CLOSED' } });
    await api().get('/api/v1/jobs/test-engineer').expect(404);
  });

  it('runs the full interview workflow: schedule, reschedule, retry and authorisation', async () => {
    const job = await prisma.job.create({
      data: { title: 'Interview Role', slug: 'interview-role', department: 'Engineering', location: 'Kathmandu', employmentType: 'FULL_TIME', summary: 'Role', status: 'OPEN', publishedAt: new Date() },
    });
    const email = 'candidate@example.com';
    const payload = { fullName: 'Candidate Two', email, phone: '+977 9822222222', consent: true };

    // 1. The application and CV are persisted, and the confirmation email is queued exactly once.
    await api()
      .post(`/api/v1/jobs/${job.id}/applications`)
      .field('payload', JSON.stringify(payload))
      .attach('resume', PDF, { filename: 'cv.pdf', contentType: 'application/pdf' })
      .expect(201);
    const application = await prisma.jobApplication.findFirstOrThrow({ where: { email }, include: { resume: true } });
    expect(application.resumeId).toBeTruthy();
    expect(application.resume?.purpose).toBe('RESUME');
    const confirmations = await prisma.emailMessage.findMany({ where: { applicationId: application.id, category: 'application.confirmation' } });
    expect(confirmations).toHaveLength(1);
    expect(confirmations[0]!.subject).toBe('Application Received \u2013 ASVA Innovation Lab');
    expect(confirmations[0]!.html).toContain('Interview Role');
    expect(confirmations[0]!.dedupeKey).toBe(`application.confirmation:${application.id}`);

    const hr = await login(app, (await createUser(prisma, ['HR_MANAGER'])).email);
    const url = `/api/v1/admin/applications/${application.id}/interview`;
    const slot = { date: '2030-03-04', time: '14:30', mode: 'ONLINE', meetingLink: 'https://meet.example.com/abc', instructions: 'Bring a photo ID.' };

    // 2. An interview cannot be scheduled before the candidate is shortlisted.
    const tooEarly = await hr.put(url).send(slot).expect(400);
    expect(tooEarly.body.error.code).toBe('NOT_SCHEDULABLE');

    await hr.patch(`/api/v1/admin/applications/${application.id}`).send({ status: 'UNDER_REVIEW' }).expect(200);
    await hr.patch(`/api/v1/admin/applications/${application.id}`).send({ status: 'SHORTLISTED' }).expect(200);

    // 3. Server-side validation: an online interview needs a link, a past slot is refused.
    await hr.put(url).send({ ...slot, meetingLink: undefined }).expect(400);
    await hr.put(url).send({ ...slot, mode: 'ONSITE', meetingLink: undefined }).expect(400);
    const past = await hr.put(url).send({ ...slot, date: '2020-01-01' }).expect(400);
    expect(past.body.error.code).toBe('INTERVIEW_IN_PAST');

    // 4. Scheduling stores the interview, advances the status and queues the invitation.
    const scheduled = await hr.put(url).send(slot).expect(200);
    expect(scheduled.body.data.status).toBe('INTERVIEW');
    expect(scheduled.body.data.interview.version).toBe(1);
    // 14:30 in Asia/Kathmandu (UTC+05:45) is 08:45 UTC.
    expect(new Date(scheduled.body.data.interview.scheduledAt).toISOString()).toBe('2030-03-04T08:45:00.000Z');
    expect(scheduled.body.data.interview.timezone).toBe('Asia/Kathmandu');
    expect(scheduled.body.data.interview.date).toBe('2030-03-04');
    expect(scheduled.body.data.interview.time).toBe('14:30');

    const invitation = await prisma.emailMessage.findFirstOrThrow({ where: { applicationId: application.id, category: 'interview.invitation' } });
    expect(invitation.subject).toBe('Interview Invitation \u2013 ASVA Innovation Lab');
    expect(invitation.toAddress).toBe(email);
    for (const part of [invitation.html, invitation.text]) {
      expect(part).toContain('Candidate Two');
      expect(part).toContain('Interview Role');
      expect(part).toContain('4 March 2030');
      expect(part).toContain('02:30 pm');
      expect(part).toContain('Online');
      expect(part).toContain('https://meet.example.com/abc');
      expect(part).toContain('Bring a photo ID.');
    }

    // 5. Re-sending an unchanged schedule is a no-op: no new version, no second invitation.
    const resent = await hr.put(url).send(slot).expect(200);
    expect(resent.body.data.interview.version).toBe(1);
    expect(resent.body.data.interview.revisions).toHaveLength(0);
    expect(await prisma.emailMessage.count({ where: { applicationId: application.id, category: 'interview.invitation' } })).toBe(1);

    // 6. Rescheduling archives the old slot and sends a clearly-marked updated invitation.
    const moved = await hr
      .put(url)
      .send({ date: '2030-03-06', time: '11:00', mode: 'ONSITE', location: 'ASVA office, Kathmandu', rescheduleReason: 'Panel unavailable' })
      .expect(200);
    expect(moved.body.data.interview.mode).toBe('ONSITE');
    expect(moved.body.data.interview.location).toBe('ASVA office, Kathmandu');
    // A mode change clears the stale link rather than leaving both set.
    expect(moved.body.data.interview.meetingLink).toBeNull();
    expect(moved.body.data.interview.revisions.length).toBeGreaterThanOrEqual(1);
    expect(moved.body.data.interview.revisions[0].meetingLink).toBe('https://meet.example.com/abc');

    const updated = await prisma.emailMessage.findFirstOrThrow({ where: { applicationId: application.id, category: 'interview.rescheduled' } });
    expect(updated.subject).toBe('Interview Invitation (Updated) \u2013 ASVA Innovation Lab');
    expect(updated.html).toContain('Updated interview schedule');
    expect(updated.text).toContain('ASVA office, Kathmandu');
    expect(updated.text).toContain('Panel unavailable');

    // 7. The audit trail records who scheduled and who rescheduled.
    expect(await prisma.auditLog.count({ where: { targetId: application.id, action: 'application.interview_scheduled' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { targetId: application.id, action: 'application.interview_rescheduled' } })).toBeGreaterThanOrEqual(1);

    // 8. SMTP is not configured in tests: nothing claims to be sent, and the data survives.
    const queued = await prisma.emailMessage.findMany({ where: { applicationId: application.id } });
    expect(queued.every((m) => m.status === 'SKIPPED' && m.sentAt === null)).toBe(true);
    expect(await prisma.interview.count({ where: { applicationId: application.id } })).toBe(1);

    // A retry is refused with a clear reason while SMTP is unconfigured — and never lies about sending.
    const retried = await hr.post(`/api/v1/admin/email-messages/${invitation.id}/retry`).expect(400);
    expect(retried.body.error.code).toBe('SMTP_NOT_CONFIGURED');
    expect((await prisma.emailMessage.findUniqueOrThrow({ where: { id: invitation.id } })).status).toBe('SKIPPED');

    // 9. Authorisation: a user without applications.interview cannot schedule or reschedule.
    const sales = await login(app, (await createUser(prisma, ['SALES_MANAGER'])).email);
    await sales.put(url).send(slot).expect(403);
    await sales.post(`/api/v1/admin/email-messages/${invitation.id}/retry`).expect(403);
    // An anonymous request is rejected outright.
    await api().put(url).send(slot).expect(401);
    // The schedule is untouched by the rejected attempts.
    const final = await prisma.interview.findUniqueOrThrow({ where: { applicationId: application.id } });
    expect(final.mode).toBe('ONSITE');
  });

  it('runs a double opt-in newsletter flow without revealing existing subscribers', async () => {
    const first = await api().post('/api/v1/newsletter/subscribe').send({ email: 'reader@example.com', consent: true }).expect(200);
    const again = await api().post('/api/v1/newsletter/subscribe').send({ email: 'reader@example.com', consent: true }).expect(200);
    expect(first.body).toEqual(again.body);
    const sub = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email: 'reader@example.com' } });
    expect(sub.status).toBe('PENDING');
    const mail = await prisma.emailMessage.findFirstOrThrow({ where: { toAddress: 'reader@example.com', category: 'newsletter.confirm' }, orderBy: { createdAt: 'desc' } });
    const token = decodeURIComponent(/token=([^"&<\s]+)/.exec(mail.text)![1]!);
    await api().post('/api/v1/newsletter/confirm').send({ token: `${token}x` }).expect(400);
    await api().post('/api/v1/newsletter/confirm').send({ token }).expect(200);
    expect((await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email: 'reader@example.com' } })).status).toBe('SUBSCRIBED');
  });
});

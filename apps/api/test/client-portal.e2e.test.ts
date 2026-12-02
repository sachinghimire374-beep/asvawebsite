import type { INestApplication } from '@nestjs/common';
import argon2 from 'argon2';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { bootstrap, cookieValue, createUser, login, ORIGIN, PASSWORD, type Session } from './helpers.js';

/** A client portal session, with the portal's own CSRF header pre-applied. */
interface PortalSession {
  post: (url: string) => request.Test;
  get: (url: string) => request.Test;
}

async function clientLogin(app: INestApplication, email: string, password = PASSWORD): Promise<PortalSession> {
  const agent = request.agent(app.getHttpServer());
  const res = await agent.post('/api/v1/client/auth/login').set('Origin', ORIGIN).send({ email, password }).expect(200);
  const csrf = cookieValue(res.headers['set-cookie'], 'asva_client_csrf')!;
  return {
    post: (url) => agent.post(url).set('Origin', ORIGIN).set('x-client-csrf-token', csrf),
    get: (url) => agent.get(url).set('Origin', ORIGIN),
  };
}

let seq = 0;

async function createPortalUser(
  prisma: PrismaService,
  accountId: string,
  role: 'OWNER' | 'MANAGER' | 'VIEWER',
  overrides: { isActive?: boolean } = {},
) {
  seq += 1;
  const email = `client${seq}-${Date.now()}@test.local`;
  const user = await prisma.clientUser.create({
    data: {
      accountId,
      email,
      name: `Portal ${role} ${seq}`,
      role,
      isActive: overrides.isActive ?? true,
      emailVerifiedAt: new Date(),
      passwordHash: await argon2.hash(PASSWORD, { type: argon2.argon2id, memoryCost: 4096, timeCost: 2, parallelism: 1 }),
    },
  });
  return user;
}

describe('Client portal', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: Session;
  let accountId: string;
  let siteId: string;

  beforeAll(async () => {
    ({ app, prisma } = await bootstrap());
    const adminUser = await createUser(prisma, ['ADMINISTRATOR']);
    admin = await login(app, adminUser.email);

    const account = await admin.post('/api/v1/admin/clients').send({ name: 'Acme Trading', slug: `acme-${Date.now()}` }).expect(201);
    accountId = account.body.data.id;
    const site = await admin
      .post(`/api/v1/admin/clients/${accountId}/sites`)
      .send({ name: 'Acme website', primaryDomain: `acme-${Date.now()}.test`, panelProvider: 'CPANEL', panelUrl: 'https://panel.example.test:2083', panelUsername: 'acmeuser' })
      .expect(201);
    siteId = site.body.data.id;
  });
  afterAll(async () => app.close());

  // ---------------------------------------------------------------- separation of the two identity systems

  it('never exposes a stored credential ciphertext through an admin read', async () => {
    await admin.put(`/api/v1/admin/clients/sites/${siteId}/secrets`).send({ panelPassword: 'hosting-pa55word' }).expect(200);
    const detail = await admin.agent.get(`/api/v1/admin/clients/${accountId}`).expect(200);
    const body = JSON.stringify(detail.body);
    expect(body).not.toContain('hosting-pa55word');
    expect(body).not.toContain('Encrypted');
    expect(detail.body.data.sites[0]).toMatchObject({ hasStoredPassword: true });
    // The row is sealed, not stored in the clear.
    const row = await prisma.clientSite.findUniqueOrThrow({ where: { id: siteId } });
    expect(row.panelPasswordEncrypted).toMatch(/^v1\./);
    expect(row.panelPasswordEncrypted).not.toContain('hosting-pa55word');
  });

  it('refuses a client session on admin routes and an admin session on portal routes', async () => {
    const owner = await createPortalUser(prisma, accountId, 'OWNER');
    const client = await clientLogin(app, owner.email);

    // A portal session cannot read the CMS.
    await client.get('/api/v1/admin/clients').expect(401);
    await client.get('/api/v1/auth/me').expect(401);
    // An admin session cannot read the portal.
    await admin.agent.get('/api/v1/client/auth/me').expect(401);
    await admin.agent.get('/api/v1/client/sites').expect(401);
  });

  it('rejects an unauthenticated portal request and one without the portal CSRF header', async () => {
    await request(app.getHttpServer()).get('/api/v1/client/sites').expect(401);

    const owner = await createPortalUser(prisma, accountId, 'OWNER');
    const agent = request.agent(app.getHttpServer());
    await agent.post('/api/v1/client/auth/login').set('Origin', ORIGIN).send({ email: owner.email, password: PASSWORD }).expect(200);
    // Session cookies present but no x-client-csrf-token: the double-submit check fails.
    await agent.post(`/api/v1/client/sites/${siteId}/panel-session`).set('Origin', ORIGIN).send({}).expect(403);
  });

  // ---------------------------------------------------------------- authorization

  it('shows owners every site on the account and other roles only what they were granted', async () => {
    const owner = await createPortalUser(prisma, accountId, 'OWNER');
    const manager = await createPortalUser(prisma, accountId, 'MANAGER');

    const asOwner = await clientLogin(app, owner.email);
    expect((await asOwner.get('/api/v1/client/sites').expect(200)).body.data).toHaveLength(1);

    const asManager = await clientLogin(app, manager.email);
    expect((await asManager.get('/api/v1/client/sites').expect(200)).body.data).toEqual([]);
    // A manager cannot reach a site they were not granted, and gets the same answer as for one that does not exist.
    await asManager.get(`/api/v1/client/sites/${siteId}`).expect(404);

    await admin.put(`/api/v1/admin/clients/users/${manager.id}/site-access`).send({ siteId, capabilities: [] }).expect(200);
    const granted = await clientLogin(app, manager.email);
    expect((await granted.get('/api/v1/client/sites').expect(200)).body.data).toHaveLength(1);
  });

  it('keeps credential reveal to owners, behind a password re-entry, and logs it', async () => {
    const manager = await createPortalUser(prisma, accountId, 'MANAGER');
    await admin.put(`/api/v1/admin/clients/users/${manager.id}/site-access`).send({ siteId, capabilities: [] }).expect(200);
    const asManager = await clientLogin(app, manager.email);
    // The capability is not in the MANAGER role at all.
    await asManager.post(`/api/v1/client/sites/${siteId}/credentials`).send({ password: PASSWORD }).expect(403);

    const owner = await createPortalUser(prisma, accountId, 'OWNER');
    const asOwner = await clientLogin(app, owner.email);
    await asOwner.post(`/api/v1/client/sites/${siteId}/credentials`).send({ password: 'not-my-password' }).expect(401);

    const revealed = await asOwner.post(`/api/v1/client/sites/${siteId}/credentials`).send({ password: PASSWORD, reason: 'updating DNS' }).expect(200);
    expect(revealed.body.data).toMatchObject({ username: 'acmeuser', password: 'hosting-pa55word' });

    const log = await prisma.panelAccessLog.findFirst({
      where: { siteId, clientUserId: owner.id, action: 'CREDENTIALS_REVEALED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(log).toMatchObject({ actorEmail: owner.email, reason: 'updating DNS' });
  });

  it('rejects a per-site grant that is not part of the user’s role', async () => {
    const viewer = await createPortalUser(prisma, accountId, 'VIEWER');
    const res = await admin.put(`/api/v1/admin/clients/users/${viewer.id}/site-access`).send({ siteId, capabilities: ['credentials.reveal'] }).expect(400);
    expect(res.body.error.code).toBe('CAPABILITY_NOT_IN_ROLE');
  });

  it('opens the panel with the fallback URL and records the access', async () => {
    const owner = await createPortalUser(prisma, accountId, 'OWNER');
    const asOwner = await clientLogin(app, owner.email);
    const session = await asOwner.post(`/api/v1/client/sites/${siteId}/panel-session`).send({ reason: 'checking email accounts' }).expect(200);
    // No WHM token is configured for this site, so the client is redirected rather than signed in.
    expect(session.body.data).toMatchObject({ kind: 'redirect', url: 'https://panel.example.test:2083' });
    expect(await prisma.panelAccessLog.count({ where: { siteId, clientUserId: owner.id, action: 'SESSION_CREATED' } })).toBe(1);
  });

  it('a viewer cannot open the panel', async () => {
    const viewer = await createPortalUser(prisma, accountId, 'VIEWER');
    await admin.put(`/api/v1/admin/clients/users/${viewer.id}/site-access`).send({ siteId, capabilities: [] }).expect(200);
    const asViewer = await clientLogin(app, viewer.email);
    await asViewer.post(`/api/v1/client/sites/${siteId}/panel-session`).send({}).expect(403);
  });

  // ---------------------------------------------------------------- account lifecycle

  it('locks out a deactivated user and every user of a suspended account', async () => {
    const owner = await createPortalUser(prisma, accountId, 'OWNER');
    const live = await clientLogin(app, owner.email);
    await live.get('/api/v1/client/auth/me').expect(200);

    await admin.patch(`/api/v1/admin/clients/users/${owner.id}`).send({ isActive: false }).expect(200);
    // The access token is still inside its TTL, but every request re-checks the user.
    await live.get('/api/v1/client/auth/me').expect(401);
    const refused = await request(app.getHttpServer()).post('/api/v1/client/auth/login').set('Origin', ORIGIN).send({ email: owner.email, password: PASSWORD }).expect(401);
    expect(refused.body.error.code).toBe('INVALID_CREDENTIALS');

    const other = await createPortalUser(prisma, accountId, 'MANAGER');
    const account = await prisma.clientAccount.findUniqueOrThrow({ where: { id: accountId } });
    await admin.patch(`/api/v1/admin/clients/${accountId}`).send({ name: account.name, slug: account.slug, status: 'SUSPENDED' }).expect(200);
    const suspended = await request(app.getHttpServer()).post('/api/v1/client/auth/login').set('Origin', ORIGIN).send({ email: other.email, password: PASSWORD }).expect(403);
    expect(suspended.body.error.code).toBe('ACCOUNT_INACTIVE');
    await admin.patch(`/api/v1/admin/clients/${accountId}`).send({ name: account.name, slug: account.slug, status: 'ACTIVE' }).expect(200);
  });

  it('invites a portal user without setting a password, and the invitation link activates it', async () => {
    const invited = await admin
      .post(`/api/v1/admin/clients/${accountId}/users`)
      .send({ email: `invited-${Date.now()}@test.local`, name: 'Invited Client', role: 'MANAGER' })
      .expect(201);
    expect(invited.body.data).toMatchObject({ hasPassword: false, role: 'MANAGER' });
    // Mail is not configured in the test env, so the link is handed back for manual delivery.
    const link = invited.body.data.invitationLink as string;
    expect(link).toContain('/client/accept-invite?token=');

    const token = decodeURIComponent(new URL(link).searchParams.get('token')!);
    const password = 'Client-Chosen-Pa55!';
    await request(app.getHttpServer())
      .post('/api/v1/client/auth/accept-invite')
      .set('Origin', ORIGIN)
      .send({ token, password, confirmPassword: password })
      .expect(200);
    // The token is single use.
    await request(app.getHttpServer())
      .post('/api/v1/client/auth/accept-invite')
      .set('Origin', ORIGIN)
      .send({ token, password, confirmPassword: password })
      .expect(400);

    const session = await clientLogin(app, invited.body.data.email, password);
    await session.get('/api/v1/client/auth/me').expect(200);
  });

  it('requires the secrets permission to write a credential', async () => {
    // Client Success onboards accounts and sites but is not trusted with hosting secrets.
    const cs = await createUser(prisma, ['CLIENT_SUCCESS']);
    const session = await login(app, cs.email);
    await session.agent.get(`/api/v1/admin/clients/${accountId}`).expect(200);
    await session.put(`/api/v1/admin/clients/sites/${siteId}/secrets`).send({ panelPassword: 'nope' }).expect(403);
  });

  it('answers the same for a missing site and a site on another account', async () => {
    const otherAccount = await admin.post('/api/v1/admin/clients').send({ name: 'Other Co', slug: `other-${Date.now()}` }).expect(201);
    const otherSite = await admin
      .post(`/api/v1/admin/clients/${otherAccount.body.data.id}/sites`)
      .send({ name: 'Other site', primaryDomain: `other-${Date.now()}.test` })
      .expect(201);

    const owner = await createPortalUser(prisma, accountId, 'OWNER');
    const asOwner = await clientLogin(app, owner.email);
    const foreign = await asOwner.get(`/api/v1/client/sites/${otherSite.body.data.id}`).expect(404);
    const missing = await asOwner.get('/api/v1/client/sites/00000000-0000-0000-0000-000000000000').expect(404);
    expect(foreign.body.error.message).toBe(missing.body.error.message);
  });

  // ---------------------------------------------------------------- client manager portal

  it('enforces client manager assignment isolation on the server', async () => {
    const managerAUser = await createUser(prisma, ['CLIENT_MANAGER']);
    const managerBUser = await createUser(prisma, ['CLIENT_MANAGER']);
    const managerA = await login(app, managerAUser.email, PASSWORD, 'client-manager');
    const managerB = await login(app, managerBUser.email, PASSWORD, 'client-manager');

    // Admin assigns the main test account to Manager A, and creates a second account assigned to Manager B
    const acc = await prisma.clientAccount.findUniqueOrThrow({ where: { id: accountId } });
    await admin
      .patch(`/api/v1/admin/clients/${accountId}`)
      .send({ name: acc.name, slug: acc.slug, status: 'ACTIVE', assignedManagerId: managerAUser.id })
      .expect(200);

    const bAccountRes = await admin
      .post('/api/v1/admin/clients')
      .send({
        name: 'Beta Holdings',
        slug: `beta-holdings-${Date.now()}`,
        assignedManagerId: managerBUser.id,
      })
      .expect(201);
    const bAccountId = bAccountRes.body.data.id as string;

    // Manager A sees only their assigned client in list and dashboard
    const listA = await managerA.agent.get('/api/v1/client-manager/clients').expect(200);
    expect(listA.body.data.map((c: { id: string }) => c.id)).toEqual([accountId]);

    const dashA = await managerA.agent.get('/api/v1/client-manager/dashboard').expect(200);
    expect(dashA.body.data.summary.totalClients).toBe(1);

    // Manager A can view and update their assigned client and log a note
    await managerA.agent.get(`/api/v1/client-manager/clients/${accountId}`).expect(200);
    await managerA
      .patch(`/api/v1/client-manager/clients/${accountId}`)
      .send({ contactPhone: '+9779801234567' })
      .expect(200);
    await managerA
      .post(`/api/v1/client-manager/clients/${accountId}/notes`)
      .send({ note: 'Checked in with client team.' })
      .expect(201);

    // Manager A is blocked (403) from viewing or modifying Manager B's client
    await managerA.agent.get(`/api/v1/client-manager/clients/${bAccountId}`).expect(403);
    await managerA.patch(`/api/v1/client-manager/clients/${bAccountId}`).send({ name: 'Nope' }).expect(403);
    await managerA.post(`/api/v1/client-manager/clients/${bAccountId}/notes`).send({ note: 'Nope' }).expect(403);
    await managerA.agent.get(`/api/v1/client-manager/activity?clientId=${bAccountId}`).expect(403);

    // Manager B sees only Beta Holdings and is blocked from Manager A's client
    const listB = await managerB.agent.get('/api/v1/client-manager/clients').expect(200);
    expect(listB.body.data.map((c: { id: string }) => c.id)).toEqual([bAccountId]);
    await managerB.agent.get(`/api/v1/client-manager/clients/${accountId}`).expect(403);

    // Activity log for Manager A includes the note and update events on their assigned client
    const activityA = await managerA.agent.get('/api/v1/client-manager/activity').expect(200);
    expect(activityA.body.data.length).toBeGreaterThanOrEqual(2);
    expect(activityA.body.data.every((e: { client: { id: string } | null }) => e.client?.id === accountId)).toBe(true);
  });
});

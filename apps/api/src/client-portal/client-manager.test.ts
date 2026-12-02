import { BadRequestException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLES, type RoleKey } from '@asva/shared';
import { PermissionsGuard } from '../auth/guards.js';
import { UsersController } from '../users/users.controller.js';
import { ClientAdminController } from './client-admin.controller.js';
import { ClientAdminService } from './client-admin.service.js';
import { ClientManagerController } from './client-manager.controller.js';
import { ClientManagerService } from './client-manager.service.js';

const MANAGER_A = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  name: 'Manager Alpha',
  email: 'alpha@asva.com',
  sessionId: 'sess-a',
  roles: [{ key: 'CLIENT_MANAGER', name: 'Client Manager' }],
  permissions: ['assigned-clients.manage'],
};

const MANAGER_B = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  name: 'Manager Beta',
  email: 'beta@asva.com',
  sessionId: 'sess-b',
  roles: [{ key: 'CLIENT_MANAGER', name: 'Client Manager' }],
  permissions: ['assigned-clients.manage'],
};

const ADMIN = {
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  name: 'Admin User',
  email: 'admin@asva.com',
  sessionId: 'sess-admin',
  roles: [{ key: 'ADMINISTRATOR', name: 'Administrator' }],
  // An Admin CMS account onboards clients and assigns a manager, but never holds
  // `assigned-clients.manage`: the Client Manager portal is a separate account.
  permissions: ['clients.manage', 'client-sites.manage'],
};

const META = { ip: '127.0.0.1', userAgent: 'vitest' };

const CLIENT_ASSIGNED_TO_A = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Himalayan Coffee',
  slug: 'himalayan-coffee',
  contactEmail: 'hello@himalayancoffee.com',
  contactPhone: '+9779800000001',
  status: 'ACTIVE',
  notes: 'Initial onboarding notes',
  assignedManagerId: MANAGER_A.id,
  assignedManager: { id: MANAGER_A.id, name: MANAGER_A.name, email: MANAGER_A.email },
  createdAt: new Date('2026-11-01T00:00:00Z'),
  updatedAt: new Date('2026-11-10T00:00:00Z'),
  sites: [
    {
      id: '22222222-2222-4222-8222-222222222222',
      accountId: '11111111-1111-4111-8111-111111111111',
      name: 'Himalayan Store',
      primaryDomain: 'himalayancoffee.com',
      environment: 'PRODUCTION',
      status: 'LIVE',
      panelProvider: 'CPANEL',
      panelUrl: 'https://panel.himalayancoffee.com:2083',
      panelUsername: 'himcoffee',
      whmHost: null,
      whmUsername: null,
      notes: null,
      secretsUpdatedAt: null,
      panelPasswordEncrypted: 'v1.secret.cipher',
      whmApiTokenEncrypted: null,
      createdAt: new Date('2026-11-01T00:00:00Z'),
      updatedAt: new Date('2026-11-10T00:00:00Z'),
    },
  ],
  users: [
    {
      id: '33333333-3333-4333-8333-333333333333',
      accountId: '11111111-1111-4111-8111-111111111111',
      email: 'owner@himalayancoffee.com',
      name: 'Sita Sharma',
      role: 'OWNER',
      isActive: true,
      passwordHash: '$argon2id$v=19$m=4096,t=2,p=1$hash',
      lastLoginAt: null,
      siteAccess: [],
    },
  ],
};

const CLIENT_ASSIGNED_TO_B = {
  ...CLIENT_ASSIGNED_TO_A,
  id: '44444444-4444-4444-8444-444444444444',
  name: 'Everest Trekking',
  slug: 'everest-trekking',
  assignedManagerId: MANAGER_B.id,
};

const UNASSIGNED_CLIENT = {
  ...CLIENT_ASSIGNED_TO_A,
  id: '55555555-5555-4555-8555-555555555555',
  name: 'Unassigned Org',
  slug: 'unassigned-org',
  assignedManagerId: null,
};

function createManagerHarness() {
  const accounts = new Map([
    [CLIENT_ASSIGNED_TO_A.id, { ...CLIENT_ASSIGNED_TO_A }],
    [CLIENT_ASSIGNED_TO_B.id, { ...CLIENT_ASSIGNED_TO_B }],
    [UNASSIGNED_CLIENT.id, { ...UNASSIGNED_CLIENT }],
  ]);

  const prisma = {
    clientAccount: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => accounts.get(where.id) ?? null),
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => {
        const found = accounts.get(where.id);
        if (!found) throw new Error('Not found');
        return found;
      }),
      findMany: vi.fn(async ({ where }: { where?: { assignedManagerId?: string; id?: string } }) => {
        return [...accounts.values()].filter((a) => {
          if (where?.assignedManagerId && a.assignedManagerId !== where.assignedManagerId) return false;
          if (where?.id && a.id !== where.id) return false;
          return true;
        });
      }),
      count: vi.fn(async ({ where }: { where?: { assignedManagerId?: string } }) => {
        return [...accounts.values()].filter((a) => a.assignedManagerId === where?.assignedManagerId).length;
      }),
      groupBy: vi.fn(async ({ where }: { where?: { assignedManagerId?: string } }) => {
        const matching = [...accounts.values()].filter((a) => a.assignedManagerId === where?.assignedManagerId);
        return [{ status: 'ACTIVE', _count: { _all: matching.length } }];
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const existing = accounts.get(where.id)!;
        const updated = { ...existing, ...data, updatedAt: new Date() };
        accounts.set(where.id, updated);
        return updated;
      }),
    },
    clientSite: {
      groupBy: vi.fn().mockResolvedValue([{ status: 'LIVE', _count: { _all: 1 } }]),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const site = CLIENT_ASSIGNED_TO_A.sites.find((s) => s.id === where.id);
        return site ?? null;
      }),
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
        ...CLIENT_ASSIGNED_TO_A.sites[0],
        id: where.id,
        ...data,
      })),
    },
    clientUser: {
      count: vi.fn().mockResolvedValue(1),
    },
    clientSession: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    auditLog: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: 'audit-1',
          action: 'client.account.assigned',
          targetType: 'ClientAccount',
          targetId: CLIENT_ASSIGNED_TO_A.id,
          actorEmail: ADMIN.email,
          actor: { id: ADMIN.id, name: ADMIN.name, email: ADMIN.email },
          metadata: { toManagerId: MANAGER_A.id },
          ipAddress: '127.0.0.1',
          createdAt: new Date('2026-11-12T10:00:00Z'),
        },
      ]),
    },
    panelAccessLog: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: 'panel-1',
          siteId: CLIENT_ASSIGNED_TO_A.sites[0]!.id,
          clientUserId: CLIENT_ASSIGNED_TO_A.users[0]!.id,
          actorEmail: CLIENT_ASSIGNED_TO_A.users[0]!.email,
          siteDomain: 'himalayancoffee.com',
          action: 'SESSION_CREATED',
          reason: 'Updating email forwarders',
          detail: null,
          ipAddress: '127.0.0.1',
          createdAt: new Date('2026-11-13T10:00:00Z'),
          clientUser: { id: CLIENT_ASSIGNED_TO_A.users[0]!.id, name: 'Sita Sharma', email: 'owner@himalayancoffee.com' },
        },
      ]),
    },
  };

  const audit = { log: vi.fn().mockResolvedValue(undefined) };
  const secrets = { configured: false };
  const service = new ClientManagerService(prisma as never, audit as never, secrets as never);

  return { service, prisma, audit, accounts };
}

describe('ClientManagerService — server-side role and assignment enforcement', () => {
  it('lists only the clients assigned to the signed-in manager', async () => {
    const { service } = createManagerHarness();

    const listA = await service.listClients(MANAGER_A, { page: 1, pageSize: 20, order: 'asc' });
    expect(listA.items).toHaveLength(1);
    expect(listA.items[0]?.id).toBe(CLIENT_ASSIGNED_TO_A.id);

    const listB = await service.listClients(MANAGER_B, { page: 1, pageSize: 20, order: 'asc' });
    expect(listB.items).toHaveLength(1);
    expect(listB.items[0]?.id).toBe(CLIENT_ASSIGNED_TO_B.id);
  });

  it('allows viewing assigned client details while stripping encrypted secrets and password hashes', async () => {
    const { service } = createManagerHarness();
    const detail = await service.getClient(CLIENT_ASSIGNED_TO_A.id, MANAGER_A);

    expect(detail.id).toBe(CLIENT_ASSIGNED_TO_A.id);
    expect(detail.sites[0]).toMatchObject({ hasStoredPassword: true, primaryDomain: 'himalayancoffee.com' });
    expect(detail.sites[0]).not.toHaveProperty('panelPasswordEncrypted');
    expect(detail.users[0]).toMatchObject({ hasPassword: true, email: 'owner@himalayancoffee.com' });
    expect(detail.users[0]).not.toHaveProperty('passwordHash');
    expect(detail.activities).toHaveLength(2);
  });

  it('blocks a manager from viewing or updating another manager’s client or an unassigned client (403 Forbidden)', async () => {
    const { service } = createManagerHarness();

    // Manager A cannot view Manager B's client or an unassigned client
    await expect(service.getClient(CLIENT_ASSIGNED_TO_B.id, MANAGER_A)).rejects.toThrow(ForbiddenException);
    await expect(service.getClient(UNASSIGNED_CLIENT.id, MANAGER_A)).rejects.toThrow(ForbiddenException);

    // Manager A cannot update Manager B's client or an unassigned client
    await expect(
      service.updateClient(CLIENT_ASSIGNED_TO_B.id, { name: 'Hijacked' }, MANAGER_A, META),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.updateClient(UNASSIGNED_CLIENT.id, { name: 'Hijacked' }, MANAGER_A, META),
    ).rejects.toThrow(ForbiddenException);

    // Manager A cannot add notes or update sites on Manager B's client
    await expect(
      service.addNote(CLIENT_ASSIGNED_TO_B.id, { note: 'Unauthorized note' }, MANAGER_A, META),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.updateSite(
        CLIENT_ASSIGNED_TO_B.id,
        CLIENT_ASSIGNED_TO_A.sites[0]!.id,
        {
          name: 'Site',
          primaryDomain: 'himalayancoffee.com',
          environment: 'PRODUCTION',
          status: 'LIVE',
          panelProvider: 'CPANEL',
          panelUrl: null,
          panelUsername: null,
          notes: null,
        },
        MANAGER_A,
        META,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Manager A cannot query activity log filtered to Manager B's client
    await expect(
      service.listActivity(MANAGER_A, {
        page: 1,
        pageSize: 20,
        order: 'desc',
        type: 'all',
        clientId: CLIENT_ASSIGNED_TO_B.id,
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('throws 404 NotFoundException when the client ID does not exist', async () => {
    const { service } = createManagerHarness();
    await expect(service.getClient('99999999-9999-4999-8999-999999999999', MANAGER_A)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('updates assigned client details, revokes portal sessions on suspension and records an audit log', async () => {
    const { service, prisma, audit } = createManagerHarness();

    const updated = await service.updateClient(
      CLIENT_ASSIGNED_TO_A.id,
      { status: 'SUSPENDED', contactPhone: '+9779811111111' },
      MANAGER_A,
      META,
    );

    expect(updated.status).toBe('SUSPENDED');
    expect(prisma.clientSession.updateMany).toHaveBeenCalledOnce();
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: MANAGER_A,
        action: 'client.account.updated_by_manager',
        targetType: 'ClientAccount',
        targetId: CLIENT_ASSIGNED_TO_A.id,
      }),
    );
  });

  it('appends timestamped notes and logs client.account.note_added', async () => {
    const { service, audit } = createManagerHarness();

    const updated = await service.addNote(
      CLIENT_ASSIGNED_TO_A.id,
      { note: 'Completed quarterly review call with client.' },
      MANAGER_A,
      META,
    );

    expect(updated.notes).toContain('Completed quarterly review call with client.');
    expect(updated.notes).toContain(MANAGER_A.name);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: MANAGER_A,
        action: 'client.account.note_added',
        targetType: 'ClientAccount',
        targetId: CLIENT_ASSIGNED_TO_A.id,
      }),
    );
  });
});

describe('ClientAdminService — assigning managers to clients', () => {
  it('validates that an assigned manager is an active Client Manager and logs the assignment', async () => {
    const prisma = {
      clientAccount: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'new-acc',
          ...data,
          assignedManager: { id: MANAGER_A.id, name: MANAGER_A.name, email: MANAGER_A.email },
        })),
      },
      adminUser: {
        findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
          where.id === MANAGER_A.id ? { id: MANAGER_A.id, name: MANAGER_A.name, email: MANAGER_A.email } : null,
        ),
      },
    };
    const audit = { log: vi.fn().mockResolvedValue(undefined) };
    const service = new ClientAdminService(
      prisma as never,
      audit as never,
      {} as never,
      {} as never,
      {} as never,
      { configured: false } as never,
    );

    // Valid manager succeeds and logs both creation and assignment
    const created = await service.createAccount(
      {
        name: 'Assigned Co',
        slug: 'assigned-co',
        contactEmail: null,
        contactPhone: null,
        status: 'ACTIVE',
        notes: null,
        assignedManagerId: MANAGER_A.id,
      },
      ADMIN,
      META,
    );
    expect(created.assignedManagerId).toBe(MANAGER_A.id);
    expect(audit.log).toHaveBeenCalledTimes(2);

    // Non-manager user is rejected with INVALID_MANAGER
    await expect(
      service.createAccount(
        {
          name: 'Bad Assign Co',
          slug: 'bad-assign-co',
          contactEmail: null,
          contactPhone: null,
          status: 'ACTIVE',
          notes: null,
          assignedManagerId: '00000000-0000-4000-8000-000000000000',
        },
        ADMIN,
        META,
      ),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('PermissionsGuard — role access matrix for Client Manager vs Admin controllers', () => {
  const guard = new PermissionsGuard(new Reflector());

  function ctxFor(
    cls: new (...args: never[]) => unknown,
    handlerName: string,
    role: RoleKey | 'UNAUTHENTICATED',
  ) {
    const handler = (cls.prototype as Record<string, (...args: unknown[]) => unknown>)[handlerName]!;
    const user =
      role === 'UNAUTHENTICATED'
        ? undefined
        : {
            id: 'u-1',
            email: `${role.toLowerCase()}@asva.com`,
            name: role,
            sessionId: 's-1',
            roles: [{ key: role, name: DEFAULT_ROLES[role].name }],
            permissions: DEFAULT_ROLES[role].permissions,
          };
    return {
      getHandler: () => handler,
      getClass: () => cls,
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    } as never;
  }

  it.each(['dashboard', 'listClients', 'getClient', 'updateClient', 'addNote', 'updateSite', 'activity'])(
    'allows only CLIENT_MANAGER on ClientManagerController.%s — Administrators included in the denials',
    (method) => {
      expect(guard.canActivate(ctxFor(ClientManagerController, method, 'CLIENT_MANAGER'))).toBe(true);

      // The two portals are separate accounts: an Admin CMS role, Administrator included, has no
      // access to the Client Manager portal's endpoints.
      for (const deniedRole of ['ADMINISTRATOR', 'EDITOR', 'SALES_MANAGER', 'HR_MANAGER', 'CLIENT_SUCCESS'] as RoleKey[]) {
        expect(() => guard.canActivate(ctxFor(ClientManagerController, method, deniedRole))).toThrow(
          ForbiddenException,
        );
      }
      expect(() => guard.canActivate(ctxFor(ClientManagerController, method, 'UNAUTHENTICATED'))).toThrow(
        UnauthorizedException,
      );
    },
  );

  it.each(['list', 'managers', 'get', 'create', 'update', 'remove', 'invite', 'createSite', 'setSecrets'])(
    'blocks CLIENT_MANAGER from Admin Client endpoints (ClientAdminController.%s)',
    (method) => {
      expect(() => guard.canActivate(ctxFor(ClientAdminController, method, 'CLIENT_MANAGER'))).toThrow(
        ForbiddenException,
      );
      expect(guard.canActivate(ctxFor(ClientAdminController, method, 'ADMINISTRATOR'))).toBe(true);
    },
  );

  it.each(['list', 'get', 'create', 'update', 'sendAccessLink', 'unlock'])(
    'blocks CLIENT_MANAGER from Admin Users endpoints (UsersController.%s)',
    (method) => {
      expect(() => guard.canActivate(ctxFor(UsersController, method, 'CLIENT_MANAGER'))).toThrow(
        ForbiddenException,
      );
      expect(guard.canActivate(ctxFor(UsersController, method, 'ADMINISTRATOR'))).toBe(true);
    },
  );
});


import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type {
  ClientAccountQuery,
  ClientManagerAccountUpdateValues,
  ClientManagerActivityQuery,
  ClientManagerNoteValues,
  ClientSiteValues,
} from '@asva/shared';
import { AuditService } from '../audit/audit.service.js';
import { pageArgs, paginate, searchFilter } from '../common/http.js';
import type { Principal, RequestMeta } from '../common/types.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SecretBox } from './secret-box.js';

const siteSelect = {
  id: true,
  accountId: true,
  name: true,
  primaryDomain: true,
  environment: true,
  status: true,
  panelProvider: true,
  panelUrl: true,
  panelUsername: true,
  whmHost: true,
  whmUsername: true,
  notes: true,
  secretsUpdatedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const siteSelectInternal = { ...siteSelect, panelPasswordEncrypted: true, whmApiTokenEncrypted: true } as const;

const userSelect = {
  id: true,
  accountId: true,
  email: true,
  name: true,
  role: true,
  isActive: true,
  emailVerifiedAt: true,
  lastLoginAt: true,
  lockedUntil: true,
  passwordHash: true,
  createdAt: true,
  siteAccess: { select: { siteId: true, capabilities: true } },
} as const;

type SiteRow = {
  panelPasswordEncrypted: string | null;
  whmApiTokenEncrypted: string | null;
  panelProvider: string;
  whmHost: string | null;
  whmUsername: string | null;
  panelUsername: string | null;
};

type UserRow = { passwordHash: string | null } & Record<string, unknown>;

function toUserDto({ passwordHash, ...rest }: UserRow) {
  return { ...rest, hasPassword: Boolean(passwordHash) };
}

export interface ManagerActivityEntry {
  id: string;
  kind: 'audit' | 'panel';
  action: string;
  actorName: string | null;
  actorEmail: string | null;
  targetType: string | null;
  targetId: string | null;
  client: { id: string; name: string; slug: string } | null;
  siteDomain: string | null;
  summary: string;
  metadata: Record<string, unknown> | null;
  ipAddress: string | null;
  createdAt: Date;
}

const ACTION_SUMMARIES: Record<string, string> = {
  'client.account.created': 'Client account created',
  'client.account.converted_from_inquiry': 'Client converted from won project inquiry',
  'client.account.assigned': 'Client manager assignment updated',
  'client.account.updated': 'Client account updated by admin',
  'client.account.updated_by_manager': 'Client account details updated',
  'client.account.note_added': 'Manager note added',
  'client.site.created': 'Website added to account',
  'client.site.updated': 'Website updated by admin',
  'client.site.updated_by_manager': 'Website details updated',
  'client.site.secrets_updated': 'Hosting panel credentials updated',
  'client.site.deleted': 'Website removed',
  'client.user.invited': 'Client portal user invited',
  'client.user.updated': 'Client portal user updated',
  'client.user.deleted': 'Client portal user removed',
  'client.user.link_resent': 'Client access link resent',
  'client.site_access.granted': 'Website access updated for portal user',
  'client.site_access.revoked': 'Website access revoked for portal user',
  SESSION_CREATED: 'Client opened hosting control panel',
  SESSION_FAILED: 'Hosting control panel session failed',
  CREDENTIALS_REVEALED: 'Client revealed stored hosting credentials',
};

/**
 * Server-enforced operations for the Client Manager portal.
 *
 * Every query and mutation is scoped to `assignedManagerId === manager.id`. Attempting to read or
 * modify an unassigned client or a client assigned to another manager throws `403 Forbidden`.
 */
@Injectable()
export class ClientManagerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly secrets: SecretBox,
  ) {}

  /**
   * Verifies that the client exists and is assigned to this manager.
   * Distinguishes 404 (unknown client) from 403 (assigned to someone else or unassigned).
   */
  private async assertAssignedClient(clientId: string, managerId: string) {
    const account = await this.prisma.clientAccount.findUnique({
      where: { id: clientId },
    });
    if (!account) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Client account not found.' });
    }
    if (account.assignedManagerId !== managerId) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'You do not have permission to view or manage this client account.',
      });
    }
    return account;
  }

  // ---------------------------------------------------------------- dashboard

  async getDashboard(manager: Principal) {
    const [clientStatusGroups, siteStatusGroups, totalPortalUsers, recentClients, activityPage] = await Promise.all([
      this.prisma.clientAccount.groupBy({
        by: ['status'],
        where: { assignedManagerId: manager.id },
        _count: { _all: true },
      }),
      this.prisma.clientSite.groupBy({
        by: ['status'],
        where: { account: { assignedManagerId: manager.id } },
        _count: { _all: true },
      }),
      this.prisma.clientUser.count({
        where: { account: { assignedManagerId: manager.id }, isActive: true },
      }),
      this.prisma.clientAccount.findMany({
        where: { assignedManagerId: manager.id },
        orderBy: { updatedAt: 'desc' },
        take: 6,
        include: {
          _count: { select: { sites: true, users: true } },
          sites: { select: { id: true, name: true, primaryDomain: true, status: true }, orderBy: { name: 'asc' }, take: 3 },
        },
      }),
      this.listActivity(manager, { page: 1, pageSize: 10, order: 'desc', type: 'all' }),
    ]);

    const clientsByStatus = Object.fromEntries(clientStatusGroups.map((g) => [g.status, g._count._all])) as Record<string, number>;
    const sitesByStatus = Object.fromEntries(siteStatusGroups.map((g) => [g.status, g._count._all])) as Record<string, number>;
    const totalClients = Object.values(clientsByStatus).reduce((sum, n) => sum + n, 0);
    const totalSites = Object.values(sitesByStatus).reduce((sum, n) => sum + n, 0);

    return {
      generatedAt: new Date().toISOString(),
      summary: {
        totalClients,
        activeClients: clientsByStatus.ACTIVE ?? 0,
        suspendedClients: clientsByStatus.SUSPENDED ?? 0,
        archivedClients: clientsByStatus.ARCHIVED ?? 0,
        totalSites,
        liveSites: sitesByStatus.LIVE ?? 0,
        buildingSites: sitesByStatus.BUILDING ?? 0,
        totalPortalUsers,
      },
      clientsByStatus,
      sitesByStatus,
      recentClients,
      recentActivity: activityPage.items,
    };
  }

  // ---------------------------------------------------------------- clients list & detail

  async listClients(manager: Principal, query: ClientAccountQuery) {
    const where = {
      assignedManagerId: manager.id,
      ...(query.status ? { status: query.status } : {}),
      ...searchFilter(query.q, ['name', 'slug', 'contactEmail', 'contactPhone']),
    };

    const [items, total, counts] = await Promise.all([
      this.prisma.clientAccount.findMany({
        where,
        orderBy: query.sort === 'updatedAt' ? { updatedAt: query.order } : { name: 'asc' },
        ...pageArgs(query),
        include: {
          _count: { select: { users: true, sites: true } },
          sites: { select: { id: true, name: true, primaryDomain: true, status: true }, orderBy: { name: 'asc' } },
        },
      }),
      this.prisma.clientAccount.count({ where }),
      this.prisma.clientAccount.groupBy({
        by: ['status'],
        where: { assignedManagerId: manager.id },
        _count: { _all: true },
      }),
    ]);

    const page = paginate(items, total, query.page, query.pageSize);
    return Object.assign(page, {
      meta: {
        ...page.meta,
        statusCounts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
      },
    });
  }

  async getClient(clientId: string, manager: Principal) {
    await this.assertAssignedClient(clientId, manager.id);
    const account = await this.prisma.clientAccount.findUniqueOrThrow({
      where: { id: clientId },
      include: {
        assignedManager: { select: { id: true, name: true, email: true } },
        sites: { select: siteSelectInternal, orderBy: { name: 'asc' } },
        users: { select: userSelect, orderBy: { createdAt: 'asc' } },
      },
    });
    const activity = await this.listActivity(manager, {
      page: 1,
      pageSize: 30,
      order: 'desc',
      type: 'all',
      clientId,
    });

    return {
      ...account,
      users: account.users.map(toUserDto),
      sites: account.sites.map((s) => this.toSiteDto(s)),
      activities: activity.items,
    };
  }

  async updateClient(clientId: string, body: ClientManagerAccountUpdateValues, manager: Principal, meta: RequestMeta) {
    const existing = await this.assertAssignedClient(clientId, manager.id);

    const updated = await this.prisma.clientAccount.update({
      where: { id: clientId },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.contactEmail !== undefined ? { contactEmail: body.contactEmail } : {}),
        ...(body.contactPhone !== undefined ? { contactPhone: body.contactPhone } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
      },
    });

    if (body.status && body.status !== 'ACTIVE' && existing.status === 'ACTIVE') {
      await this.prisma.clientSession.updateMany({
        where: { clientUser: { accountId: clientId }, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: `account-${body.status.toLowerCase()}` },
      });
    }

    const changedFields = Object.keys(body).filter((k) => body[k as keyof ClientManagerAccountUpdateValues] !== undefined);
    await this.audit.log({
      actor: manager,
      action: 'client.account.updated_by_manager',
      targetType: 'ClientAccount',
      targetId: clientId,
      metadata: {
        name: updated.name,
        status: updated.status,
        previousStatus: existing.status,
        fields: changedFields,
      },
      meta,
    });

    return this.getClient(clientId, manager);
  }

  async addNote(clientId: string, body: ClientManagerNoteValues, manager: Principal, meta: RequestMeta) {
    const existing = await this.assertAssignedClient(clientId, manager.id);
    const stamp = `[${new Date().toISOString().slice(0, 16).replace('T', ' ')} — ${manager.name}]`;
    const nextNotes = existing.notes ? `${existing.notes}\n\n${stamp}\n${body.note}` : `${stamp}\n${body.note}`;

    await this.prisma.clientAccount.update({
      where: { id: clientId },
      data: { notes: nextNotes },
    });

    await this.audit.log({
      actor: manager,
      action: 'client.account.note_added',
      targetType: 'ClientAccount',
      targetId: clientId,
      metadata: { name: existing.name, note: body.note },
      meta,
    });

    return this.getClient(clientId, manager);
  }

  async updateSite(clientId: string, siteId: string, body: ClientSiteValues, manager: Principal, meta: RequestMeta) {
    const account = await this.assertAssignedClient(clientId, manager.id);
    const existing = await this.prisma.clientSite.findUnique({
      where: { id: siteId },
      select: { id: true, accountId: true, primaryDomain: true, status: true },
    });
    if (!existing || existing.accountId !== clientId) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Website not found on this client account.' });
    }

    if (body.primaryDomain !== existing.primaryDomain) {
      const clash = await this.prisma.clientSite.findFirst({
        where: { accountId: clientId, primaryDomain: body.primaryDomain, NOT: { id: siteId } },
        select: { id: true },
      });
      if (clash) {
        throw new ConflictException({
          code: 'DOMAIN_IN_USE',
          message: 'That domain is already on this account.',
          details: [{ path: 'primaryDomain', message: 'Already added' }],
        });
      }
    }

    const site = await this.prisma.clientSite.update({
      where: { id: siteId },
      data: body,
      select: siteSelectInternal,
    });

    await this.audit.log({
      actor: manager,
      action: 'client.site.updated_by_manager',
      targetType: 'ClientSite',
      targetId: siteId,
      metadata: { accountId: clientId, accountName: account.name, domain: site.primaryDomain, status: site.status },
      meta,
    });

    return this.toSiteDto(site);
  }

  // ---------------------------------------------------------------- activity log

  async listActivity(manager: Principal, query: ClientManagerActivityQuery) {
    if (query.clientId) {
      await this.assertAssignedClient(query.clientId, manager.id);
    }

    const assignedAccounts = await this.prisma.clientAccount.findMany({
      where: {
        assignedManagerId: manager.id,
        ...(query.clientId ? { id: query.clientId } : {}),
      },
      select: {
        id: true,
        name: true,
        slug: true,
        sites: { select: { id: true, primaryDomain: true } },
        users: { select: { id: true, email: true } },
      },
    });

    if (assignedAccounts.length === 0) {
      return paginate<ManagerActivityEntry>([], 0, query.page, query.pageSize);
    }

    const accountMap = new Map(assignedAccounts.map((a) => [a.id, { id: a.id, name: a.name, slug: a.slug }]));
    const siteToAccount = new Map<string, { account: { id: string; name: string; slug: string }; domain: string }>();
    const userToAccount = new Map<string, { id: string; name: string; slug: string }>();

    for (const acc of assignedAccounts) {
      const ref = { id: acc.id, name: acc.name, slug: acc.slug };
      for (const s of acc.sites) siteToAccount.set(s.id, { account: ref, domain: s.primaryDomain });
      for (const u of acc.users) userToAccount.set(u.id, ref);
    }

    const accountIds = [...accountMap.keys()];
    const siteIds = [...siteToAccount.keys()];
    const userIds = [...userToAccount.keys()];

    const dateFilter =
      query.from || query.to
        ? {
            ...(query.from ? { gte: new Date(query.from) } : {}),
            ...(query.to ? { lt: new Date(new Date(query.to).getTime() + 86_400_000) } : {}),
          }
        : undefined;

    const targetConditions: { targetType: string; targetId: { in: string[] } }[] = [
      { targetType: 'ClientAccount', targetId: { in: accountIds } },
    ];
    if (siteIds.length > 0) targetConditions.push({ targetType: 'ClientSite', targetId: { in: siteIds } });
    if (userIds.length > 0) targetConditions.push({ targetType: 'ClientUser', targetId: { in: userIds } });

    const [auditRows, panelRows] = await Promise.all([
      query.type === 'panel'
        ? Promise.resolve([])
        : this.prisma.auditLog.findMany({
            where: {
              OR: targetConditions,
              ...(dateFilter ? { createdAt: dateFilter } : {}),
            },
            orderBy: { createdAt: 'desc' },
            take: 500,
            include: { actor: { select: { id: true, name: true, email: true } } },
          }),
      query.type === 'audit' || siteIds.length === 0
        ? Promise.resolve([])
        : this.prisma.panelAccessLog.findMany({
            where: {
              siteId: { in: siteIds },
              ...(dateFilter ? { createdAt: dateFilter } : {}),
            },
            orderBy: { createdAt: 'desc' },
            take: 500,
            include: { clientUser: { select: { id: true, name: true, email: true } } },
          }),
    ]);

    const entries: ManagerActivityEntry[] = [
      ...auditRows.map((row): ManagerActivityEntry => {
        let client: { id: string; name: string; slug: string } | null = null;
        let siteDomain: string | null = null;
        if (row.targetType === 'ClientAccount' && row.targetId) {
          client = accountMap.get(row.targetId) ?? null;
        } else if (row.targetType === 'ClientSite' && row.targetId) {
          const info = siteToAccount.get(row.targetId);
          client = info?.account ?? null;
          siteDomain = info?.domain ?? null;
        } else if (row.targetType === 'ClientUser' && row.targetId) {
          client = userToAccount.get(row.targetId) ?? null;
        }
        const meta = (row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
          ? (row.metadata as Record<string, unknown>)
          : null);
        if (!siteDomain && typeof meta?.domain === 'string') siteDomain = meta.domain;

        return {
          id: `audit-${row.id}`,
          kind: 'audit',
          action: row.action,
          actorName: row.actor?.name ?? null,
          actorEmail: row.actor?.email ?? row.actorEmail ?? null,
          targetType: row.targetType,
          targetId: row.targetId,
          client,
          siteDomain,
          summary: ACTION_SUMMARIES[row.action] ?? row.action,
          metadata: meta,
          ipAddress: row.ipAddress,
          createdAt: row.createdAt,
        };
      }),
      ...panelRows.map((row): ManagerActivityEntry => {
        const info = row.siteId ? siteToAccount.get(row.siteId) : undefined;
        return {
          id: `panel-${row.id}`,
          kind: 'panel',
          action: row.action,
          actorName: row.clientUser?.name ?? null,
          actorEmail: row.clientUser?.email ?? row.actorEmail ?? null,
          targetType: 'ClientSite',
          targetId: row.siteId,
          client: info?.account ?? null,
          siteDomain: row.siteDomain ?? info?.domain ?? null,
          summary: ACTION_SUMMARIES[row.action] ?? row.action,
          metadata: row.reason || row.detail ? { reason: row.reason, detail: row.detail } : null,
          ipAddress: row.ipAddress,
          createdAt: row.createdAt,
        };
      }),
    ];

    const q = query.q?.trim().toLowerCase();
    const filtered = q
      ? entries.filter(
          (e) =>
            e.action.toLowerCase().includes(q) ||
            e.summary.toLowerCase().includes(q) ||
            (e.actorEmail && e.actorEmail.toLowerCase().includes(q)) ||
            (e.actorName && e.actorName.toLowerCase().includes(q)) ||
            (e.client?.name && e.client.name.toLowerCase().includes(q)) ||
            (e.siteDomain && e.siteDomain.toLowerCase().includes(q)),
        )
      : entries;

    filtered.sort((a, b) =>
      query.order === 'asc' ? a.createdAt.getTime() - b.createdAt.getTime() : b.createdAt.getTime() - a.createdAt.getTime(),
    );

    const start = (query.page - 1) * query.pageSize;
    const paged = filtered.slice(start, start + query.pageSize);
    return paginate(paged, filtered.length, query.page, query.pageSize);
  }

  private toSiteDto<T extends SiteRow>(site: T) {
    const { panelPasswordEncrypted, whmApiTokenEncrypted, ...rest } = site;
    return {
      ...rest,
      hasStoredPassword: Boolean(panelPasswordEncrypted),
      hasWhmApiToken: Boolean(whmApiTokenEncrypted),
      panelSsoReady:
        site.panelProvider === 'CPANEL' &&
        Boolean(site.whmHost && site.whmUsername && site.panelUsername && whmApiTokenEncrypted) &&
        this.secrets.configured,
    };
  }
}

import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  CLIENT_ROLES,
  PERMISSIONS,
  type ClientAccountQuery,
  type ClientAccountValues,
  type ClientSiteAccessValues,
  type ClientSiteValues,
  type ClientSiteSecretsValues,
  type ClientUserInviteValues,
  type InquiryConversionValues,
  type ClientUserUpdateValues,
  type ListQuery,
} from '@asva/shared';
import { AuditService } from '../audit/audit.service.js';
import { pageArgs, paginate, searchFilter } from '../common/http.js';
import type { Principal, RequestMeta } from '../common/types.js';
import { EmailService } from '../email/email.service.js';
import { NotificationsService } from '../email/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ClientAuthService } from './client-auth.service.js';
import { MissingEncryptionKeyError, SecretBox, secretAad } from './secret-box.js';

/** Never selects a `*Encrypted` column: stored secrets are write-only through the API. */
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

/**
 * Adds the ciphertext columns so readiness flags can be computed. `toSiteDto` strips them again:
 * nothing that leaves this service ever carries a ciphertext.
 */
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

type SiteRow = { panelPasswordEncrypted: string | null; whmApiTokenEncrypted: string | null; panelProvider: string; whmHost: string | null; whmUsername: string | null; panelUsername: string | null };

type UserRow = { passwordHash: string | null } & Record<string, unknown>;

function toUserDto({ passwordHash, ...rest }: UserRow) {
  return { ...rest, hasPassword: Boolean(passwordHash) };
}

@Injectable()
export class ClientAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly clientAuth: ClientAuthService,
    private readonly notifications: NotificationsService,
    private readonly email: EmailService,
    private readonly secrets: SecretBox,
  ) {}

  // ---------------------------------------------------------------- accounts

  async listAssignableManagers() {
    return this.prisma.adminUser.findMany({
      where: {
        isActive: true,
        roles: {
          some: {
            role: {
              OR: [
                { key: 'CLIENT_MANAGER' },
                { permissions: { some: { permission: { key: PERMISSIONS.ASSIGNED_CLIENTS_MANAGE } } } },
              ],
            },
          },
        },
      },
      select: { id: true, name: true, email: true },
      orderBy: { name: 'asc' },
    });
  }

  private async assertValidManager(managerId: string | null | undefined) {
    if (!managerId) return null;
    const manager = await this.prisma.adminUser.findFirst({
      where: {
        id: managerId,
        isActive: true,
        roles: {
          some: {
            role: {
              OR: [
                { key: 'CLIENT_MANAGER' },
                { permissions: { some: { permission: { key: PERMISSIONS.ASSIGNED_CLIENTS_MANAGE } } } },
              ],
            },
          },
        },
      },
      select: { id: true, name: true, email: true },
    });
    if (!manager) {
      throw new BadRequestException({
        code: 'INVALID_MANAGER',
        message: 'Clients can only be assigned to active users with the Client Manager role.',
        details: [{ path: 'assignedManagerId', message: 'Select an active Client Manager' }],
      });
    }
    return manager;
  }

  async listAccounts(query: ClientAccountQuery) {
    const where = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.assignedManagerId === 'unassigned'
        ? { assignedManagerId: null }
        : query.assignedManagerId
          ? { assignedManagerId: query.assignedManagerId }
          : {}),
      ...searchFilter(query.q, ['name', 'slug', 'contactEmail']),
    };
    const [items, total] = await Promise.all([
      this.prisma.clientAccount.findMany({
        where,
        orderBy: { name: 'asc' },
        ...pageArgs(query),
        include: {
          assignedManager: { select: { id: true, name: true, email: true } },
          _count: { select: { users: true, sites: true } },
        },
      }),
      this.prisma.clientAccount.count({ where }),
    ]);
    return paginate(items, total, query.page, query.pageSize);
  }

  async getAccount(id: string) {
    const account = await this.prisma.clientAccount.findUnique({
      where: { id },
      include: {
        assignedManager: { select: { id: true, name: true, email: true } },
        sites: { select: siteSelectInternal, orderBy: { name: 'asc' } },
        users: { select: userSelect, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!account) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Client account not found.' });
    return {
      ...account,
      users: account.users.map(toUserDto),
      sites: account.sites.map((s) => this.toSiteDto(s)),
      secretsConfigured: this.secrets.configured,
    };
  }

  async createAccount(body: ClientAccountValues, actor: Principal, meta: RequestMeta) {
    await this.assertSlugFree(body.slug);
    const manager = await this.assertValidManager(body.assignedManagerId);
    const account = await this.prisma.clientAccount.create({
      data: body,
      include: { assignedManager: { select: { id: true, name: true, email: true } } },
    });
    await this.audit.log({
      actor,
      action: 'client.account.created',
      targetType: 'ClientAccount',
      targetId: account.id,
      metadata: { name: account.name, assignedManagerId: manager?.id ?? null, assignedManagerName: manager?.name ?? null },
      meta,
    });
    if (manager) {
      await this.audit.log({
        actor,
        action: 'client.account.assigned',
        targetType: 'ClientAccount',
        targetId: account.id,
        metadata: { name: account.name, fromManagerId: null, toManagerId: manager.id, toManagerName: manager.name },
        meta,
      });
    }
    return account;
  }

  async updateAccount(id: string, body: ClientAccountValues, actor: Principal, meta: RequestMeta) {
    const existing = await this.prisma.clientAccount.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Client account not found.' });
    if (body.slug !== existing.slug) await this.assertSlugFree(body.slug);
    const manager = body.assignedManagerId !== undefined ? await this.assertValidManager(body.assignedManagerId) : null;

    const account = await this.prisma.clientAccount.update({
      where: { id },
      data: body,
      include: { assignedManager: { select: { id: true, name: true, email: true } } },
    });
    // Suspending or archiving an account must take effect immediately, not at token expiry.
    if (body.status !== 'ACTIVE' && existing.status === 'ACTIVE') {
      await this.prisma.clientSession.updateMany({
        where: { clientUser: { accountId: id }, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: `account-${body.status.toLowerCase()}` },
      });
    }
    await this.audit.log({ actor, action: 'client.account.updated', targetType: 'ClientAccount', targetId: id, metadata: { status: body.status }, meta });
    if (body.assignedManagerId !== undefined && body.assignedManagerId !== existing.assignedManagerId) {
      await this.audit.log({
        actor,
        action: 'client.account.assigned',
        targetType: 'ClientAccount',
        targetId: id,
        metadata: {
          name: account.name,
          fromManagerId: existing.assignedManagerId,
          toManagerId: body.assignedManagerId,
          toManagerName: manager?.name ?? null,
        },
        meta,
      });
    }
    return account;
  }

  async removeAccount(id: string, actor: Principal, meta: RequestMeta) {
    const account = await this.prisma.clientAccount.findUnique({ where: { id }, include: { _count: { select: { sites: true, users: true } } } });
    if (!account) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Client account not found.' });
    // Deleting cascades to users, sites and their stored secrets; archiving is the reversible path.
    await this.prisma.clientAccount.delete({ where: { id } });
    await this.audit.log({
      actor,
      action: 'client.account.deleted',
      targetType: 'ClientAccount',
      targetId: id,
      metadata: { name: account.name, sites: account._count.sites, users: account._count.users },
      meta,
    });
  }

  /**
   * Turns a won project inquiry into a working portal client in one transaction: the account, its
   * first website, and an OWNER login. This is the handoff from the sales pipeline to the portal.
   *
   * The account, site and user are created together or not at all, so a failure halfway cannot
   * leave a client account with no website or a website nobody can reach. The invitation email is
   * sent only *after* the transaction commits — enqueuing inside it could promise a login for a
   * client that was then rolled back.
   */
  async convertInquiry(inquiryId: string, body: InquiryConversionValues, actor: Principal, meta: RequestMeta) {
    const inquiry = await this.prisma.projectInquiry.findUnique({
      where: { id: inquiryId },
      select: { id: true, status: true, fullName: true, email: true, phone: true, companyName: true, clientAccount: { select: { id: true, name: true } } },
    });
    if (!inquiry) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Project inquiry not found.' });

    // Guard the funnel: only a won lead becomes a client, and only once.
    if (inquiry.clientAccount) {
      throw new ConflictException({
        code: 'ALREADY_CONVERTED',
        message: `This inquiry has already been converted into the client "${inquiry.clientAccount.name}".`,
        details: [{ path: 'inquiryId', message: 'Already converted' }],
      });
    }
    if (inquiry.status !== 'WON') {
      throw new BadRequestException({
        code: 'INQUIRY_NOT_WON',
        message: 'Mark the inquiry as Won before converting it into a client.',
        details: [{ path: 'status', message: `Current status is ${inquiry.status}` }],
      });
    }

    // Check both uniqueness rules up front so the form can show a field error instead of a 500.
    await this.assertSlugFree(body.slug);
    const manager = await this.assertValidManager(body.assignedManagerId);
    const emailClash = await this.prisma.clientUser.findUnique({ where: { email: body.ownerEmail }, select: { id: true } });
    if (emailClash) {
      throw new ConflictException({
        code: 'EMAIL_IN_USE',
        message: 'A client portal user with that email already exists.',
        details: [{ path: 'ownerEmail', message: 'Already in use' }],
      });
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const account = await tx.clientAccount.create({
        data: {
          name: body.accountName,
          slug: body.slug,
          contactEmail: inquiry.email,
          contactPhone: inquiry.phone,
          inquiryId: inquiry.id,
          assignedManagerId: manager?.id ?? null,
          notes: `Converted from project inquiry on ${new Date().toISOString().slice(0, 10)} by ${actor.name}.`,
        },
      });
      const site = await tx.clientSite.create({
        data: {
          accountId: account.id,
          name: body.siteName,
          primaryDomain: body.primaryDomain,
          environment: body.environment,
          status: body.siteStatus,
        },
        select: siteSelectInternal,
      });
      const user = await tx.clientUser.create({
        // OWNER by design: the first login must be able to invite the client's colleagues.
        data: { accountId: account.id, email: body.ownerEmail, name: body.ownerName, role: 'OWNER' },
        select: userSelect,
      });
      // Record the conversion on the lead's own timeline, so the sales history stays complete.
      await tx.inquiryActivity.create({
        data: { inquiryId: inquiry.id, actorId: actor.id, type: 'CONVERTED', toValue: account.name },
      });
      return { account, site, user };
    });

    // --- past the point of no return: the client exists, so a mail failure must not undo it ---
    let invitationLink: string | undefined;
    if (!body.skipInvitation) {
      const link = await this.clientAuth.createInvitationLink(created.user.id);
      await this.notifications.clientInvitation({ email: created.user.email, name: created.user.name }, created.account.name, link, actor.name);
      // Returned only when email is not configured, matching inviteUser.
      invitationLink = this.email.configured ? undefined : link;
    } else {
      // No email wanted, so the admin needs the link itself to pass on.
      invitationLink = await this.clientAuth.createInvitationLink(created.user.id);
    }

    await this.audit.log({
      actor,
      action: 'client.account.converted_from_inquiry',
      targetType: 'ClientAccount',
      targetId: created.account.id,
      metadata: { inquiryId: inquiry.id, domain: created.site.primaryDomain, ownerEmail: created.user.email, invited: !body.skipInvitation },
      meta,
    });

    return {
      account: created.account,
      site: this.toSiteDto(created.site),
      owner: toUserDto(created.user),
      invitationLink,
    };
  }
  // ---------------------------------------------------------------- portal users

  async inviteUser(accountId: string, body: ClientUserInviteValues, actor: Principal, meta: RequestMeta) {
    const account = await this.prisma.clientAccount.findUnique({ where: { id: accountId } });
    if (!account) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Client account not found.' });
    if (account.status !== 'ACTIVE') throw new BadRequestException({ code: 'ACCOUNT_INACTIVE', message: 'Reactivate the account before inviting users.' });

    // One portal login per email address, across every client account.
    const clash = await this.prisma.clientUser.findUnique({ where: { email: body.email }, select: { id: true } });
    if (clash) throw new ConflictException({ code: 'EMAIL_IN_USE', message: 'A client portal user with that email already exists.', details: [{ path: 'email', message: 'Already in use' }] });

    const user = await this.prisma.clientUser.create({ data: { ...body, accountId }, select: userSelect });
    const link = await this.clientAuth.createInvitationLink(user.id);
    await this.notifications.clientInvitation({ email: user.email, name: user.name }, account.name, link, actor.name);
    await this.audit.log({ actor, action: 'client.user.invited', targetType: 'ClientUser', targetId: user.id, metadata: { accountId, role: body.role }, meta });
    // The link is returned so an admin can pass it on directly when email is not configured.
    return { ...toUserDto(user), invitationLink: this.email.configured ? undefined : link };
  }

  async updateUser(id: string, body: ClientUserUpdateValues, actor: Principal, meta: RequestMeta) {
    const existing = await this.prisma.clientUser.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Client portal user not found.' });

    const user = await this.prisma.clientUser.update({ where: { id }, data: body, select: userSelect });
    // Deactivating or demoting changes what the session is allowed to do, so end the session.
    if ((body.isActive === false && existing.isActive) || (body.role && body.role !== existing.role)) {
      await this.prisma.clientSession.updateMany({ where: { clientUserId: id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'access-changed' } });
    }
    await this.audit.log({ actor, action: 'client.user.updated', targetType: 'ClientUser', targetId: id, metadata: { ...body }, meta });
    return toUserDto(user);
  }

  async removeUser(id: string, actor: Principal, meta: RequestMeta) {
    const user = await this.prisma.clientUser.findUnique({ where: { id } });
    if (!user) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Client portal user not found.' });
    await this.prisma.clientUser.delete({ where: { id } });
    await this.audit.log({ actor, action: 'client.user.deleted', targetType: 'ClientUser', targetId: id, metadata: { email: user.email, accountId: user.accountId }, meta });
  }

  /** Sends a fresh invitation or reset link, e.g. when the first one expired. */
  async resendInvite(id: string, actor: Principal, meta: RequestMeta) {
    const user = await this.prisma.clientUser.findUnique({ where: { id }, include: { account: true } });
    if (!user) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Client portal user not found.' });
    const link = user.passwordHash ? await this.clientAuth.createResetLink(user.id) : await this.clientAuth.createInvitationLink(user.id);
    if (user.passwordHash) await this.notifications.clientPasswordReset(user, link);
    else await this.notifications.clientInvitation(user, user.account.name, link, actor.name);
    await this.audit.log({ actor, action: 'client.user.link_resent', targetType: 'ClientUser', targetId: id, metadata: { kind: user.passwordHash ? 'reset' : 'invitation' }, meta });
    return { message: 'A new link has been emailed.', link: this.email.configured ? undefined : link };
  }

  /** Grants (or re-scopes) one site for one portal user. */
  async setSiteAccess(userId: string, body: ClientSiteAccessValues, actor: Principal, meta: RequestMeta) {
    const user = await this.prisma.clientUser.findUnique({ where: { id: userId }, select: { id: true, accountId: true, role: true } });
    if (!user) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Client portal user not found.' });
    const site = await this.prisma.clientSite.findFirst({ where: { id: body.siteId, accountId: user.accountId }, select: { id: true } });
    if (!site) throw new BadRequestException({ code: 'SITE_NOT_ON_ACCOUNT', message: 'That website belongs to a different client account.' });

    // A grant can only narrow the role, so reject capabilities the role never had.
    const allowed = CLIENT_ROLES[user.role].capabilities as readonly string[];
    const invalid = body.capabilities.filter((c) => !allowed.includes(c));
    if (invalid.length) {
      throw new BadRequestException({
        code: 'CAPABILITY_NOT_IN_ROLE',
        message: `The ${CLIENT_ROLES[user.role].name} role does not include: ${invalid.join(', ')}.`,
        details: invalid.map((c) => ({ path: 'capabilities', message: `${c} is not part of this role` })),
      });
    }

    const access = await this.prisma.clientSiteAccess.upsert({
      where: { clientUserId_siteId: { clientUserId: userId, siteId: body.siteId } },
      create: { clientUserId: userId, siteId: body.siteId, capabilities: body.capabilities },
      update: { capabilities: body.capabilities },
    });
    await this.audit.log({ actor, action: 'client.site_access.granted', targetType: 'ClientUser', targetId: userId, metadata: { siteId: body.siteId, capabilities: body.capabilities }, meta });
    return access;
  }

  async revokeSiteAccess(userId: string, siteId: string, actor: Principal, meta: RequestMeta) {
    await this.prisma.clientSiteAccess.deleteMany({ where: { clientUserId: userId, siteId } });
    await this.audit.log({ actor, action: 'client.site_access.revoked', targetType: 'ClientUser', targetId: userId, metadata: { siteId }, meta });
  }

  // ---------------------------------------------------------------- sites

  async createSite(accountId: string, body: ClientSiteValues, actor: Principal, meta: RequestMeta) {
    const account = await this.prisma.clientAccount.findUnique({ where: { id: accountId }, select: { id: true } });
    if (!account) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Client account not found.' });
    const clash = await this.prisma.clientSite.findFirst({ where: { accountId, primaryDomain: body.primaryDomain }, select: { id: true } });
    if (clash) {
      throw new ConflictException({ code: 'DOMAIN_IN_USE', message: 'That domain is already on this account.', details: [{ path: 'primaryDomain', message: 'Already added' }] });
    }
    const site = await this.prisma.clientSite.create({ data: { ...body, accountId }, select: siteSelectInternal });
    await this.audit.log({ actor, action: 'client.site.created', targetType: 'ClientSite', targetId: site.id, metadata: { accountId, domain: site.primaryDomain }, meta });
    return this.toSiteDto(site);
  }

  async updateSite(id: string, body: ClientSiteValues, actor: Principal, meta: RequestMeta) {
    const existing = await this.prisma.clientSite.findUnique({ where: { id }, select: { id: true, accountId: true, primaryDomain: true } });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Website not found.' });
    if (body.primaryDomain !== existing.primaryDomain) {
      const clash = await this.prisma.clientSite.findFirst({ where: { accountId: existing.accountId, primaryDomain: body.primaryDomain, NOT: { id } }, select: { id: true } });
      if (clash) {
        throw new ConflictException({ code: 'DOMAIN_IN_USE', message: 'That domain is already on this account.', details: [{ path: 'primaryDomain', message: 'Already added' }] });
      }
    }
    const site = await this.prisma.clientSite.update({ where: { id }, data: body, select: siteSelectInternal });
    await this.audit.log({ actor, action: 'client.site.updated', targetType: 'ClientSite', targetId: id, metadata: { domain: site.primaryDomain, status: site.status }, meta });
    return this.toSiteDto(site);
  }

  async removeSite(id: string, actor: Principal, meta: RequestMeta) {
    const site = await this.prisma.clientSite.findUnique({ where: { id }, select: { id: true, primaryDomain: true, accountId: true } });
    if (!site) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Website not found.' });
    await this.prisma.clientSite.delete({ where: { id } });
    await this.audit.log({ actor, action: 'client.site.deleted', targetType: 'ClientSite', targetId: id, metadata: { domain: site.primaryDomain, accountId: site.accountId }, meta });
  }

  /**
   * Writes the encrypted panel secrets. Separately permissioned from editing the site itself, and
   * the plaintext is never echoed back â€” the response only confirms what is now set.
   */
  async setSiteSecrets(id: string, body: ClientSiteSecretsValues, actor: Principal, meta: RequestMeta) {
    const site = await this.prisma.clientSite.findUnique({ where: { id }, select: { id: true, primaryDomain: true } });
    if (!site) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Website not found.' });

    const data: Record<string, unknown> = { secretsUpdatedAt: new Date() };
    const changed: string[] = [];
    try {
      if (body.clear) {
        Object.assign(data, { panelPasswordEncrypted: null, whmApiTokenEncrypted: null, whmHost: null, whmUsername: null, secretsUpdatedAt: null });
        changed.push('cleared');
      } else {
        if (body.panelPassword !== undefined) {
          data.panelPasswordEncrypted = body.panelPassword ? this.secrets.encrypt(body.panelPassword, secretAad(id, 'panelPassword')) : null;
          changed.push(body.panelPassword ? 'panelPassword' : 'panelPassword:cleared');
        }
        if (body.whmApiToken !== undefined) {
          data.whmApiTokenEncrypted = body.whmApiToken ? this.secrets.encrypt(body.whmApiToken, secretAad(id, 'whmApiToken')) : null;
          changed.push(body.whmApiToken ? 'whmApiToken' : 'whmApiToken:cleared');
        }
        if (body.whmHost !== undefined) data.whmHost = body.whmHost ?? null;
        if (body.whmUsername !== undefined) data.whmUsername = body.whmUsername || null;
      }
    } catch (error) {
      if (error instanceof MissingEncryptionKeyError) {
        throw new BadRequestException({ code: 'ENCRYPTION_NOT_CONFIGURED', message: error.message });
      }
      throw error;
    }

    const updated = await this.prisma.clientSite.update({ where: { id }, data, select: siteSelectInternal });
    // `changed` names the fields only â€” the audit log never carries a credential.
    await this.audit.log({ actor, action: 'client.site.secrets_updated', targetType: 'ClientSite', targetId: id, metadata: { domain: site.primaryDomain, changed }, meta });
    return this.toSiteDto(updated);
  }

  /** The panel access log for one site, for answering "who opened this and when". */
  async siteAccessLog(id: string, query: ListQuery) {
    const where = { siteId: id };
    const [items, total] = await Promise.all([
      this.prisma.panelAccessLog.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageArgs(query) }),
      this.prisma.panelAccessLog.count({ where }),
    ]);
    return paginate(items, total, query.page, query.pageSize);
  }

  private async assertSlugFree(slug: string) {
    const clash = await this.prisma.clientAccount.findUnique({ where: { slug }, select: { id: true } });
    if (clash) throw new ConflictException({ code: 'SLUG_IN_USE', message: 'That slug is already taken.', details: [{ path: 'slug', message: 'Already in use' }] });
  }

  /**
   * Replaces the ciphertext columns with booleans: the admin UI needs to know whether a secret
   * is set and whether single sign-on will work, never the value itself.
   */
  private toSiteDto<T extends SiteRow>(site: T) {
    const { panelPasswordEncrypted, whmApiTokenEncrypted, ...rest } = site;
    return {
      ...rest,
      hasStoredPassword: Boolean(panelPasswordEncrypted),
      hasWhmApiToken: Boolean(whmApiTokenEncrypted),
      panelSsoReady:
        site.panelProvider === 'CPANEL' && Boolean(site.whmHost && site.whmUsername && site.panelUsername && whmApiTokenEncrypted) && this.secrets.configured,
    };
  }
}

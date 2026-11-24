import { ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import {
  CLIENT_CAPABILITIES,
  effectiveCapabilities,
  type ClientSiteSummary,
  type ClientSupportRequestValues,
  type PanelSession,
  type RevealCredentialsValues,
} from '@asva/shared';
import { PanelAccessAction } from '../generated/prisma/client.js';
import type { RequestMeta } from '../common/types.js';
import { NotificationsService } from '../email/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ClientAuthService, type ClientPrincipal } from './client-auth.service.js';
import { PanelService } from './panel.service.js';

/**
 * Columns a client is allowed to see. The `*Encrypted` columns are deliberately absent so a
 * ciphertext can never leak through a read endpoint; the panel flows load them explicitly.
 */
const siteSelect = {
  id: true,
  name: true,
  primaryDomain: true,
  environment: true,
  status: true,
  panelProvider: true,
  panelUrl: true,
  panelUsername: true,
  whmHost: true,
  whmUsername: true,
  updatedAt: true,
} as const;

const panelSelect = {
  id: true,
  primaryDomain: true,
  panelProvider: true,
  panelUrl: true,
  panelUsername: true,
  whmHost: true,
  whmUsername: true,
  whmApiTokenEncrypted: true,
  panelPasswordEncrypted: true,
} as const;

@Injectable()
export class ClientPortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: ClientAuthService,
    private readonly panels: PanelService,
    private readonly notifications: NotificationsService,
  ) {}

  // ---------------------------------------------------------------- sites

  async listSites(client: ClientPrincipal): Promise<ClientSiteSummary[]> {
    const sites = await this.prisma.clientSite.findMany({
      where: this.visibleSiteWhere(client),
      select: {
        ...siteSelect,
        whmApiTokenEncrypted: true,
        panelPasswordEncrypted: true,
        access: { where: { clientUserId: client.id }, select: { capabilities: true } },
        panelLogs: { where: { clientUserId: client.id }, orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true } },
      },
      orderBy: [{ status: 'asc' }, { name: 'asc' }],
    });
    return sites.map((site) => this.toSummary(client, site));
  }

  async getSite(client: ClientPrincipal, siteId: string) {
    const site = await this.prisma.clientSite.findFirst({
      where: { id: siteId, ...this.visibleSiteWhere(client) },
      select: {
        ...siteSelect,
        notes: true,
        whmApiTokenEncrypted: true,
        panelPasswordEncrypted: true,
        secretsUpdatedAt: true,
        access: { where: { clientUserId: client.id }, select: { capabilities: true } },
        panelLogs: {
          orderBy: { createdAt: 'desc' },
          take: 20,
          select: { id: true, action: true, actorEmail: true, reason: true, createdAt: true },
        },
      },
    });
    if (!site) throw new NotFoundException({ code: 'NOT_FOUND', message: 'That website is not on your account.' });
    const { panelLogs, ...rest } = site;
    return {
      ...this.toSummary(client, { ...rest, panelLogs: panelLogs.slice(0, 1) }),
      notes: site.notes,
      activity: panelLogs.map((l) => ({ ...l, createdAt: l.createdAt.toISOString() })),
    };
  }

  // ---------------------------------------------------------------- panel access

  /** Mints a one-time panel session (or returns the fallback URL) and records the access. */
  async openPanel(client: ClientPrincipal, siteId: string, reason: string | null, meta: RequestMeta): Promise<PanelSession> {
    const site = await this.requireSite(client, siteId, CLIENT_CAPABILITIES.PANEL_LAUNCH);
    try {
      const session = await this.panels.createSession(site);
      await this.logPanelAccess(client, site, PanelAccessAction.SESSION_CREATED, reason, `${session.kind} · ${site.panelProvider}`, meta);
      return session;
    } catch (error) {
      await this.logPanelAccess(client, site, PanelAccessAction.SESSION_FAILED, reason, errorCode(error), meta);
      throw error;
    }
  }

  /**
   * Reveals the stored panel credentials. Guarded three ways: the capability (owners only), a
   * re-entry of the client's own password, and an audit entry naming who looked and why.
   */
  async revealCredentials(client: ClientPrincipal, siteId: string, body: RevealCredentialsValues, meta: RequestMeta) {
    const site = await this.requireSite(client, siteId, CLIENT_CAPABILITIES.CREDENTIALS_REVEAL);
    if (!(await this.auth.verifyPassword(client.id, body.password))) {
      throw new UnauthorizedException({
        code: 'INVALID_PASSWORD',
        message: 'That password is not correct.',
        details: [{ path: 'password', message: 'Incorrect password' }],
      });
    }
    if (!site.panelPasswordEncrypted || !site.panelUsername) {
      throw new NotFoundException({
        code: 'NO_STORED_CREDENTIALS',
        message: 'No credentials are stored for this website. Ask ASVA Innovation Lab to set them, or open the panel directly.',
      });
    }
    const password = this.panels.revealPassword(site);
    await this.logPanelAccess(client, site, PanelAccessAction.CREDENTIALS_REVEALED, body.reason ?? null, null, meta);
    return { username: site.panelUsername, password, panelUrl: site.panelUrl, provider: site.panelProvider };
  }

  // ---------------------------------------------------------------- support

  async submitSupportRequest(client: ClientPrincipal, body: ClientSupportRequestValues) {
    let site: { id: string; name: string; primaryDomain: string } | null = null;
    if (body.siteId) {
      const found = await this.prisma.clientSite.findFirst({
        where: { id: body.siteId, ...this.visibleSiteWhere(client) },
        select: { id: true, name: true, primaryDomain: true },
      });
      if (!found) throw new NotFoundException({ code: 'NOT_FOUND', message: 'That website is not on your account.' });
      site = found;
    }
    const account = await this.prisma.clientAccount.findUniqueOrThrow({ where: { id: client.accountId }, select: { name: true } });
    await this.notifications.clientSupportRequest({
      accountName: account.name,
      clientName: client.name,
      clientEmail: client.email,
      siteName: site ? `${site.name} (${site.primaryDomain})` : null,
      subject: body.subject,
      message: body.message,
    });
    return { message: 'Your request has been sent. The ASVA team will get back to you by email.' };
  }

  // ---------------------------------------------------------------- helpers

  /**
   * A site is visible when it belongs to the client's account AND — for anyone other than an
   * owner — an explicit per-site grant exists. Owners see the whole account by design; other
   * users are allow-listed site by site.
   */
  private visibleSiteWhere(client: ClientPrincipal) {
    return client.role === 'OWNER'
      ? { accountId: client.accountId, status: { not: 'ARCHIVED' as const } }
      : { accountId: client.accountId, status: { not: 'ARCHIVED' as const }, access: { some: { clientUserId: client.id } } };
  }

  private async requireSite(client: ClientPrincipal, siteId: string, capability: string) {
    const site = await this.prisma.clientSite.findFirst({
      where: { id: siteId, ...this.visibleSiteWhere(client) },
      select: { ...panelSelect, status: true, access: { where: { clientUserId: client.id }, select: { capabilities: true } } },
    });
    // A site the client cannot see and a site that does not exist answer identically.
    if (!site) throw new NotFoundException({ code: 'NOT_FOUND', message: 'That website is not on your account.' });
    if (site.status === 'SUSPENDED') {
      throw new ForbiddenException({ code: 'SITE_SUSPENDED', message: 'This website is suspended. Please contact ASVA Innovation Lab.' });
    }
    const capabilities = effectiveCapabilities(client.role, site.access[0]?.capabilities);
    if (!capabilities.includes(capability as never)) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Your access level does not allow this action for this website.' });
    }
    return site;
  }

  private toSummary(
    client: ClientPrincipal,
    site: {
      id: string;
      name: string;
      primaryDomain: string;
      environment: string;
      status: string;
      panelProvider: string;
      panelUrl: string | null;
      panelUsername: string | null;
      whmHost: string | null;
      whmUsername: string | null;
      whmApiTokenEncrypted: string | null;
      panelPasswordEncrypted: string | null;
      updatedAt: Date;
      access: { capabilities: string[] }[];
      panelLogs: { createdAt: Date }[];
    },
  ): ClientSiteSummary {
    return {
      id: site.id,
      name: site.name,
      primaryDomain: site.primaryDomain,
      environment: site.environment,
      status: site.status,
      panelProvider: site.panelProvider,
      panelSsoAvailable: this.panels.ssoAvailable({ ...site, panelProvider: site.panelProvider as never }),
      panelUrlAvailable: Boolean(site.panelUrl),
      hasStoredCredentials: Boolean(site.panelPasswordEncrypted && site.panelUsername),
      capabilities: effectiveCapabilities(client.role, site.access[0]?.capabilities),
      lastAccessedAt: site.panelLogs[0]?.createdAt.toISOString() ?? null,
      updatedAt: site.updatedAt.toISOString(),
    };
  }

  private logPanelAccess(
    client: ClientPrincipal,
    site: { id: string; primaryDomain: string },
    action: PanelAccessAction,
    reason: string | null,
    detail: string | null,
    meta: RequestMeta,
  ) {
    return this.prisma.panelAccessLog.create({
      data: {
        clientUserId: client.id,
        siteId: site.id,
        actorEmail: client.email,
        siteDomain: site.primaryDomain,
        action,
        reason,
        detail,
        ipAddress: meta.ip,
        userAgent: meta.userAgent,
      },
    });
  }
}

function errorCode(error: unknown): string {
  const code = (error as { response?: { code?: string } } | null)?.response?.code;
  return typeof code === 'string' ? code : 'UNKNOWN';
}

import { BadGatewayException, Inject, Injectable, Logger } from '@nestjs/common';
import type { PanelSession } from '@asva/shared';
import { ENV, type Env } from '../config/env.js';
import type { ClientSite } from '../generated/prisma/client.js';
import { SecretBox, secretAad } from './secret-box.js';

/**
 * Opens a client's hosting control panel without ever handing the panel password to the browser.
 *
 * Preferred path (cPanel/WHM): the API calls WHM's `create_user_session` with a server-side API
 * token and gets back a one-time, short-lived URL that logs the visitor straight into that
 * cPanel account. The client's browser only ever sees that single-use URL.
 *
 * Fallback: the stored `panelUrl` is returned as a plain redirect, and the client signs in the
 * normal way (optionally revealing the stored credentials first, which is separately permissioned
 * and audited). Panels without an SSO API — Plesk, DirectAdmin, a WordPress admin — use this.
 */
const WHM_PORT = 2087;
const REQUEST_TIMEOUT_MS = 10_000;

export type PanelCapableSite = Pick<
  ClientSite,
  'id' | 'panelProvider' | 'panelUrl' | 'panelUsername' | 'whmHost' | 'whmUsername' | 'whmApiTokenEncrypted' | 'panelPasswordEncrypted' | 'primaryDomain'
>;

@Injectable()
export class PanelService {
  private readonly logger = new Logger(PanelService.name);

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly secrets: SecretBox,
  ) {}

  /** Whether a one-time session can be minted for this site, as opposed to a plain redirect. */
  ssoAvailable(site: PanelCapableSite): boolean {
    return site.panelProvider === 'CPANEL' && Boolean(site.whmHost && site.whmUsername && site.whmApiTokenEncrypted) && this.secrets.configured;
  }

  async createSession(site: PanelCapableSite): Promise<PanelSession> {
    if (this.ssoAvailable(site)) return this.createCpanelSession(site);
    if (site.panelUrl) return { url: site.panelUrl, kind: 'redirect', expiresAt: null };
    throw new BadGatewayException({
      code: 'PANEL_NOT_CONFIGURED',
      message: 'No control panel has been set up for this website yet. Please contact ASVA Innovation Lab.',
    });
  }

  /**
   * WHM `create_user_session` returns `{ data: { url, expires } }`. The URL contains a one-time
   * security token, so it is handed to the client and never stored or logged.
   */
  private async createCpanelSession(site: PanelCapableSite): Promise<PanelSession> {
    const token = this.secrets.decrypt(site.whmApiTokenEncrypted!, secretAad(site.id, 'whmApiToken'));
    const target = site.panelUsername?.trim();
    if (!target) {
      throw new BadGatewayException({ code: 'PANEL_NOT_CONFIGURED', message: 'This website has no cPanel username set. Please contact ASVA Innovation Lab.' });
    }

    const url = new URL(`https://${site.whmHost}:${WHM_PORT}/json-api/create_user_session`);
    url.searchParams.set('api.version', '1');
    url.searchParams.set('user', target);
    url.searchParams.set('service', 'cpaneld');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let payload: unknown;
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { authorization: `whm ${site.whmUsername}:${token}`, accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`WHM responded ${response.status}`);
      payload = await response.json();
    } catch (error) {
      // The hosting server's own message may contain internal detail, so the client sees a
      // generic failure while the cause goes to the log.
      this.logger.error({ err: error, siteId: site.id, host: site.whmHost }, 'Failed to create a cPanel session');
      throw new BadGatewayException({
        code: 'PANEL_SESSION_FAILED',
        message: 'The hosting server did not respond. Please try again in a moment, or contact ASVA Innovation Lab.',
      });
    } finally {
      clearTimeout(timer);
    }

    const session = parseWhmSession(payload);
    if (!session) {
      this.logger.error({ siteId: site.id, host: site.whmHost }, 'WHM create_user_session returned an unexpected payload');
      throw new BadGatewayException({ code: 'PANEL_SESSION_FAILED', message: 'The hosting server refused the sign-in request. Please contact ASVA Innovation Lab.' });
    }

    const ttlMs = Math.min(session.expiresInMs ?? this.env.PANEL_SESSION_TTL_SECONDS * 1000, this.env.PANEL_SESSION_TTL_SECONDS * 1000);
    return { url: session.url, kind: 'sso', expiresAt: new Date(Date.now() + ttlMs).toISOString() };
  }

  /** Decrypts the stored panel password for the audited reveal flow. */
  revealPassword(site: PanelCapableSite): string | null {
    if (!site.panelPasswordEncrypted) return null;
    return this.secrets.decrypt(site.panelPasswordEncrypted, secretAad(site.id, 'panelPassword'));
  }
}

interface WhmSession {
  url: string;
  expiresInMs: number | null;
}

/** Accepts only an https URL on the host WHM returned, so a hostile response cannot redirect elsewhere. */
function parseWhmSession(payload: unknown): WhmSession | null {
  const data = (payload as { data?: { url?: unknown; expires?: unknown } } | null)?.data;
  if (!data || typeof data.url !== 'string') return null;
  let parsed: URL;
  try {
    parsed = new URL(data.url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  // WHM reports `expires` as a unix timestamp in seconds.
  const expires = typeof data.expires === 'number' ? data.expires : Number(data.expires);
  const expiresInMs = Number.isFinite(expires) && expires > 0 ? Math.max(0, expires * 1000 - Date.now()) : null;
  return { url: parsed.toString(), expiresInMs };
}

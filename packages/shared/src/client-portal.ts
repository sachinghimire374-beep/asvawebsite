/**
 * Client portal authorization model.
 *
 * The portal is a **separate identity system** from the admin CMS: a client signs in with a
 * `ClientUser` account, holds its own session cookies, and can never reach an admin route.
 * Admin permissions (`PERMISSIONS`) and client capabilities (below) are deliberately disjoint
 * vocabularies so that one can never be mistaken for the other by a guard.
 *
 * A client's effective capabilities are the intersection of two things:
 *  1. their role on the account (`ClientUserRole`), and
 *  2. the per-site grant (`ClientSiteAccess`), which may narrow them further for one site.
 */

export const CLIENT_CAPABILITIES = {
  /** See the site, its domains, environment and status. */
  SITE_VIEW: 'site.view',
  /** Open the hosting/admin panel through a portal-issued session. */
  PANEL_LAUNCH: 'panel.launch',
  /** Reveal the stored panel username/password (audited, rate limited). */
  CREDENTIALS_REVEAL: 'credentials.reveal',
  /** Invite and remove other users on the same client account. */
  TEAM_MANAGE: 'team.manage',
  /** Raise a support/change request to ASVA from the portal. */
  SUPPORT_REQUEST: 'support.request',
} as const;

export type ClientCapability = (typeof CLIENT_CAPABILITIES)[keyof typeof CLIENT_CAPABILITIES];

export const ALL_CLIENT_CAPABILITIES: ClientCapability[] = Object.values(CLIENT_CAPABILITIES);

export const CLIENT_USER_ROLES = ['OWNER', 'MANAGER', 'VIEWER'] as const;
export type ClientUserRole = (typeof CLIENT_USER_ROLES)[number];

const C = CLIENT_CAPABILITIES;

export const CLIENT_ROLES: Record<ClientUserRole, { name: string; description: string; capabilities: ClientCapability[] }> = {
  OWNER: {
    name: 'Owner',
    description: 'Full access to every site on the account, stored credentials and the account’s users.',
    capabilities: ALL_CLIENT_CAPABILITIES,
  },
  MANAGER: {
    name: 'Manager',
    description: 'Opens the hosting panel and raises requests, but cannot reveal raw credentials or manage users.',
    capabilities: [C.SITE_VIEW, C.PANEL_LAUNCH, C.SUPPORT_REQUEST],
  },
  VIEWER: {
    name: 'Viewer',
    description: 'Read-only: sees site details and activity but cannot open the panel.',
    capabilities: [C.SITE_VIEW],
  },
};

export const CLIENT_CAPABILITY_DESCRIPTIONS: Record<ClientCapability, string> = {
  'site.view': 'View site details, domains and status',
  'panel.launch': 'Open the hosting / admin panel',
  'credentials.reveal': 'Reveal the stored panel credentials',
  'team.manage': 'Invite and remove users on this account',
  'support.request': 'Send support and change requests to ASVA',
};

export function capabilitiesForRole(role: ClientUserRole): ClientCapability[] {
  return CLIENT_ROLES[role].capabilities;
}

export function hasCapability(granted: readonly string[], required: ClientCapability | ClientCapability[]): boolean {
  const list = Array.isArray(required) ? required : [required];
  return list.every((key) => granted.includes(key));
}

/**
 * Narrows a role's capabilities by an optional per-site grant. A grant can only ever remove
 * capabilities, never add them, so a VIEWER cannot be escalated by a site-level record.
 */
export function effectiveCapabilities(role: ClientUserRole, grant?: readonly string[] | null): ClientCapability[] {
  const base = capabilitiesForRole(role);
  if (!grant || grant.length === 0) return base;
  return base.filter((c) => grant.includes(c));
}

/** The signed-in client, as returned by `GET /client/auth/me`. */
export interface ClientAuthUser {
  id: string;
  email: string;
  name: string;
  role: ClientUserRole;
  capabilities: ClientCapability[];
  lastLoginAt: string | null;
  account: {
    id: string;
    name: string;
    slug: string;
    status: string;
  };
}

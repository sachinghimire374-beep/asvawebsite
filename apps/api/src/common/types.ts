import type { Request } from 'express';

export interface Principal {
  id: string;
  email: string;
  name: string;
  sessionId: string;
  roles: { key: string; name: string }[];
  permissions: string[];
}

/**
 * The signed-in client portal user. Structurally distinct from `Principal` and carried on its
 * own request property, so a client can never be read where an admin is expected.
 */
export interface ClientPrincipalLike {
  id: string;
  email: string;
  name: string;
  sessionId: string;
  accountId: string;
  role: string;
  capabilities: string[];
}

export interface AppRequest extends Request {
  user?: Principal;
  client?: ClientPrincipalLike;
}

/** Minimal request context passed into services for audit logging. */
export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
}

export function requestMeta(req: Request): RequestMeta {
  return {
    ip: req.ip ?? null,
    userAgent: (req.headers['user-agent'] ?? '').slice(0, 300) || null,
  };
}

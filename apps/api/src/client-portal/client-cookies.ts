import type { CookieOptions, Response } from 'express';
import type { Env } from '../config/env.js';

/**
 * The portal's cookies are named and scoped separately from the admin ones (`asva_at`/`asva_rt`),
 * so an admin session can never be presented to a client route or the other way round, and
 * signing out of one does not touch the other.
 */
export const CLIENT_ACCESS_COOKIE = 'asva_client_at';
export const CLIENT_REFRESH_COOKIE = 'asva_client_rt';
export const CLIENT_CSRF_COOKIE = 'asva_client_csrf';
/** Distinct from the admin `x-csrf-token` so one browser can hold both sessions safely. */
export const CLIENT_CSRF_HEADER = 'x-client-csrf-token';
/** Non-secret hint so the web app can redirect signed-out visitors; never used for authorization. */
export const CLIENT_SESSION_HINT_COOKIE = 'asva_client_session';

/** The refresh cookie is only sent to the portal's auth endpoints, limiting its exposure. */
export const CLIENT_REFRESH_COOKIE_PATH = '/api/v1/client/auth';

export interface ClientTokens {
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
  csrfToken: string;
}

function base(env: Env): CookieOptions {
  return { secure: env.COOKIE_SECURE, sameSite: 'lax', domain: env.COOKIE_DOMAIN };
}

export function setClientAuthCookies(res: Response, env: Env, tokens: ClientTokens) {
  res.cookie(CLIENT_ACCESS_COOKIE, tokens.accessToken, { ...base(env), httpOnly: true, path: '/', maxAge: env.JWT_ACCESS_TTL_SECONDS * 1000 });
  res.cookie(CLIENT_REFRESH_COOKIE, tokens.refreshToken, { ...base(env), httpOnly: true, path: CLIENT_REFRESH_COOKIE_PATH, expires: tokens.refreshExpiresAt });
  setClientCsrfCookie(res, env, tokens.csrfToken, tokens.refreshExpiresAt);
  res.cookie(CLIENT_SESSION_HINT_COOKIE, '1', { ...base(env), httpOnly: false, path: '/', expires: tokens.refreshExpiresAt });
}

/** Readable by the portal's JavaScript, which echoes it in the X-Client-CSRF-Token header. */
export function setClientCsrfCookie(res: Response, env: Env, token: string, expires?: Date) {
  res.cookie(CLIENT_CSRF_COOKIE, token, { ...base(env), httpOnly: false, path: '/', ...(expires ? { expires } : {}) });
}

export function clearClientAuthCookies(res: Response, env: Env) {
  res.clearCookie(CLIENT_ACCESS_COOKIE, { ...base(env), httpOnly: true, path: '/' });
  res.clearCookie(CLIENT_REFRESH_COOKIE, { ...base(env), httpOnly: true, path: CLIENT_REFRESH_COOKIE_PATH });
  res.clearCookie(CLIENT_CSRF_COOKIE, { ...base(env), path: '/' });
  res.clearCookie(CLIENT_SESSION_HINT_COOKIE, { ...base(env), path: '/' });
}

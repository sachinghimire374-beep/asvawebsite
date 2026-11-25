import { NextResponse, type NextRequest } from 'next/server';

const PUBLIC_ADMIN_PATHS = ['/admin/login', '/admin/forgot-password', '/admin/reset-password', '/admin/accept-invite'];
const PUBLIC_MANAGER_PATHS = ['/client-manager/login', '/client-manager/forgot-password', '/client-manager/reset-password', '/client-manager/accept-invite'];
const PUBLIC_CLIENT_PATHS = ['/client/login', '/client/forgot-password', '/client/reset-password', '/client/accept-invite'];

/**
 * UX convenience only: visitors without a session hint are sent to the right login page before
 * the bundle loads. Authorization is always enforced by the API on every request.
 *
 * The admin CMS and the client portal have separate hint cookies, so an admin session never
 * grants entry to the portal, nor a client session to the CMS.
 */
const AREAS = [
  { prefix: '/admin', login: '/admin/login', hint: 'asva_session', publicPaths: PUBLIC_ADMIN_PATHS },
  { prefix: '/client-manager', login: '/client-manager/login', hint: 'asva_session', publicPaths: PUBLIC_MANAGER_PATHS },
  { prefix: '/client', login: '/client/login', hint: 'asva_client_session', publicPaths: PUBLIC_CLIENT_PATHS },
] as const;

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const area = AREAS.find((a) => pathname === a.prefix || pathname.startsWith(`${a.prefix}/`));
  if (!area) return NextResponse.next();
  if (area.publicPaths.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return NextResponse.next();

  if (!request.cookies.has(area.hint)) {
    const url = request.nextUrl.clone();
    url.pathname = area.login;
    url.search = pathname === area.prefix ? '' : `?next=${encodeURIComponent(pathname + search)}`;
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/admin/:path*', '/client-manager/:path*', '/client/:path*'],
};

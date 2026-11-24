import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { ClientCapability, PermissionKey } from '@asva/shared';
import type { AppRequest, Principal } from './types.js';

export const IS_PUBLIC_KEY = 'isPublic';
/** Opts a route out of the global authentication requirement. */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export const CLIENT_ROUTE_KEY = 'isClientRoute';
/**
 * Marks a route as belonging to the client portal. The admin AuthGuard steps aside for these
 * and ClientAuthGuard takes over, so the two identity systems never overlap on one handler.
 */
export const ClientRoute = () => SetMetadata(CLIENT_ROUTE_KEY, true);

export const CLIENT_CAPABILITIES_KEY = 'clientCapabilities';
/** Requires every listed capability on the signed-in client's role. */
export const RequireClientCapabilities = (...capabilities: ClientCapability[]) => SetMetadata(CLIENT_CAPABILITIES_KEY, capabilities);

export const PERMISSIONS_KEY = 'permissions';
/** Requires every listed permission. Enforced server-side by PermissionsGuard. */
export const RequirePermissions = (...permissions: PermissionKey[]) => SetMetadata(PERMISSIONS_KEY, permissions);

export const SKIP_CSRF_KEY = 'skipCsrf';
/** Only for endpoints that cannot carry a CSRF token yet (login). Origin is still checked. */
export const SkipCsrf = () => SetMetadata(SKIP_CSRF_KEY, true);

/** The signed-in client on a @ClientRoute() handler. */
export const CurrentClient = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  return ctx.switchToHttp().getRequest<AppRequest>().client;
});

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): Principal | undefined => {
  return ctx.switchToHttp().getRequest<AppRequest>().user;
});

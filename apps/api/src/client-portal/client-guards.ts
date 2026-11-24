import { type CanActivate, type ExecutionContext, ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hasCapability, type ClientCapability } from '@asva/shared';
import { ENV, type Env } from '../config/env.js';
import { CLIENT_CAPABILITIES_KEY, CLIENT_ROUTE_KEY, IS_PUBLIC_KEY } from '../common/decorators.js';
import type { AppRequest } from '../common/types.js';
import { ClientAuthService } from './client-auth.service.js';
import { CLIENT_ACCESS_COOKIE } from './client-cookies.js';

/**
 * Authentication for `/client/*`. Runs globally but only acts on handlers marked with
 * `@ClientRoute()`; the admin AuthGuard skips exactly those handlers, so each request is
 * authenticated by one system and one only.
 *
 * When the portal is switched off the routes answer 404 rather than 401, so a disabled
 * deployment does not advertise that the feature exists.
 */
@Injectable()
export class ClientAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: ClientAuthService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const isClientRoute = this.reflector.getAllAndOverride<boolean>(CLIENT_ROUTE_KEY, [context.getHandler(), context.getClass()]);
    if (!isClientRoute) return true;
    if (!this.env.CLIENT_PORTAL_ENABLED) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<AppRequest>();
    const token = req.cookies?.[CLIENT_ACCESS_COOKIE] as string | undefined;
    const client = token ? await this.auth.resolvePrincipal(token) : null;
    if (!client) throw new UnauthorizedException({ code: 'UNAUTHENTICATED', message: 'Please sign in to continue.' });
    req.client = client;

    const required = this.reflector.getAllAndOverride<ClientCapability[]>(CLIENT_CAPABILITIES_KEY, [context.getHandler(), context.getClass()]);
    if (required?.length && !hasCapability(client.capabilities, required)) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Your access level does not allow this action.' });
    }
    return true;
  }
}

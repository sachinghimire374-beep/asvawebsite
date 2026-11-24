import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import {
  changePasswordSchema,
  CLIENT_CAPABILITIES,
  clientLoginSchema,
  clientSupportRequestSchema,
  forgotPasswordSchema,
  panelSessionSchema,
  resetPasswordSchema,
  revealCredentialsSchema,
  updateProfileSchema,
} from '@asva/shared';
import { ENV, type Env } from '../config/env.js';
import { TokenPurpose } from '../generated/prisma/client.js';
import { randomToken } from '../common/crypto.js';
import { ClientRoute, CurrentClient, Public, RequireClientCapabilities, SkipCsrf } from '../common/decorators.js';
import { requestMeta, type AppRequest } from '../common/types.js';
import { ApiZodBody, createZodDto } from '../common/zod.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ClientAuthService, type ClientPrincipal } from './client-auth.service.js';
import {
  CLIENT_ACCESS_COOKIE,
  CLIENT_CSRF_COOKIE,
  CLIENT_REFRESH_COOKIE,
  clearClientAuthCookies,
  setClientAuthCookies,
  setClientCsrfCookie,
} from './client-cookies.js';
import { ClientPortalService } from './client-portal.service.js';

class ClientLoginDto extends createZodDto(clientLoginSchema) {}
class ForgotPasswordDto extends createZodDto(forgotPasswordSchema) {}
class ResetPasswordDto extends createZodDto(resetPasswordSchema) {}
class ChangePasswordDto extends createZodDto(changePasswordSchema) {}
class UpdateProfileDto extends createZodDto(updateProfileSchema) {}
class PanelSessionDto extends createZodDto(panelSessionSchema) {}
class RevealCredentialsDto extends createZodDto(revealCredentialsSchema) {}
class SupportRequestDto extends createZodDto(clientSupportRequestSchema) {}

/**
 * The client portal API. Every handler is marked `@ClientRoute()`, which hands authentication to
 * ClientAuthGuard: an admin CMS session cannot reach any of these, and a client session cannot
 * reach anything outside them.
 */
@ApiTags('Client portal')
@ClientRoute()
@Controller('client')
export class ClientPortalController {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly auth: ClientAuthService,
    private readonly portal: ClientPortalService,
    private readonly prisma: PrismaService,
  ) {}

  // ---------------------------------------------------------------- auth

  @Public()
  @Get('auth/csrf')
  @ApiOperation({ summary: 'Issue the portal CSRF cookie (double-submit) if one is not present' })
  csrf(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const existing = req.cookies?.[CLIENT_CSRF_COOKIE] as string | undefined;
    const token = existing ?? randomToken(24);
    if (!existing) setClientCsrfCookie(res, this.env, token);
    return { csrfToken: token };
  }

  @Public()
  @SkipCsrf()
  @Post('auth/login')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiZodBody(ClientLoginDto)
  @ApiOperation({ summary: 'Sign in to the client portal; sets the portal session cookies' })
  async login(@Body() body: ClientLoginDto, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const { user, tokens } = await this.auth.login(body.email, body.password, requestMeta(req));
    setClientAuthCookies(res, this.env, tokens);
    return user;
  }

  @Public()
  @Post('auth/refresh')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Rotate the portal refresh token and issue a new access token' })
  async refresh(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    try {
      const tokens = await this.auth.refresh(req.cookies?.[CLIENT_REFRESH_COOKIE] as string | undefined, requestMeta(req));
      setClientAuthCookies(res, this.env, tokens);
      return { refreshed: true };
    } catch (error) {
      if ((error as { response?: { code?: string } }).response?.code !== 'REFRESH_RACE') clearClientAuthCookies(res, this.env);
      throw error;
    }
  }

  @Public()
  @Post('auth/logout')
  @HttpCode(200)
  @ApiOperation({ summary: 'Revoke the portal session and clear its cookies' })
  async logout(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const access = req.cookies?.[CLIENT_ACCESS_COOKIE] as string | undefined;
    const principal = access ? ((await this.auth.resolvePrincipal(access)) ?? undefined) : undefined;
    await this.auth.logout(principal, req.cookies?.[CLIENT_REFRESH_COOKIE] as string | undefined, requestMeta(req));
    clearClientAuthCookies(res, this.env);
    return { loggedOut: true };
  }

  @Public()
  @Post('auth/forgot-password')
  @HttpCode(200)
  @Throttle({ default: { limit: 3, ttl: 15 * 60_000 } })
  @ApiZodBody(ForgotPasswordDto)
  @ApiOperation({ summary: 'Request a portal password reset link (always returns the same response)' })
  async forgotPassword(@Body() body: ForgotPasswordDto, @Req() req: AppRequest) {
    await this.auth.requestPasswordReset(body.email, requestMeta(req));
    return { message: 'If a client portal account exists for that email, a reset link has been sent.' };
  }

  @Public()
  @Post('auth/reset-password')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 15 * 60_000 } })
  @ApiZodBody(ResetPasswordDto)
  @ApiOperation({ summary: 'Set a new portal password with a single-use reset token' })
  async resetPassword(@Body() body: ResetPasswordDto, @Req() req: AppRequest) {
    await this.auth.completeTokenFlow(body.token, body.password, TokenPurpose.PASSWORD_RESET, requestMeta(req));
    return { message: 'Your password has been updated. You can now sign in.' };
  }

  @Public()
  @Post('auth/accept-invite')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 15 * 60_000 } })
  @ApiZodBody(ResetPasswordDto)
  @ApiOperation({ summary: 'Accept a portal invitation by choosing a password' })
  async acceptInvite(@Body() body: ResetPasswordDto, @Req() req: AppRequest) {
    await this.auth.completeTokenFlow(body.token, body.password, TokenPurpose.INVITATION, requestMeta(req));
    return { message: 'Your account is ready. You can now sign in.' };
  }

  @Get('auth/me')
  @ApiOperation({ summary: 'The signed-in client with their role and capabilities' })
  me(@CurrentClient() client: ClientPrincipal) {
    return this.auth.getAuthUser(client.id);
  }

  @Post('auth/profile')
  @HttpCode(200)
  @ApiZodBody(UpdateProfileDto)
  @ApiOperation({ summary: 'Update your own name' })
  async updateProfile(@Body() body: UpdateProfileDto, @CurrentClient() client: ClientPrincipal) {
    await this.prisma.clientUser.update({ where: { id: client.id }, data: { name: body.name } });
    return this.auth.getAuthUser(client.id);
  }

  @Post('auth/change-password')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 15 * 60_000 } })
  @ApiZodBody(ChangePasswordDto)
  @ApiOperation({ summary: 'Change your portal password; signs out your other sessions' })
  async changePassword(@Body() body: ChangePasswordDto, @CurrentClient() client: ClientPrincipal, @Req() req: AppRequest) {
    await this.auth.changePassword(client, body.currentPassword, body.newPassword, requestMeta(req));
    return { message: 'Password changed.' };
  }

  // ---------------------------------------------------------------- sites

  @Get('sites')
  @ApiOperation({ summary: 'The websites assigned to you' })
  listSites(@CurrentClient() client: ClientPrincipal) {
    return this.portal.listSites(client);
  }

  @Get('sites/:id')
  @ApiOperation({ summary: 'One website, with its recent panel access activity' })
  getSite(@Param('id', ParseUUIDPipe) id: string, @CurrentClient() client: ClientPrincipal) {
    return this.portal.getSite(client, id);
  }

  @Post('sites/:id/panel-session')
  @HttpCode(200)
  @RequireClientCapabilities(CLIENT_CAPABILITIES.PANEL_LAUNCH)
  @Throttle({ default: { limit: 20, ttl: 5 * 60_000 } })
  @ApiZodBody(PanelSessionDto)
  @ApiOperation({ summary: 'Open the hosting panel: returns a one-time cPanel URL where available' })
  openPanel(@Param('id', ParseUUIDPipe) id: string, @Body() body: PanelSessionDto, @CurrentClient() client: ClientPrincipal, @Req() req: AppRequest) {
    return this.portal.openPanel(client, id, body.reason ?? null, requestMeta(req));
  }

  @Post('sites/:id/credentials')
  @HttpCode(200)
  @RequireClientCapabilities(CLIENT_CAPABILITIES.CREDENTIALS_REVEAL)
  // Deliberately tight: revealing a credential is rare and should never be scriptable in bulk.
  @Throttle({ default: { limit: 5, ttl: 15 * 60_000 } })
  @ApiZodBody(RevealCredentialsDto)
  @ApiOperation({ summary: 'Reveal the stored panel credentials after re-entering your password (audited)' })
  revealCredentials(@Param('id', ParseUUIDPipe) id: string, @Body() body: RevealCredentialsDto, @CurrentClient() client: ClientPrincipal, @Req() req: AppRequest) {
    return this.portal.revealCredentials(client, id, body, requestMeta(req));
  }

  // ---------------------------------------------------------------- support

  @Post('support-requests')
  @HttpCode(201)
  @RequireClientCapabilities(CLIENT_CAPABILITIES.SUPPORT_REQUEST)
  @Throttle({ default: { limit: 5, ttl: 10 * 60_000 } })
  @ApiZodBody(SupportRequestDto)
  @ApiOperation({ summary: 'Send a support or change request to the ASVA team' })
  support(@Body() body: SupportRequestDto, @CurrentClient() client: ClientPrincipal) {
    return this.portal.submitSupportRequest(client, body);
  }
}

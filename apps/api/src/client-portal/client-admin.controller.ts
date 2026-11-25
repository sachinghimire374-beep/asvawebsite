import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  clientAccountQuerySchema,
  clientAccountSchema,
  clientSiteAccessSchema,
  clientSiteSchema,
  clientSiteSecretsSchema,
  clientUserInviteSchema,
  clientUserUpdateSchema,
  inquiryConversionSchema,
  listQuerySchema,
  PERMISSIONS,
} from '@asva/shared';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import { requestMeta, type AppRequest, type Principal } from '../common/types.js';
import { ApiZodBody, ApiZodQuery, createZodDto } from '../common/zod.js';
import { ClientAdminService } from './client-admin.service.js';

class AccountDto extends createZodDto(clientAccountSchema) {}
class AccountQueryDto extends createZodDto(clientAccountQuerySchema) {}
class InviteDto extends createZodDto(clientUserInviteSchema) {}
class UserUpdateDto extends createZodDto(clientUserUpdateSchema) {}
class SiteDto extends createZodDto(clientSiteSchema) {}
class SecretsDto extends createZodDto(clientSiteSecretsSchema) {}
class SiteAccessDto extends createZodDto(clientSiteAccessSchema) {}
class ListQueryDto extends createZodDto(listQuerySchema) {}
class ConversionDto extends createZodDto(inquiryConversionSchema) {}

/**
 * Admin-side management of client portal accounts, their users and their websites.
 *
 * Writing a hosting credential needs `client-secrets.manage` on top of `clients.manage`, so the
 * people who onboard clients are not automatically the people who hold their hosting secrets.
 */
@ApiTags('Client portal (admin)')
@Controller('admin/clients')
export class ClientAdminController {
  constructor(private readonly clients: ClientAdminService) {}

  // ---------------------------------------------------------------- conversion

  /**
   * Creates an account, its first website and an OWNER login from a won project inquiry.
   * Needs the website permission too, because it provisions a site in the same call.
   */
  @Post('from-inquiry/:inquiryId')
  @RequirePermissions(PERMISSIONS.CLIENTS_MANAGE, PERMISSIONS.CLIENT_SITES_MANAGE)
  @ApiZodBody(ConversionDto)
  @ApiOperation({ summary: 'Convert a won project inquiry into a portal client with a website and an invited owner' })
  convertInquiry(
    @Param('inquiryId', ParseUUIDPipe) inquiryId: string,
    @Body() body: ConversionDto,
    @CurrentUser() user: Principal,
    @Req() req: AppRequest,
  ) {
    return this.clients.convertInquiry(inquiryId, body, user, requestMeta(req));
  }

  // ---------------------------------------------------------------- accounts

  @Get()
  @RequirePermissions(PERMISSIONS.CLIENTS_MANAGE)
  @ApiZodQuery(AccountQueryDto)
  @ApiOperation({ summary: 'List client accounts' })
  list(@Query() query: AccountQueryDto) {
    return this.clients.listAccounts(query);
  }

  @Get('managers')
  @RequirePermissions(PERMISSIONS.CLIENTS_MANAGE)
  @ApiOperation({ summary: 'Active Client Managers who can be assigned client accounts' })
  managers() {
    return this.clients.listAssignableManagers();
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.CLIENTS_MANAGE)
  @ApiOperation({ summary: 'One client account with its portal users and websites' })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.clients.getAccount(id);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.CLIENTS_MANAGE)
  @ApiZodBody(AccountDto)
  @ApiOperation({ summary: 'Create a client account' })
  create(@Body() body: AccountDto, @CurrentUser() user: Principal, @Req() req: AppRequest) {
    return this.clients.createAccount(body, user, requestMeta(req));
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.CLIENTS_MANAGE)
  @ApiZodBody(AccountDto)
  @ApiOperation({ summary: 'Edit a client account; suspending it signs out all of its users' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: AccountDto, @CurrentUser() user: Principal, @Req() req: AppRequest) {
    return this.clients.updateAccount(id, body, user, requestMeta(req));
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.CLIENTS_MANAGE)
  @ApiOperation({ summary: 'Delete a client account, its portal users, websites and stored secrets' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal, @Req() req: AppRequest) {
    await this.clients.removeAccount(id, user, requestMeta(req));
  }

  // ---------------------------------------------------------------- portal users

  @Post(':id/users')
  @RequirePermissions(PERMISSIONS.CLIENTS_MANAGE)
  @ApiZodBody(InviteDto)
  @ApiOperation({ summary: 'Invite a portal user to this account and email them a set-password link' })
  invite(@Param('id', ParseUUIDPipe) id: string, @Body() body: InviteDto, @CurrentUser() user: Principal, @Req() req: AppRequest) {
    return this.clients.inviteUser(id, body, user, requestMeta(req));
  }

  @Patch('users/:userId')
  @RequirePermissions(PERMISSIONS.CLIENTS_MANAGE)
  @ApiZodBody(UserUpdateDto)
  @ApiOperation({ summary: 'Edit a portal user; deactivating or changing the role ends their sessions' })
  updateUser(@Param('userId', ParseUUIDPipe) userId: string, @Body() body: UserUpdateDto, @CurrentUser() user: Principal, @Req() req: AppRequest) {
    return this.clients.updateUser(userId, body, user, requestMeta(req));
  }

  @Delete('users/:userId')
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.CLIENTS_MANAGE)
  @ApiOperation({ summary: 'Delete a portal user' })
  async removeUser(@Param('userId', ParseUUIDPipe) userId: string, @CurrentUser() user: Principal, @Req() req: AppRequest) {
    await this.clients.removeUser(userId, user, requestMeta(req));
  }

  @Post('users/:userId/resend-link')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CLIENTS_MANAGE)
  @ApiOperation({ summary: 'Email a fresh invitation or password reset link' })
  resend(@Param('userId', ParseUUIDPipe) userId: string, @CurrentUser() user: Principal, @Req() req: AppRequest) {
    return this.clients.resendInvite(userId, user, requestMeta(req));
  }

  @Put('users/:userId/site-access')
  @RequirePermissions(PERMISSIONS.CLIENTS_MANAGE)
  @ApiZodBody(SiteAccessDto)
  @ApiOperation({ summary: 'Grant or re-scope one website for one portal user' })
  grant(@Param('userId', ParseUUIDPipe) userId: string, @Body() body: SiteAccessDto, @CurrentUser() user: Principal, @Req() req: AppRequest) {
    return this.clients.setSiteAccess(userId, body, user, requestMeta(req));
  }

  @Delete('users/:userId/site-access/:siteId')
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.CLIENTS_MANAGE)
  @ApiOperation({ summary: 'Revoke one website from one portal user' })
  async revoke(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('siteId', ParseUUIDPipe) siteId: string,
    @CurrentUser() user: Principal,
    @Req() req: AppRequest,
  ) {
    await this.clients.revokeSiteAccess(userId, siteId, user, requestMeta(req));
  }

  // ---------------------------------------------------------------- websites

  @Post(':id/sites')
  @RequirePermissions(PERMISSIONS.CLIENT_SITES_MANAGE)
  @ApiZodBody(SiteDto)
  @ApiOperation({ summary: 'Add a website to a client account' })
  createSite(@Param('id', ParseUUIDPipe) id: string, @Body() body: SiteDto, @CurrentUser() user: Principal, @Req() req: AppRequest) {
    return this.clients.createSite(id, body, user, requestMeta(req));
  }

  @Patch('sites/:siteId')
  @RequirePermissions(PERMISSIONS.CLIENT_SITES_MANAGE)
  @ApiZodBody(SiteDto)
  @ApiOperation({ summary: 'Edit a website' })
  updateSite(@Param('siteId', ParseUUIDPipe) siteId: string, @Body() body: SiteDto, @CurrentUser() user: Principal, @Req() req: AppRequest) {
    return this.clients.updateSite(siteId, body, user, requestMeta(req));
  }

  @Delete('sites/:siteId')
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.CLIENT_SITES_MANAGE)
  @ApiOperation({ summary: 'Remove a website and its stored secrets' })
  async removeSite(@Param('siteId', ParseUUIDPipe) siteId: string, @CurrentUser() user: Principal, @Req() req: AppRequest) {
    await this.clients.removeSite(siteId, user, requestMeta(req));
  }

  @Put('sites/:siteId/secrets')
  @RequirePermissions(PERMISSIONS.CLIENT_SECRETS_MANAGE)
  @ApiZodBody(SecretsDto)
  @ApiOperation({ summary: 'Set or clear the encrypted panel credentials (write-only; never read back)' })
  setSecrets(@Param('siteId', ParseUUIDPipe) siteId: string, @Body() body: SecretsDto, @CurrentUser() user: Principal, @Req() req: AppRequest) {
    return this.clients.setSiteSecrets(siteId, body, user, requestMeta(req));
  }

  @Get('sites/:siteId/access-log')
  @RequirePermissions(PERMISSIONS.CLIENT_SITES_MANAGE)
  @ApiZodQuery(ListQueryDto)
  @ApiOperation({ summary: 'Who opened this websiteâ€™s panel, when, and why' })
  accessLog(@Param('siteId', ParseUUIDPipe) siteId: string, @Query() query: ListQueryDto) {
    return this.clients.siteAccessLog(siteId, query);
  }
}

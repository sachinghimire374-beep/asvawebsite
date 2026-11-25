import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  clientAccountQuerySchema,
  clientManagerAccountUpdateSchema,
  clientManagerActivityQuerySchema,
  clientManagerNoteSchema,
  clientSiteSchema,
  PERMISSIONS,
} from '@asva/shared';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import { requestMeta, type AppRequest, type Principal } from '../common/types.js';
import { ApiZodBody, ApiZodQuery, createZodDto } from '../common/zod.js';
import { ClientManagerService } from './client-manager.service.js';

class ManagerClientQueryDto extends createZodDto(clientAccountQuerySchema) {}
class ManagerAccountUpdateDto extends createZodDto(clientManagerAccountUpdateSchema) {}
class ManagerNoteDto extends createZodDto(clientManagerNoteSchema) {}
class ManagerSiteUpdateDto extends createZodDto(clientSiteSchema) {}
class ManagerActivityQueryDto extends createZodDto(clientManagerActivityQuerySchema) {}

/**
 * Client Manager portal endpoints.
 *
 * Requires `assigned-clients.manage` permission (granted to the `CLIENT_MANAGER` role).
 * Every handler delegates to `ClientManagerService`, which enforces `assignedManagerId === user.id`
 * on the server so a manager can never view or modify unassigned clients or another manager's clients.
 */
@ApiTags('Client Manager portal')
@Controller('client-manager')
@RequirePermissions(PERMISSIONS.ASSIGNED_CLIENTS_MANAGE)
export class ClientManagerController {
  constructor(private readonly managerService: ClientManagerService) {}

  @Get('dashboard')
  @ApiOperation({ summary: 'Overview metrics, status breakdown and recent activity for the signed-in Client Manager' })
  dashboard(@CurrentUser() user: Principal) {
    return this.managerService.getDashboard(user);
  }

  @Get('clients')
  @ApiZodQuery(ManagerClientQueryDto)
  @ApiOperation({ summary: 'List client accounts assigned to the signed-in Client Manager' })
  listClients(@Query() query: ManagerClientQueryDto, @CurrentUser() user: Principal) {
    return this.managerService.listClients(user, query);
  }

  @Get('clients/:id')
  @ApiOperation({ summary: 'Details, websites, portal users and activity history for an assigned client account' })
  getClient(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.managerService.getClient(id, user);
  }

  @Patch('clients/:id')
  @ApiZodBody(ManagerAccountUpdateDto)
  @ApiOperation({ summary: 'Update status, contact details or notes on an assigned client account' })
  updateClient(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ManagerAccountUpdateDto,
    @CurrentUser() user: Principal,
    @Req() req: AppRequest,
  ) {
    return this.managerService.updateClient(id, body, user, requestMeta(req));
  }

  @Post('clients/:id/notes')
  @ApiZodBody(ManagerNoteDto)
  @ApiOperation({ summary: 'Add a timestamped internal note and activity log entry to an assigned client account' })
  addNote(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ManagerNoteDto,
    @CurrentUser() user: Principal,
    @Req() req: AppRequest,
  ) {
    return this.managerService.addNote(id, body, user, requestMeta(req));
  }

  @Patch('clients/:id/sites/:siteId')
  @ApiZodBody(ManagerSiteUpdateDto)
  @ApiOperation({ summary: 'Update website status or details for an assigned client account' })
  updateSite(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('siteId', ParseUUIDPipe) siteId: string,
    @Body() body: ManagerSiteUpdateDto,
    @CurrentUser() user: Principal,
    @Req() req: AppRequest,
  ) {
    return this.managerService.updateSite(id, siteId, body, user, requestMeta(req));
  }

  @Get('activity')
  @ApiZodQuery(ManagerActivityQueryDto)
  @ApiOperation({ summary: 'Activity log across all clients assigned to the signed-in Client Manager' })
  activity(@Query() query: ManagerActivityQueryDto, @CurrentUser() user: Principal) {
    return this.managerService.listActivity(user, query);
  }
}

import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ClientAdminController } from './client-admin.controller.js';
import { ClientAdminService } from './client-admin.service.js';
import { ClientAuthService } from './client-auth.service.js';
import { ClientAuthGuard } from './client-guards.js';
import { ClientPortalController } from './client-portal.controller.js';
import { ClientPortalService } from './client-portal.service.js';
import { PanelService } from './panel.service.js';
import { SecretBox } from './secret-box.js';

/**
 * The client portal: its own identity system (ClientUser/ClientSession), the websites assigned to
 * each client, and the hosting-panel access flows. ClientAuthGuard is registered globally but only
 * acts on handlers marked `@ClientRoute()`.
 */
@Module({
  controllers: [ClientPortalController, ClientAdminController],
  providers: [SecretBox, PanelService, ClientAuthService, ClientPortalService, ClientAdminService, { provide: APP_GUARD, useClass: ClientAuthGuard }],
  exports: [ClientAuthService, SecretBox],
})
export class ClientPortalModule {}

import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';

import { AuditAction, AuditResource, Permission, type UnblockBadActorResponse } from '@bookorbit/types';

import { Auditable } from '../../common/decorators/auditable.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { InteractiveOnly } from '../../common/decorators/api-key-policy.decorator';
import { ForbidPermission } from '../../common/decorators/forbid-permission.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { BadActorProtectionService } from '../../common/services/bad-actor-protection.service';
import { UnblockBadActorDto } from './dto/unblock-bad-actor.dto';

@Controller('security/bad-actors')
@InteractiveOnly()
@RequirePermission(Permission.ManageAppSettings)
@ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot manage abuse protection')
export class BadActorController {
  constructor(private readonly protection: BadActorProtectionService) {}

  @Get()
  getStatus() {
    return this.protection.getStatus();
  }

  @Post('unblock')
  @HttpCode(HttpStatus.OK)
  @Auditable({
    action: AuditAction.BadActorUnblock,
    resource: AuditResource.Security,
    description: (_req, responseBody) => {
      const result = responseBody as UnblockBadActorResponse;
      return `Manually unblocked IP ${result.ip}`;
    },
    getMeta: (_req, responseBody) => {
      const result = responseBody as UnblockBadActorResponse;
      return { ip: result.ip };
    },
    when: (_req, responseBody) => (responseBody as UnblockBadActorResponse).unblocked,
  })
  unblock(@Body() dto: UnblockBadActorDto, @CurrentUser() user: RequestUser) {
    return this.protection.unblock(dto.ip, user.username);
  }
}

import { Module } from '@nestjs/common';

import { CommonModule } from '../../common/common.module';
import { AuditModule } from '../audit/audit.module';
import { BadActorAuditListener } from './bad-actor-audit.listener';
import { BadActorController } from './bad-actor.controller';

@Module({
  imports: [CommonModule, AuditModule],
  controllers: [BadActorController],
  providers: [BadActorAuditListener],
})
export class SecurityModule {}

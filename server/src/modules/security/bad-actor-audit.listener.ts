import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

import { AuditAction, AuditResource } from '@bookorbit/types';

import { BAD_ACTOR_BLOCKED_EVENT, BadActorProtectionService, type BadActorBlockedEvent } from '../../common/services/bad-actor-protection.service';
import { AUDIT_EVENT, AuditEventsService } from '../audit/audit-events.service';

@Injectable()
export class BadActorAuditListener implements OnModuleInit, OnModuleDestroy {
  private readonly onBlocked: (event: BadActorBlockedEvent) => void;

  constructor(
    private readonly protection: BadActorProtectionService,
    private readonly auditEvents: AuditEventsService,
  ) {
    this.onBlocked = (event) => {
      this.auditEvents.emit(AUDIT_EVENT, {
        userId: null,
        actorUsername: 'system',
        action: AuditAction.BadActorBlock,
        resource: AuditResource.Security,
        description: `Automatically blocked IP ${event.ip} (${event.reason.replaceAll('_', ' ')})`,
        ip: event.ip,
        meta: {
          reason: event.reason,
          durationMs: event.durationMs,
          strikes: event.strikes,
          blockedAt: new Date(event.blockedAt).toISOString(),
          blockedUntil: new Date(event.blockedUntil).toISOString(),
        },
      });
    };
  }

  onModuleInit(): void {
    this.protection.on(BAD_ACTOR_BLOCKED_EVENT, this.onBlocked);
  }

  onModuleDestroy(): void {
    this.protection.off(BAD_ACTOR_BLOCKED_EVENT, this.onBlocked);
  }
}

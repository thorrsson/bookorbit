import { Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';

import { AuditAction, AuditResource } from '@bookorbit/types';

import { badActorConfig } from '../../config/config';
import { BadActorProtectionService } from '../../common/services/bad-actor-protection.service';
import { AUDIT_EVENT, AuditEventsService } from '../audit/audit-events.service';
import { BadActorAuditListener } from './bad-actor-audit.listener';

type BadActorSettings = ConfigType<typeof badActorConfig>;

function makeService(overrides: Partial<BadActorSettings> = {}): BadActorProtectionService {
  const config: BadActorSettings = {
    enabled: true,
    allowlist: [],
    windowMs: 60_000,
    authFailureLimit: 1,
    notFoundLimit: 3,
    requestLimit: 10,
    baseBlockMs: 60_000,
    maxBlockMs: 300_000,
    ...overrides,
  };
  return new BadActorProtectionService(config);
}

describe('BadActorAuditListener', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes an audit event when the protection service blocks an address', () => {
    const protection = makeService();
    const auditEvents = new AuditEventsService();
    const emit = vi.spyOn(auditEvents, 'emit');
    const listener = new BadActorAuditListener(protection, auditEvents);
    listener.onModuleInit();

    protection.recordAuthFailure('203.0.113.10');

    expect(emit).toHaveBeenCalledWith(
      AUDIT_EVENT,
      expect.objectContaining({
        userId: null,
        actorUsername: 'system',
        action: AuditAction.BadActorBlock,
        resource: AuditResource.Security,
        description: 'Automatically blocked IP 203.0.113.10 (auth failure)',
        ip: '203.0.113.10',
        meta: expect.objectContaining({
          reason: 'auth_failure',
          durationMs: 60_000,
          strikes: 1,
        }),
      }),
    );
  });

  it('stops listening after module destroy', () => {
    const protection = makeService();
    const auditEvents = new AuditEventsService();
    const emit = vi.spyOn(auditEvents, 'emit');
    const listener = new BadActorAuditListener(protection, auditEvents);
    listener.onModuleInit();
    listener.onModuleDestroy();

    protection.recordAuthFailure('203.0.113.10');

    expect(emit).not.toHaveBeenCalled();
  });
});

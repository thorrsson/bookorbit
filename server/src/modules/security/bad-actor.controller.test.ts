import { AuditAction, AuditResource, Permission, type BadActorProtectionStatus, type UnblockBadActorResponse } from '@bookorbit/types';

import { AUDITABLE_KEY, type AuditableOptions } from '../../common/decorators/auditable.decorator';
import { INTERACTIVE_ONLY_KEY } from '../../common/decorators/api-key-policy.decorator';
import { FORBIDDEN_PERMISSION_KEY } from '../../common/decorators/forbid-permission.decorator';
import { PERMISSION_KEY } from '../../common/decorators/require-permission.decorator';
import type { BadActorProtectionService } from '../../common/services/bad-actor-protection.service';
import type { RequestUser } from '../../common/types/request-user';
import { BadActorController } from './bad-actor.controller';

function makeController() {
  const protection = { getStatus: vi.fn(), unblock: vi.fn() };
  return { controller: new BadActorController(protection as unknown as BadActorProtectionService), protection };
}

describe('BadActorController', () => {
  it('requires app settings permission, interactive sessions and a non-demo account', () => {
    expect(Reflect.getMetadata(PERMISSION_KEY, BadActorController)).toBe(Permission.ManageAppSettings);
    expect(Reflect.getMetadata(INTERACTIVE_ONLY_KEY, BadActorController)).toBe(true);
    expect(Reflect.getMetadata(FORBIDDEN_PERMISSION_KEY, BadActorController)).toMatchObject({
      permission: Permission.DemoRestricted,
    });
  });

  it('returns protection status', () => {
    const { controller, protection } = makeController();
    const status = { enabled: true } as BadActorProtectionStatus;
    protection.getStatus.mockReturnValue(status);

    expect(controller.getStatus()).toBe(status);
  });

  it('delegates manual unblocking with the acting username', () => {
    const { controller, protection } = makeController();
    const result: UnblockBadActorResponse = { ip: '203.0.113.10', unblocked: true };
    protection.unblock.mockReturnValue(result);
    const user = { id: 1, username: 'admin' } as RequestUser;

    expect(controller.unblock({ ip: '203.0.113.10' }, user)).toEqual(result);
    expect(protection.unblock).toHaveBeenCalledWith('203.0.113.10', 'admin');
  });

  it('audits only successful unblocks', () => {
    const options = Reflect.getMetadata(AUDITABLE_KEY, BadActorController.prototype.unblock) as AuditableOptions;
    const req = {} as never;

    expect(options.action).toBe(AuditAction.BadActorUnblock);
    expect(options.resource).toBe(AuditResource.Security);
    expect(options.when?.(req, { ip: '203.0.113.10', unblocked: true })).toBe(true);
    expect(options.when?.(req, { ip: '203.0.113.10', unblocked: false })).toBe(false);
    expect(options.description(req, { ip: '203.0.113.10', unblocked: true })).toBe('Manually unblocked IP 203.0.113.10');
    expect(options.getMeta?.(req, { ip: '203.0.113.10', unblocked: true })).toEqual({ ip: '203.0.113.10' });
  });
});

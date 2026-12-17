import { Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';

import { badActorConfig } from '../../config/config';
import { BAD_ACTOR_BLOCKED_EVENT, BadActorProtectionService, type BadActorBlockedEvent } from './bad-actor-protection.service';

type BadActorSettings = ConfigType<typeof badActorConfig>;

function makeService(overrides: Partial<BadActorSettings> = {}): BadActorProtectionService {
  const config: BadActorSettings = {
    enabled: true,
    allowlist: [],
    windowMs: 60_000,
    authFailureLimit: 3,
    notFoundLimit: 3,
    requestLimit: 10,
    baseBlockMs: 60_000,
    maxBlockMs: 300_000,
    ...overrides,
  };
  return new BadActorProtectionService(config);
}

describe('BadActorProtectionService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('never blocks when disabled', () => {
    const service = makeService({ enabled: false });

    for (let i = 0; i < 20; i++) {
      service.recordAuthFailure('203.0.113.10');
      service.recordNotFound('203.0.113.10');
    }
    for (let i = 0; i < 20; i++) {
      expect(service.inspectRequest('203.0.113.10')).toEqual({ blocked: false, retryAfterSeconds: 0 });
    }
  });

  it('blocks an address after repeated auth failures and isolates other addresses', () => {
    const service = makeService();

    service.recordAuthFailure('203.0.113.10');
    service.recordAuthFailure('203.0.113.10');
    expect(service.inspectRequest('203.0.113.10').blocked).toBe(false);

    service.recordAuthFailure('203.0.113.10');
    const blocked = service.inspectRequest('203.0.113.10');
    expect(blocked).toMatchObject({ blocked: true, retryAfterSeconds: 60, reason: 'auth_failure' });
    expect(service.inspectRequest('203.0.113.11')).toEqual({ blocked: false, retryAfterSeconds: 0 });
  });

  it('blocks an address after repeated unmatched routes', () => {
    const service = makeService();

    service.recordNotFound('203.0.113.10');
    service.recordNotFound('203.0.113.10');
    expect(service.inspectRequest('203.0.113.10').blocked).toBe(false);

    service.recordNotFound('203.0.113.10');
    expect(service.inspectRequest('203.0.113.10')).toMatchObject({ blocked: true, reason: 'not_found' });
  });

  it('blocks the request that crosses the request rate limit', () => {
    const service = makeService({ requestLimit: 3 });

    expect(service.inspectRequest('203.0.113.10').blocked).toBe(false);
    expect(service.inspectRequest('203.0.113.10').blocked).toBe(false);
    expect(service.inspectRequest('203.0.113.10')).toMatchObject({ blocked: true, retryAfterSeconds: 60, reason: 'request_rate' });
    expect(service.inspectRequest('203.0.113.10').blocked).toBe(true);
  });

  it('expires blocks and resets the counting window', () => {
    const service = makeService({ baseBlockMs: 10_000 });

    for (let i = 0; i < 3; i++) service.recordAuthFailure('203.0.113.10');
    expect(service.inspectRequest('203.0.113.10')).toMatchObject({ blocked: true, retryAfterSeconds: 10 });

    vi.advanceTimersByTime(4_000);
    expect(service.inspectRequest('203.0.113.10').retryAfterSeconds).toBe(6);

    vi.advanceTimersByTime(6_000);
    expect(service.inspectRequest('203.0.113.10').blocked).toBe(false);
    service.recordAuthFailure('203.0.113.10');
    expect(service.inspectRequest('203.0.113.10').blocked).toBe(false);
  });

  it('resets counters once the observation window passes', () => {
    const service = makeService({ authFailureLimit: 3 });

    service.recordAuthFailure('203.0.113.10');
    service.recordAuthFailure('203.0.113.10');
    vi.advanceTimersByTime(60_000);
    service.recordAuthFailure('203.0.113.10');
    expect(service.inspectRequest('203.0.113.10').blocked).toBe(false);

    service.recordAuthFailure('203.0.113.10');
    service.recordAuthFailure('203.0.113.10');
    expect(service.inspectRequest('203.0.113.10').blocked).toBe(true);
  });

  it('does not extend an active block on further failures', () => {
    const service = makeService({ baseBlockMs: 10_000 });

    for (let i = 0; i < 3; i++) service.recordAuthFailure('203.0.113.10');
    vi.advanceTimersByTime(5_000);
    for (let i = 0; i < 10; i++) service.recordAuthFailure('203.0.113.10');

    expect(service.inspectRequest('203.0.113.10').retryAfterSeconds).toBe(5);
  });

  it('escalates repeated blocks within the escalation window and caps at the maximum', () => {
    const service = makeService({ authFailureLimit: 1, baseBlockMs: 10_000, maxBlockMs: 25_000 });

    service.recordAuthFailure('203.0.113.10');
    expect(service.inspectRequest('203.0.113.10').retryAfterSeconds).toBe(10);

    vi.advanceTimersByTime(10_000);
    service.recordAuthFailure('203.0.113.10');
    expect(service.inspectRequest('203.0.113.10').retryAfterSeconds).toBe(20);

    vi.advanceTimersByTime(20_000);
    service.recordAuthFailure('203.0.113.10');
    expect(service.inspectRequest('203.0.113.10').retryAfterSeconds).toBe(25);

    vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1);
    service.recordAuthFailure('203.0.113.10');
    expect(service.inspectRequest('203.0.113.10').retryAfterSeconds).toBe(10);
  });

  it('never blocks allowlisted addresses, including CIDR and IPv6 ranges', () => {
    const service = makeService({ allowlist: ['10.0.0.0/8', '192.0.2.5', '2001:db8::/32', '::1'] });

    for (const ip of ['10.20.30.40', '192.0.2.5', '2001:db8::42', '::1']) {
      for (let i = 0; i < 20; i++) {
        service.recordAuthFailure(ip);
        service.recordNotFound(ip);
      }
      expect(service.inspectRequest(ip).blocked).toBe(false);
    }

    for (let i = 0; i < 3; i++) service.recordAuthFailure('203.0.113.10');
    expect(service.inspectRequest('203.0.113.10').blocked).toBe(true);
  });

  it('ignores malformed allowlist entries instead of failing startup', () => {
    const service = makeService({ allowlist: ['not-an-ip', '10.0.0.0/99', '10.0.0.1/24/1'] });

    for (let i = 0; i < 3; i++) service.recordAuthFailure('192.0.2.10');
    expect(service.inspectRequest('192.0.2.10').blocked).toBe(true);
  });

  it('treats IPv4-mapped IPv6 addresses as their IPv4 address', () => {
    const service = makeService({ authFailureLimit: 1 });

    service.recordAuthFailure('::ffff:203.0.113.10');
    expect(service.inspectRequest('203.0.113.10').blocked).toBe(true);
  });

  it('shares a bucket for requests with no address', () => {
    const service = makeService({ authFailureLimit: 1 });

    service.recordAuthFailure(undefined);
    expect(service.inspectRequest(undefined).blocked).toBe(true);
  });

  it('bounds tracked addresses and evicts dormant entries', () => {
    const service = makeService({ requestLimit: 1_000_000, windowMs: 1_000 });

    for (let i = 0; i < 10_005; i++) {
      service.inspectRequest(`10.0.${Math.floor(i / 256)}.${i % 256}`);
    }
    const clients = (service as unknown as { clients: Map<string, unknown> }).clients;
    expect(clients.size).toBe(10_000);

    vi.advanceTimersByTime(1_000);
    service.inspectRequest('198.51.100.1');
    expect(clients.size).toBe(10_000);
    expect(clients.has('10.0.0.0')).toBe(false);
    expect(clients.has('198.51.100.1')).toBe(true);
  });

  it('emits block events and exposes active blocks, history and limits', () => {
    const service = makeService({ authFailureLimit: 1, baseBlockMs: 60_000, allowlist: ['192.0.2.5'] });
    const events: BadActorBlockedEvent[] = [];
    service.on(BAD_ACTOR_BLOCKED_EVENT, (event: BadActorBlockedEvent) => events.push(event));
    const now = Date.now();

    service.recordAuthFailure('203.0.113.10');

    expect(events).toEqual([
      {
        ip: '203.0.113.10',
        reason: 'auth_failure',
        blockedAt: now,
        blockedUntil: now + 60_000,
        durationMs: 60_000,
        strikes: 1,
      },
    ]);

    const status = service.getStatus();
    expect(status.enabled).toBe(true);
    expect(status.config).toMatchObject({
      windowSeconds: 60,
      authFailureLimit: 1,
      notFoundLimit: 3,
      requestLimit: 10,
      baseBlockSeconds: 60,
      maxBlockSeconds: 300,
      escalationWindowSeconds: 86_400,
      allowlist: ['192.0.2.5'],
    });
    expect(status.summary).toEqual({ activeBlocks: 1, trackedClients: 1, blocksSinceStart: 1, manualUnblocksSinceStart: 0 });
    expect(status.active).toEqual([
      {
        ip: '203.0.113.10',
        reason: 'auth_failure',
        blockedAt: new Date(now).toISOString(),
        blockedUntil: new Date(now + 60_000).toISOString(),
        retryAfterSeconds: 60,
        strikes: 1,
        authFailures: 1,
        notFoundHits: 0,
        requests: 0,
        lastSeenAt: new Date(now).toISOString(),
      },
    ]);
    expect(status.history).toEqual([
      {
        id: 1,
        ip: '203.0.113.10',
        reason: 'auth_failure',
        blockedAt: new Date(now).toISOString(),
        blockedUntil: new Date(now + 60_000).toISOString(),
        durationMs: 60_000,
        strikes: 1,
        status: 'active',
        unblockedAt: null,
        unblockedBy: null,
      },
    ]);
  });

  it('manually unblocks an active address and records who did it', () => {
    const service = makeService({ authFailureLimit: 1, baseBlockMs: 60_000 });
    service.recordAuthFailure('203.0.113.10');
    expect(service.inspectRequest('203.0.113.10').blocked).toBe(true);

    expect(service.unblock(' 203.0.113.10 ', 'admin')).toEqual({ ip: '203.0.113.10', unblocked: true });
    expect(service.inspectRequest('203.0.113.10').blocked).toBe(false);

    const status = service.getStatus();
    expect(status.summary).toMatchObject({ activeBlocks: 0, manualUnblocksSinceStart: 1 });
    expect(status.history[0]).toMatchObject({
      status: 'unblocked',
      unblockedBy: 'admin',
      unblockedAt: new Date(Date.now()).toISOString(),
    });
    expect(service.unblock('203.0.113.10', 'admin')).toEqual({ ip: '203.0.113.10', unblocked: false });
    expect(service.unblock('198.51.100.9', 'admin')).toEqual({ ip: '198.51.100.9', unblocked: false });
  });

  it('does not manually unblock while protection is disabled', () => {
    const service = makeService({ enabled: false, authFailureLimit: 1 });
    service.recordAuthFailure('203.0.113.10');

    expect(service.unblock('203.0.113.10', 'admin')).toEqual({ ip: '203.0.113.10', unblocked: false });
  });

  it('marks old blocks as expired in history', () => {
    const service = makeService({ authFailureLimit: 1, baseBlockMs: 1_000 });
    service.recordAuthFailure('203.0.113.10');

    vi.advanceTimersByTime(1_001);

    const status = service.getStatus();
    expect(status.summary.activeBlocks).toBe(0);
    expect(status.active).toEqual([]);
    expect(status.history[0]?.status).toBe('expired');
  });

  it('keeps only the most recent 100 blocks in history while counting all of them', () => {
    const service = makeService({ authFailureLimit: 1, baseBlockMs: 1_000 });

    for (let i = 0; i < 105; i++) {
      const ip = `10.0.${Math.floor(i / 256)}.${i % 256}`;
      service.recordAuthFailure(ip);
      service.unblock(ip, 'admin');
    }

    const status = service.getStatus();
    expect(status.history).toHaveLength(100);
    expect(status.history[0]?.id).toBe(105);
    expect(status.history.at(-1)?.id).toBe(6);
    expect(status.summary).toMatchObject({ blocksSinceStart: 105, manualUnblocksSinceStart: 105 });
  });
});

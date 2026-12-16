import Fastify from 'fastify';
import { Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { HttpAdapterHost } from '@nestjs/core';

import { badActorConfig } from '../../config/config';
import { BadActorProtectionInstaller } from './bad-actor-protection.installer';
import { BadActorProtectionService } from './bad-actor-protection.service';

type BadActorSettings = ConfigType<typeof badActorConfig>;

function makeService(overrides: Partial<BadActorSettings> = {}): BadActorProtectionService {
  const config: BadActorSettings = {
    enabled: true,
    allowlist: [],
    windowMs: 60_000,
    authFailureLimit: 3,
    notFoundLimit: 1,
    requestLimit: 10,
    baseBlockMs: 60_000,
    maxBlockMs: 300_000,
    ...overrides,
  };
  return new BadActorProtectionService(config);
}

function makeHost(instance: unknown): HttpAdapterHost {
  return { httpAdapter: { getInstance: () => instance } } as unknown as HttpAdapterHost;
}

describe('BadActorProtectionInstaller', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('installs the front-door hook on the Fastify instance during bootstrap', async () => {
    const app = Fastify({ logger: false });
    app.get('/ok', () => ({ ok: true }));
    try {
      const installer = new BadActorProtectionInstaller(makeHost(app), makeService({ notFoundLimit: 1 }));
      installer.onApplicationBootstrap();

      expect((await app.inject({ method: 'GET', url: '/missing' })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: '/ok' })).statusCode).toBe(429);
    } finally {
      await app.close();
    }
  });

  it('does nothing when protection is disabled', async () => {
    const app = Fastify({ logger: false });
    app.get('/ok', () => ({ ok: true }));
    try {
      const installer = new BadActorProtectionInstaller(makeHost(app), makeService({ enabled: false, notFoundLimit: 1 }));
      installer.onApplicationBootstrap();

      await app.inject({ method: 'GET', url: '/missing' });
      expect((await app.inject({ method: 'GET', url: '/ok' })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('ignores adapters that are not Fastify instances', () => {
    const installer = new BadActorProtectionInstaller(makeHost({}), makeService());
    expect(() => installer.onApplicationBootstrap()).not.toThrow();

    const missingAdapter = new BadActorProtectionInstaller({} as HttpAdapterHost, makeService());
    expect(() => missingAdapter.onApplicationBootstrap()).not.toThrow();
  });
});

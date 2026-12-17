import Fastify, { type FastifyInstance } from 'fastify';
import { Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';

import { API_KEY_PREFIX } from '@bookorbit/types';

import { badActorConfig } from '../../config/config';
import { BadActorProtectionService } from '../services/bad-actor-protection.service';
import { isCredentialFailure, registerBadActorProtection } from './bad-actor-protection.hook';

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

async function createApp(service: BadActorProtectionService): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, trustProxy: true });
  registerBadActorProtection(app, service);

  app.get('/ok', () => ({ ok: true }));
  app.post('/api/v1/auth/login', (_request, reply) => reply.code(401).send({ message: 'Invalid credentials' }));
  app.get('/api/v1/opds/libraries', (_request, reply) => reply.code(401).send({ message: 'Unauthorized' }));
  app.get('/api/v1/books/:id', (_request, reply) => reply.code(404).send({ message: 'Book not found' }));
  app.get('/api/v1/protected', (_request, reply) => reply.code(401).send({ message: 'Unauthorized' }));
  await app.ready();
  return app;
}

describe('bad actor protection hook', () => {
  let app: FastifyInstance | undefined;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    if (app !== undefined) await app.close();
    app = undefined;
    vi.restoreAllMocks();
  });

  it('blocks subsequent requests after repeated unmatched routes with a retry header and JSON body', async () => {
    app = await createApp(makeService({ notFoundLimit: 2 }));

    expect((await app.inject({ method: 'GET', url: '/missing-one' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/missing-two' })).statusCode).toBe(404);

    const blocked = await app.inject({ method: 'GET', url: '/ok?token=secret' });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBe('60');
    expect(blocked.json()).toMatchObject({
      statusCode: 429,
      message: 'Too many requests. Try again later.',
      path: '/ok?token=[REDACTED]',
      retryAfterSeconds: 60,
    });
    expect(blocked.json().requestId).toBeTruthy();
    expect(blocked.json().timestamp).toEqual(expect.any(String));
  });

  it('blocks after failed credential checks on login and OPDS routes', async () => {
    app = await createApp(makeService({ authFailureLimit: 3 }));

    expect((await app.inject({ method: 'POST', url: '/api/v1/auth/login' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/v1/auth/login' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/v1/opds/libraries' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/ok' })).statusCode).toBe(429);
  });

  it('does not count generic protected-route 401s or matched-route 404s as credential failures', async () => {
    app = await createApp(makeService({ authFailureLimit: 2, notFoundLimit: 2, requestLimit: 1_000 }));

    for (let i = 0; i < 20; i++) {
      expect((await app.inject({ method: 'GET', url: '/api/v1/protected' })).statusCode).toBe(401);
      expect((await app.inject({ method: 'GET', url: '/api/v1/books/123' })).statusCode).toBe(404);
    }

    expect((await app.inject({ method: 'GET', url: '/ok' })).statusCode).toBe(200);
  });

  it('counts 401 responses that presented an API key', async () => {
    app = await createApp(makeService({ authFailureLimit: 1 }));

    expect((await app.inject({ method: 'GET', url: '/api/v1/protected', headers: { 'x-api-key': 'bad-key' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/ok' })).statusCode).toBe(429);
  });

  it('allows allowlisted addresses to bypass all tracking', async () => {
    app = await createApp(makeService({ notFoundLimit: 1, allowlist: ['198.51.100.0/24'] }));

    for (let i = 0; i < 5; i++) {
      const response = await app.inject({ method: 'GET', url: '/missing', headers: { 'x-forwarded-for': '198.51.100.8' } });
      expect(response.statusCode).toBe(404);
    }

    await app.inject({ method: 'GET', url: '/missing', headers: { 'x-forwarded-for': '203.0.113.9' } });
    const blocked = await app.inject({ method: 'GET', url: '/ok', headers: { 'x-forwarded-for': '203.0.113.9' } });
    expect(blocked.statusCode).toBe(429);
  });

  it('tracks client addresses independently', async () => {
    app = await createApp(makeService({ notFoundLimit: 1 }));

    expect((await app.inject({ method: 'GET', url: '/missing', headers: { 'x-forwarded-for': '203.0.113.9' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/ok', headers: { 'x-forwarded-for': '203.0.113.9' } })).statusCode).toBe(429);
    expect((await app.inject({ method: 'GET', url: '/ok', headers: { 'x-forwarded-for': '203.0.113.10' } })).statusCode).toBe(200);
  });

  it('does not double count requests when registered twice on the same instance', async () => {
    const service = makeService({ requestLimit: 2 });
    app = await createApp(service);
    registerBadActorProtection(app, service);

    expect((await app.inject({ method: 'GET', url: '/ok' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/ok' })).statusCode).toBe(429);
  });

  it('is a no-op when protection is disabled', async () => {
    app = await createApp(makeService({ enabled: false, notFoundLimit: 1 }));

    for (let i = 0; i < 5; i++) {
      expect((await app.inject({ method: 'GET', url: '/missing' })).statusCode).toBe(404);
    }
    expect((await app.inject({ method: 'GET', url: '/ok' })).statusCode).toBe(200);
  });
});

describe('isCredentialFailure', () => {
  it.each([
    [401, '/api/v1/auth/login'],
    [401, '/api/v1/auth/magic-links/login'],
    [401, '/api/v1/auth/setup'],
    [403, '/api/v1/auth/setup'],
    [401, '/api/v1/auth/oidc/callback'],
    [400, '/api/v1/auth/reset-password'],
    [401, '/api/v1/auth/change-password'],
    [401, '/api/v1/opds/libraries'],
    [401, '/opds'],
    [401, '/api/v1/koreader/syncs/progress/book'],
    [401, '/koreader/users/auth'],
    [401, '/api/v1/kobo/token/v1/library/sync'],
    [401, '/api/kobo/token/v1/library/sync'],
  ])('classifies %s %s as a credential failure', (statusCode, url) => {
    expect(isCredentialFailure(statusCode, url, {})).toBe(true);
  });

  it.each([
    [401, '/api/v1/auth/refresh'],
    [401, '/api/v1/auth/me'],
    [401, '/api/v1/protected'],
    [404, '/api/v1/auth/login'],
    [403, '/api/v1/auth/login'],
    [200, '/api/v1/auth/login'],
  ])('does not classify %s %s as a credential failure', (statusCode, url) => {
    expect(isCredentialFailure(statusCode, url, {})).toBe(false);
  });

  it('classifies a 401 with an API key credential in either header', () => {
    expect(isCredentialFailure(401, '/anything', { 'x-api-key': 'key' })).toBe(true);
    expect(isCredentialFailure(401, '/anything', { authorization: `Bearer ${API_KEY_PREFIX}abc` })).toBe(true);
    expect(isCredentialFailure(401, '/anything', { authorization: 'Bearer eyJ.a.b' })).toBe(false);
  });
});

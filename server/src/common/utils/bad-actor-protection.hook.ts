import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { IncomingHttpHeaders } from 'node:http';

import { API_KEY_PREFIX } from '@bookorbit/types';

import type { BadActorProtectionService } from '../services/bad-actor-protection.service';
import { redactUrlCredentials } from './log-url.utils';

const REGISTERED_FASTIFY_INSTANCES = new WeakSet<object>();
const BLOCKED_REQUEST = Symbol('bookorbit.badActorBlocked');

const CREDENTIAL_FAILURE_PATHS = new Set([
  '/api/v1/auth/login',
  '/api/v1/auth/magic-links/login',
  '/api/v1/auth/setup',
  '/api/v1/auth/oidc/callback',
  '/api/v1/auth/reset-password',
  '/api/v1/auth/change-password',
]);

const CREDENTIAL_FAILURE_PREFIXES = ['/api/v1/opds', '/opds', '/api/v1/koreader', '/koreader', '/api/v1/kobo', '/api/kobo'];

type MarkedFastifyRequest = FastifyRequest & { [BLOCKED_REQUEST]?: true };

export function registerBadActorProtection(fastify: FastifyInstance, protection: BadActorProtectionService): void {
  if (REGISTERED_FASTIFY_INSTANCES.has(fastify)) return;
  REGISTERED_FASTIFY_INSTANCES.add(fastify);

  fastify.addHook('onRequest', (request, reply, done) => {
    const decision = protection.inspectRequest(request.ip);
    if (!decision.blocked) {
      done();
      return;
    }

    (request as MarkedFastifyRequest)[BLOCKED_REQUEST] = true;
    reply
      .code(429)
      .header('Retry-After', String(decision.retryAfterSeconds))
      .send({
        statusCode: 429,
        message: 'Too many requests. Try again later.',
        path: redactUrlCredentials(request.url),
        timestamp: new Date().toISOString(),
        requestId: request.id,
        retryAfterSeconds: decision.retryAfterSeconds,
      });
  });

  fastify.addHook('onResponse', (request, reply, done) => {
    try {
      if ((request as MarkedFastifyRequest)[BLOCKED_REQUEST]) return;
      if (request.is404) {
        protection.recordNotFound(request.ip);
        return;
      }
      if (isCredentialFailure(reply.statusCode, request.url, request.headers)) {
        protection.recordAuthFailure(request.ip);
      }
    } finally {
      done();
    }
  });
}

export function isCredentialFailure(statusCode: number, rawUrl: string, headers: IncomingHttpHeaders): boolean {
  if (statusCode === 404) return false;
  const pathname = pathnameOf(rawUrl);

  if (statusCode === 401 && hasPresentedApiKey(headers)) return true;
  if (statusCode === 403 && pathname === '/api/v1/auth/setup') return true;
  if (statusCode === 400 && pathname === '/api/v1/auth/reset-password') return true;
  if (statusCode !== 401) return false;

  if (CREDENTIAL_FAILURE_PATHS.has(pathname)) return true;
  return CREDENTIAL_FAILURE_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

function pathnameOf(rawUrl: string): string {
  const withoutQuery = rawUrl.split(/[?#]/, 1)[0] ?? rawUrl;
  return withoutQuery.length > 1 && withoutQuery.endsWith('/') ? withoutQuery.slice(0, -1) : withoutQuery;
}

function hasPresentedApiKey(headers: IncomingHttpHeaders): boolean {
  const header = headers['x-api-key'];
  if (Array.isArray(header) ? header.length > 0 : Boolean(header?.trim())) return true;

  const authorization = headers.authorization;
  if (typeof authorization !== 'string') return false;
  const bearer = /^Bearer\s+(\S+)/i.exec(authorization.trim())?.[1];
  return bearer?.startsWith(API_KEY_PREFIX) ?? false;
}

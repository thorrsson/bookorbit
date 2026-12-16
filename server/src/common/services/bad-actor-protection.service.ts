import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { BlockList, isIP } from 'node:net';

import { badActorConfig } from '../../config/config';
import { sanitizeLogValue } from '../utils/log-sanitize.utils';

export type BadActorBlockReason = 'auth_failure' | 'not_found' | 'request_rate';

export interface BadActorDecision {
  blocked: boolean;
  retryAfterSeconds: number;
  reason?: BadActorBlockReason;
}

const ALLOWED: BadActorDecision = { blocked: false, retryAfterSeconds: 0 };
const UNKNOWN_IP = 'unknown';
const MAX_TRACKED_CLIENTS = 10_000;
const ESCALATION_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_STRIKE_EXPONENT = 30;

interface ActorState {
  windowStartedAt: number;
  authFailures: number;
  notFoundHits: number;
  requests: number;
  blockedUntil: number;
  blockReason: BadActorBlockReason | null;
  lastBlockAt: number;
  strikes: number;
  lastSeenAt: number;
}

@Injectable()
export class BadActorProtectionService {
  private readonly logger = new Logger(BadActorProtectionService.name);
  private readonly allowlist = new BlockList();
  private readonly clients = new Map<string, ActorState>();
  private readonly enabled: boolean;
  private readonly windowMs: number;
  private readonly authFailureLimit: number;
  private readonly notFoundLimit: number;
  private readonly requestLimit: number;
  private readonly baseBlockMs: number;
  private readonly maxBlockMs: number;

  constructor(@Inject(badActorConfig.KEY) config: ConfigType<typeof badActorConfig>) {
    this.enabled = config.enabled;
    this.windowMs = config.windowMs;
    this.authFailureLimit = config.authFailureLimit;
    this.notFoundLimit = config.notFoundLimit;
    this.requestLimit = config.requestLimit;
    this.baseBlockMs = config.baseBlockMs;
    this.maxBlockMs = config.maxBlockMs;
    this.loadAllowlist(config.allowlist);
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  inspectRequest(rawIp: string | undefined): BadActorDecision {
    const ip = normalizeClientIp(rawIp);
    if (!this.shouldProtect(ip)) return ALLOWED;

    const now = Date.now();
    const state = this.getOrCreateState(ip, now);
    state.lastSeenAt = now;

    if (state.blockedUntil > now) return this.blockedDecision(state, now);

    this.settleExpiredBlock(state, now);
    this.rollWindow(state, now);
    state.requests += 1;

    if (state.requests >= this.requestLimit) {
      this.block(ip, state, 'request_rate', now);
      return this.blockedDecision(state, now);
    }

    return ALLOWED;
  }

  recordAuthFailure(rawIp: string | undefined): void {
    this.recordEvent(rawIp, 'auth_failure');
  }

  recordNotFound(rawIp: string | undefined): void {
    this.recordEvent(rawIp, 'not_found');
  }

  private recordEvent(rawIp: string | undefined, reason: BadActorBlockReason): void {
    const ip = normalizeClientIp(rawIp);
    if (!this.shouldProtect(ip)) return;

    const now = Date.now();
    const state = this.getOrCreateState(ip, now);
    state.lastSeenAt = now;

    if (state.blockedUntil > now) return;

    this.settleExpiredBlock(state, now);
    this.rollWindow(state, now);

    if (reason === 'auth_failure') {
      state.authFailures += 1;
      if (state.authFailures >= this.authFailureLimit) this.block(ip, state, reason, now);
      return;
    }

    state.notFoundHits += 1;
    if (state.notFoundHits >= this.notFoundLimit) this.block(ip, state, reason, now);
  }

  private shouldProtect(ip: string): boolean {
    return this.enabled && !this.isAllowlisted(ip);
  }

  private isAllowlisted(ip: string): boolean {
    const family = isIP(ip);
    if (!family) return false;
    try {
      return this.allowlist.check(ip, family === 4 ? 'ipv4' : 'ipv6');
    } catch {
      return false;
    }
  }

  private loadAllowlist(entries: string[]): void {
    for (const rawEntry of entries) {
      const entry = normalizeClientIp(rawEntry);
      const [address, prefix, ...rest] = entry.split('/');
      if (rest.length > 0) continue;
      const family = isIP(address ?? '');
      if (!family) continue;
      const type = family === 4 ? 'ipv4' : 'ipv6';
      if (prefix === undefined) {
        this.allowlist.addAddress(address!, type);
        continue;
      }
      if (!/^\d+$/.test(prefix)) continue;
      const prefixLength = Number(prefix);
      if (prefixLength < 0 || prefixLength > (family === 4 ? 32 : 128)) continue;
      this.allowlist.addSubnet(address!, prefixLength, type);
    }
  }

  private getOrCreateState(ip: string, now: number): ActorState {
    const existing = this.clients.get(ip);
    if (existing) {
      this.clients.delete(ip);
      this.clients.set(ip, existing);
      return existing;
    }

    if (this.clients.size >= MAX_TRACKED_CLIENTS) this.evictClients(now);
    const state: ActorState = {
      windowStartedAt: now,
      authFailures: 0,
      notFoundHits: 0,
      requests: 0,
      blockedUntil: 0,
      blockReason: null,
      lastBlockAt: 0,
      strikes: 0,
      lastSeenAt: now,
    };
    this.clients.set(ip, state);
    return state;
  }

  private evictClients(now: number): void {
    for (const [ip, state] of this.clients) {
      if (state.blockedUntil <= now && now - state.windowStartedAt >= this.windowMs) {
        this.clients.delete(ip);
        if (this.clients.size < MAX_TRACKED_CLIENTS) return;
      }
    }
    while (this.clients.size >= MAX_TRACKED_CLIENTS) {
      const oldest = this.clients.keys().next().value;
      if (oldest === undefined) return;
      this.clients.delete(oldest);
    }
  }

  private settleExpiredBlock(state: ActorState, now: number): void {
    if (state.blockedUntil === 0 || state.blockedUntil > now) return;
    state.blockedUntil = 0;
    state.blockReason = null;
    this.resetWindow(state, now);
  }

  private rollWindow(state: ActorState, now: number): void {
    if (now - state.windowStartedAt < this.windowMs) return;
    this.resetWindow(state, now);
  }

  private resetWindow(state: ActorState, now: number): void {
    state.windowStartedAt = now;
    state.authFailures = 0;
    state.notFoundHits = 0;
    state.requests = 0;
  }

  private block(ip: string, state: ActorState, reason: BadActorBlockReason, now: number): void {
    const isRepeatBlock = state.lastBlockAt > 0 && now - state.lastBlockAt <= ESCALATION_WINDOW_MS;
    const strikes = isRepeatBlock ? state.strikes + 1 : 1;
    const exponent = Math.min(strikes - 1, MAX_STRIKE_EXPONENT);
    const durationMs = Math.min(this.maxBlockMs, this.baseBlockMs * 2 ** exponent);

    state.strikes = strikes;
    state.lastBlockAt = now;
    state.blockedUntil = now + durationMs;
    state.blockReason = reason;
    this.resetWindow(state, now);

    this.logger.warn(
      `[security.bad_actor] [end] ip="${sanitizeLogValue(ip)}" reason=${reason} durationMs=0 blockDurationMs=${durationMs} strikes=${strikes} - client blocked`,
    );
  }

  private blockedDecision(state: ActorState, now: number): BadActorDecision {
    const remainingMs = Math.max(0, state.blockedUntil - now);
    return {
      blocked: true,
      retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
      reason: state.blockReason ?? undefined,
    };
  }
}

function normalizeClientIp(rawIp: string | undefined): string {
  const trimmed = rawIp?.trim();
  if (!trimmed) return UNKNOWN_IP;
  if (trimmed.toLowerCase().startsWith('::ffff:') && isIP(trimmed.slice(7)) === 4) return trimmed.slice(7);
  return trimmed;
}

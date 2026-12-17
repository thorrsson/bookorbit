import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { EventEmitter } from 'node:events';
import { BlockList, isIP } from 'node:net';

import type {
  BadActorActiveBlock,
  BadActorBlockHistoryEntry,
  BadActorBlockReason,
  BadActorProtectionStatus,
  UnblockBadActorResponse,
} from '@bookorbit/types';

import { badActorConfig } from '../../config/config';
import { sanitizeLogValue } from '../utils/log-sanitize.utils';

export type { BadActorBlockReason } from '@bookorbit/types';

export const BAD_ACTOR_BLOCKED_EVENT = 'bad_actor.blocked';

export interface BadActorBlockedEvent {
  ip: string;
  reason: BadActorBlockReason;
  blockedAt: number;
  blockedUntil: number;
  durationMs: number;
  strikes: number;
}

export interface BadActorDecision {
  blocked: boolean;
  retryAfterSeconds: number;
  reason?: BadActorBlockReason;
}

const ALLOWED: BadActorDecision = { blocked: false, retryAfterSeconds: 0 };
const UNKNOWN_IP = 'unknown';
const MAX_TRACKED_CLIENTS = 10_000;
const MAX_RECENT_BLOCKS = 100;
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

interface BlockHistoryRecord {
  id: number;
  ip: string;
  reason: BadActorBlockReason;
  blockedAt: number;
  blockedUntil: number;
  durationMs: number;
  strikes: number;
  unblockedAt: number | null;
  unblockedBy: string | null;
}

@Injectable()
export class BadActorProtectionService extends EventEmitter {
  private readonly logger = new Logger(BadActorProtectionService.name);
  private readonly allowlist = new BlockList();
  private readonly allowlistEntries: string[];
  private readonly clients = new Map<string, ActorState>();
  private readonly recentBlocks: BlockHistoryRecord[] = [];
  private nextHistoryId = 1;
  private totalBlocks = 0;
  private totalManualUnblocks = 0;
  private readonly enabled: boolean;
  private readonly windowMs: number;
  private readonly authFailureLimit: number;
  private readonly notFoundLimit: number;
  private readonly requestLimit: number;
  private readonly baseBlockMs: number;
  private readonly maxBlockMs: number;

  constructor(@Inject(badActorConfig.KEY) config: ConfigType<typeof badActorConfig>) {
    super();
    this.enabled = config.enabled;
    this.allowlistEntries = [...config.allowlist];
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

  unblock(rawIp: string, actorUsername: string): UnblockBadActorResponse {
    const ip = normalizeClientIp(rawIp);
    const now = Date.now();
    const state = this.clients.get(ip);
    if (!this.enabled || !state || state.blockedUntil <= now) {
      if (state) this.settleExpiredBlock(state, now);
      return { ip, unblocked: false };
    }

    const activeEntry = [...this.recentBlocks].reverse().find((entry) => entry.ip === ip && entry.unblockedAt === null && entry.blockedUntil > now);
    if (activeEntry) {
      activeEntry.unblockedAt = now;
      activeEntry.unblockedBy = actorUsername;
    }
    this.clients.delete(ip);
    this.totalManualUnblocks += 1;

    this.logger.warn(
      `[security.bad_actor] [end] ip="${sanitizeLogValue(ip)}" actor="${sanitizeLogValue(actorUsername)}" durationMs=0 - client unblocked manually`,
    );
    return { ip, unblocked: true };
  }

  getStatus(): BadActorProtectionStatus {
    const now = Date.now();
    const active: BadActorActiveBlock[] = [];
    for (const [ip, state] of this.clients) {
      if (state.blockedUntil <= now || !state.blockReason) continue;
      active.push({
        ip,
        reason: state.blockReason,
        blockedAt: new Date(state.lastBlockAt).toISOString(),
        blockedUntil: new Date(state.blockedUntil).toISOString(),
        retryAfterSeconds: Math.max(1, Math.ceil((state.blockedUntil - now) / 1000)),
        strikes: state.strikes,
        authFailures: state.authFailures,
        notFoundHits: state.notFoundHits,
        requests: state.requests,
        lastSeenAt: new Date(state.lastSeenAt).toISOString(),
      });
    }
    active.sort((a, b) => Date.parse(a.blockedUntil) - Date.parse(b.blockedUntil) || a.ip.localeCompare(b.ip));

    return {
      enabled: this.enabled,
      config: {
        windowSeconds: Math.round(this.windowMs / 1000),
        authFailureLimit: this.authFailureLimit,
        notFoundLimit: this.notFoundLimit,
        requestLimit: this.requestLimit,
        baseBlockSeconds: Math.round(this.baseBlockMs / 1000),
        maxBlockSeconds: Math.round(this.maxBlockMs / 1000),
        escalationWindowSeconds: Math.round(ESCALATION_WINDOW_MS / 1000),
        allowlist: [...this.allowlistEntries],
      },
      summary: {
        activeBlocks: active.length,
        trackedClients: this.clients.size,
        blocksSinceStart: this.totalBlocks,
        manualUnblocksSinceStart: this.totalManualUnblocks,
      },
      active,
      history: [...this.recentBlocks].reverse().map((entry) => this.historyEntry(entry, now)),
    };
  }

  private historyEntry(entry: BlockHistoryRecord, now: number): BadActorBlockHistoryEntry {
    const status = entry.unblockedAt !== null ? 'unblocked' : entry.blockedUntil > now ? 'active' : 'expired';
    return {
      id: entry.id,
      ip: entry.ip,
      reason: entry.reason,
      blockedAt: new Date(entry.blockedAt).toISOString(),
      blockedUntil: new Date(entry.blockedUntil).toISOString(),
      durationMs: entry.durationMs,
      strikes: entry.strikes,
      status,
      unblockedAt: entry.unblockedAt !== null ? new Date(entry.unblockedAt).toISOString() : null,
      unblockedBy: entry.unblockedBy,
    };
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

    this.recentBlocks.push({
      id: this.nextHistoryId++,
      ip,
      reason,
      blockedAt: now,
      blockedUntil: state.blockedUntil,
      durationMs,
      strikes,
      unblockedAt: null,
      unblockedBy: null,
    });
    if (this.recentBlocks.length > MAX_RECENT_BLOCKS) this.recentBlocks.shift();
    this.totalBlocks += 1;
    this.emit(BAD_ACTOR_BLOCKED_EVENT, {
      ip,
      reason,
      blockedAt: now,
      blockedUntil: state.blockedUntil,
      durationMs,
      strikes,
    } satisfies BadActorBlockedEvent);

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

export const BAD_ACTOR_BLOCK_REASONS = ["auth_failure", "not_found", "request_rate"] as const;

export type BadActorBlockReason = (typeof BAD_ACTOR_BLOCK_REASONS)[number];

export type BadActorBlockStatus = "active" | "expired" | "unblocked";

export interface BadActorProtectionConfigView {
  windowSeconds: number;
  authFailureLimit: number;
  notFoundLimit: number;
  requestLimit: number;
  baseBlockSeconds: number;
  maxBlockSeconds: number;
  escalationWindowSeconds: number;
  allowlist: string[];
}

export interface BadActorActiveBlock {
  ip: string;
  reason: BadActorBlockReason;
  blockedAt: string;
  blockedUntil: string;
  retryAfterSeconds: number;
  strikes: number;
  authFailures: number;
  notFoundHits: number;
  requests: number;
  lastSeenAt: string;
}

export interface BadActorBlockHistoryEntry {
  id: number;
  ip: string;
  reason: BadActorBlockReason;
  blockedAt: string;
  blockedUntil: string;
  durationMs: number;
  strikes: number;
  status: BadActorBlockStatus;
  unblockedAt: string | null;
  unblockedBy: string | null;
}

export interface BadActorProtectionSummary {
  activeBlocks: number;
  trackedClients: number;
  blocksSinceStart: number;
  manualUnblocksSinceStart: number;
}

export interface BadActorProtectionStatus {
  enabled: boolean;
  config: BadActorProtectionConfigView;
  summary: BadActorProtectionSummary;
  active: BadActorActiveBlock[];
  history: BadActorBlockHistoryEntry[];
}

export interface UnblockBadActorResponse {
  ip: string;
  unblocked: boolean;
}

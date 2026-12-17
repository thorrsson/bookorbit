<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { CircleAlert, RefreshCw, ShieldCheck, ShieldOff, Unlock } from '@lucide/vue'
import { toast } from 'vue-sonner'

import type { BadActorBlockHistoryEntry, BadActorBlockReason, BadActorProtectionStatus } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import { formatDateTime } from '@/i18n/formatters'
import { errorMessage } from '@/lib/api-json'
import { useAbuseProtection } from './composables/useAbuseProtection'

const { t } = useI18n()
const protection = useAbuseProtection()
const { status, loading, loaded, error, unblockingIp } = protection

const summaryCards = computed(() => {
  const current = status.value
  if (!current) return []
  return [
    { key: 'activeBlocks', value: current.summary.activeBlocks, icon: ShieldOff },
    { key: 'trackedClients', value: current.summary.trackedClients, icon: ShieldCheck },
    { key: 'blocksSinceStart', value: current.summary.blocksSinceStart, icon: CircleAlert },
    { key: 'manualUnblocks', value: current.summary.manualUnblocksSinceStart, icon: Unlock },
  ] as const
})

onMounted(protection.load)

function refresh() {
  void protection.load()
}

function reasonLabel(reason: BadActorBlockReason): string {
  return t(`settings.admin.abuseProtection.reasons.${reason}`)
}

function formatSeconds(totalSeconds: number): string {
  if (totalSeconds >= 3600 && totalSeconds % 3600 === 0) {
    return t('settings.admin.abuseProtection.limits.durationHours', { hours: totalSeconds / 3600 })
  }
  if (totalSeconds >= 60 && totalSeconds % 60 === 0) {
    return t('settings.admin.abuseProtection.limits.durationMinutes', { minutes: totalSeconds / 60 })
  }
  return t('settings.admin.abuseProtection.limits.durationSeconds', { seconds: totalSeconds })
}

function historyStatusClasses(entry: BadActorBlockHistoryEntry): string {
  if (entry.status === 'active') return 'bg-destructive/10 text-destructive'
  if (entry.status === 'unblocked') return 'bg-primary/10 text-primary'
  return 'bg-muted text-muted-foreground'
}

function allowlistLabel(current: BadActorProtectionStatus): string {
  return current.config.allowlist.length > 0 ? current.config.allowlist.join(', ') : t('settings.admin.abuseProtection.limits.allowlistEmpty')
}

async function handleUnblock(ip: string) {
  if (unblockingIp.value) return
  try {
    const result = await protection.unblock(ip)
    if (result.unblocked) {
      toast.success(t('settings.admin.abuseProtection.unblocked', { ip }))
    } else {
      toast.info(t('settings.admin.abuseProtection.notBlocked', { ip }))
    }
  } catch (reason) {
    toast.error(errorMessage(reason, 'settings.admin.abuseProtection.unblockFailed'))
  }
}
</script>

<template>
  <div class="space-y-6">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0">
        <h3 class="settings-group-label mb-0">{{ t('settings.admin.abuseProtection.title') }}</h3>
        <p class="settings-hint settings-prose">{{ t('settings.admin.abuseProtection.subtitle') }}</p>
      </div>
      <Button variant="outline" size="sm" type="button" :disabled="loading" @click="refresh">
        <RefreshCw :size="14" :class="{ 'animate-spin': loading }" aria-hidden="true" />
        {{ loading ? t('settings.admin.abuseProtection.refreshing') : t('settings.admin.abuseProtection.refresh') }}
      </Button>
    </div>

    <p v-if="error" role="alert" class="settings-error-state">{{ error }}</p>
    <p v-else-if="!loaded" role="status" class="settings-loading-state">{{ t('common.loading') }}</p>

    <template v-else-if="status">
      <div
        v-if="!status.enabled"
        role="status"
        class="flex items-start gap-3 rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground"
      >
        <ShieldOff :size="16" class="mt-0.5 shrink-0" aria-hidden="true" />
        <p>{{ t('settings.admin.abuseProtection.disabledNotice') }}</p>
      </div>

      <div class="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <div v-for="card in summaryCards" :key="card.key" class="flex items-center gap-3 rounded-lg border border-border bg-card p-3 shadow-xs">
          <span class="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
            <component :is="card.icon" :size="16" aria-hidden="true" />
          </span>
          <span class="min-w-0">
            <span class="block text-lg font-semibold leading-none text-foreground">{{ card.value }}</span>
            <span class="mt-1 block text-xs leading-tight text-muted-foreground">
              {{ t(`settings.admin.abuseProtection.summary.${card.key}`) }}
            </span>
          </span>
        </div>
      </div>

      <section class="space-y-2">
        <div>
          <h4 class="settings-group-label mb-0">{{ t('settings.admin.abuseProtection.active.title') }}</h4>
        </div>
        <div v-if="status.active.length === 0" class="rounded-lg border border-dashed border-border bg-card px-4 py-6 text-center">
          <p class="text-sm text-muted-foreground">{{ t('settings.admin.abuseProtection.active.empty') }}</p>
        </div>
        <div v-else class="settings-card">
          <div
            v-for="block in status.active"
            :key="block.ip"
            class="flex flex-col gap-3 bg-card px-4 py-3.5 md:flex-row md:items-center md:justify-between md:px-5"
          >
            <div class="min-w-0 space-y-1.5">
              <div class="flex flex-wrap items-center gap-2">
                <span class="font-mono text-sm font-medium text-foreground">{{ block.ip }}</span>
                <span class="rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive">
                  {{ reasonLabel(block.reason) }}
                </span>
                <span v-if="block.strikes > 1" class="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                  {{ t('settings.admin.abuseProtection.active.strikes') }}: {{ block.strikes }}
                </span>
              </div>
              <p class="text-xs text-muted-foreground">
                {{ t('settings.admin.abuseProtection.active.blockedUntil') }}: {{ formatDateTime(new Date(block.blockedUntil)) }} ·
                {{ t('settings.admin.abuseProtection.active.retryAfter') }}:
                {{
                  t('settings.admin.abuseProtection.active.retrySeconds', {
                    count: block.retryAfterSeconds,
                  })
                }}
              </p>
              <p class="text-xs text-muted-foreground">
                {{
                  t('settings.admin.abuseProtection.active.signalsSummary', {
                    auth: block.authFailures,
                    notFound: block.notFoundHits,
                    requests: block.requests,
                  })
                }}
              </p>
            </div>
            <Button variant="outline" size="sm" type="button" :disabled="unblockingIp === block.ip" @click="handleUnblock(block.ip)">
              <Unlock :size="14" aria-hidden="true" />
              {{
                unblockingIp === block.ip ? t('settings.admin.abuseProtection.active.unblocking') : t('settings.admin.abuseProtection.active.unblock')
              }}
            </Button>
          </div>
        </div>
      </section>

      <section class="space-y-2">
        <div>
          <h4 class="settings-group-label mb-0">{{ t('settings.admin.abuseProtection.history.title') }}</h4>
          <p class="settings-hint settings-prose">{{ t('settings.admin.abuseProtection.history.hint') }}</p>
        </div>
        <div v-if="status.history.length === 0" class="rounded-lg border border-dashed border-border bg-card px-4 py-6 text-center">
          <p class="text-sm text-muted-foreground">{{ t('settings.admin.abuseProtection.history.empty') }}</p>
        </div>
        <div v-else class="settings-card">
          <div v-for="entry in status.history" :key="entry.id" class="bg-card px-4 py-3 md:px-5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-2">
                <span class="font-mono text-sm font-medium text-foreground">{{ entry.ip }}</span>
                <span class="text-xs text-muted-foreground">{{ reasonLabel(entry.reason) }}</span>
              </div>
              <span class="rounded-full px-2 py-0.5 text-[11px] font-medium" :class="historyStatusClasses(entry)">
                {{ t(`settings.admin.abuseProtection.history.statuses.${entry.status}`) }}
              </span>
            </div>
            <dl class="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-muted-foreground md:grid-cols-4">
              <div>
                <dt class="sr-only">{{ t('settings.admin.abuseProtection.active.blockedAt') }}</dt>
                <dd>{{ formatDateTime(new Date(entry.blockedAt)) }}</dd>
              </div>
              <div>
                <dt class="sr-only">{{ t('settings.admin.abuseProtection.history.duration') }}</dt>
                <dd>{{ formatSeconds(Math.round(entry.durationMs / 1000)) }}</dd>
              </div>
              <div>
                <dt class="sr-only">{{ t('settings.admin.abuseProtection.active.strikes') }}</dt>
                <dd>{{ t('settings.admin.abuseProtection.active.strikes') }}: {{ entry.strikes }}</dd>
              </div>
              <div v-if="entry.unblockedBy">
                <dt class="sr-only">{{ t('settings.admin.abuseProtection.history.unblockedBy') }}</dt>
                <dd>{{ t('settings.admin.abuseProtection.history.unblockedBy') }}: {{ entry.unblockedBy }}</dd>
              </div>
            </dl>
          </div>
        </div>
      </section>

      <section class="space-y-2">
        <div>
          <h4 class="settings-group-label mb-0">{{ t('settings.admin.abuseProtection.limits.title') }}</h4>
          <p class="settings-hint settings-prose">{{ t('settings.admin.abuseProtection.limits.hint') }}</p>
        </div>
        <div class="settings-card">
          <div class="settings-row">
            <p class="settings-label">{{ t('settings.admin.abuseProtection.limits.window') }}</p>
            <p class="text-sm text-muted-foreground">{{ formatSeconds(status.config.windowSeconds) }}</p>
          </div>
          <div class="settings-row">
            <p class="settings-label">{{ t('settings.admin.abuseProtection.limits.authFailures') }}</p>
            <p class="text-sm text-muted-foreground">{{ status.config.authFailureLimit }}</p>
          </div>
          <div class="settings-row">
            <p class="settings-label">{{ t('settings.admin.abuseProtection.limits.notFound') }}</p>
            <p class="text-sm text-muted-foreground">{{ status.config.notFoundLimit }}</p>
          </div>
          <div class="settings-row">
            <p class="settings-label">{{ t('settings.admin.abuseProtection.limits.requests') }}</p>
            <p class="text-sm text-muted-foreground">{{ status.config.requestLimit }}</p>
          </div>
          <div class="settings-row">
            <p class="settings-label">{{ t('settings.admin.abuseProtection.limits.baseBlock') }}</p>
            <p class="text-sm text-muted-foreground">{{ formatSeconds(status.config.baseBlockSeconds) }}</p>
          </div>
          <div class="settings-row">
            <p class="settings-label">{{ t('settings.admin.abuseProtection.limits.maxBlock') }}</p>
            <p class="text-sm text-muted-foreground">{{ formatSeconds(status.config.maxBlockSeconds) }}</p>
          </div>
          <div class="settings-row">
            <p class="settings-label">{{ t('settings.admin.abuseProtection.limits.escalationWindow') }}</p>
            <p class="text-sm text-muted-foreground">{{ formatSeconds(status.config.escalationWindowSeconds) }}</p>
          </div>
          <div class="settings-row">
            <p class="settings-label">{{ t('settings.admin.abuseProtection.limits.allowlist') }}</p>
            <p class="break-all font-mono text-xs text-muted-foreground">{{ allowlistLabel(status) }}</p>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

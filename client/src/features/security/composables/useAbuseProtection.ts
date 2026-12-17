import { ref } from 'vue'

import type { BadActorProtectionStatus, UnblockBadActorResponse } from '@bookorbit/types'

import { apiJson, errorMessage, jsonBody } from '@/lib/api-json'

export function useAbuseProtection() {
  const status = ref<BadActorProtectionStatus | null>(null)
  const loading = ref(false)
  const loaded = ref(false)
  const error = ref<string | null>(null)
  const unblockingIp = ref<string | null>(null)
  let requestId = 0

  async function load() {
    const current = ++requestId
    loading.value = true
    error.value = null
    try {
      const result = await apiJson<BadActorProtectionStatus>('/api/v1/security/bad-actors', undefined, 'settings.admin.abuseProtection.loadFailed')
      if (current !== requestId) return
      status.value = result
      loaded.value = true
    } catch (reason) {
      if (current !== requestId) return
      error.value = errorMessage(reason, 'settings.admin.abuseProtection.loadFailed')
      loaded.value = true
    } finally {
      if (current === requestId) loading.value = false
    }
  }

  async function unblock(ip: string): Promise<UnblockBadActorResponse> {
    unblockingIp.value = ip
    try {
      const result = await apiJson<UnblockBadActorResponse>(
        '/api/v1/security/bad-actors/unblock',
        jsonBody('POST', { ip }),
        'settings.admin.abuseProtection.unblockFailed',
      )
      await load()
      return result
    } finally {
      unblockingIp.value = null
    }
  }

  return { status, loading, loaded, error, unblockingIp, load, unblock }
}

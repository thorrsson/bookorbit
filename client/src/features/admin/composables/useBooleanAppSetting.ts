import { ref } from 'vue'

import { api } from '@/lib/api'

export type BooleanAppSettingError = 'load' | 'save'

export function useBooleanAppSetting(settingKey: string) {
  const enabled = ref(false)
  const loading = ref(false)
  const saving = ref(false)
  const error = ref<BooleanAppSettingError | null>(null)

  async function load(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      const res = await api('/api/v1/app-settings')
      if (!res.ok) throw new Error('load')
      const settings = (await res.json()) as { key: string; value: string }[]
      enabled.value = Array.isArray(settings) && settings.find((s) => s.key === settingKey)?.value === 'true'
    } catch {
      error.value = 'load'
    } finally {
      loading.value = false
    }
  }

  async function set(next: boolean): Promise<boolean> {
    saving.value = true
    error.value = null
    try {
      const res = await api(`/api/v1/app-settings/${settingKey}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: String(next) }),
      })
      if (!res.ok) throw new Error('save')
      enabled.value = next
      return true
    } catch {
      error.value = 'save'
      return false
    } finally {
      saving.value = false
    }
  }

  return { enabled, loading, saving, error, load, set }
}

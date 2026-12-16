import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

import type { BadActorProtectionStatus } from '@bookorbit/types'

import AbuseProtectionPage from '../AbuseProtectionPage.vue'

const apiMock = vi.hoisted(() => vi.fn<(input: string, init?: RequestInit) => Promise<{ ok: boolean; json: () => Promise<unknown> }>>())
vi.mock('@/lib/api', () => ({ api: apiMock }))

const toastSuccess = vi.hoisted(() => vi.fn<(message: string) => void>())
const toastInfo = vi.hoisted(() => vi.fn<(message: string) => void>())
const toastError = vi.hoisted(() => vi.fn<(message: string) => void>())
vi.mock('vue-sonner', () => ({
  toast: { success: toastSuccess, info: toastInfo, error: toastError },
}))

function makeStatus(overrides: Partial<BadActorProtectionStatus> = {}): BadActorProtectionStatus {
  return {
    enabled: true,
    config: {
      windowSeconds: 600,
      authFailureLimit: 10,
      notFoundLimit: 20,
      requestLimit: 1200,
      baseBlockSeconds: 900,
      maxBlockSeconds: 86_400,
      escalationWindowSeconds: 86_400,
      allowlist: [],
    },
    summary: { activeBlocks: 1, trackedClients: 4, blocksSinceStart: 3, manualUnblocksSinceStart: 1 },
    active: [
      {
        ip: '203.0.113.10',
        reason: 'auth_failure',
        blockedAt: '2026-01-01T00:00:00.000Z',
        blockedUntil: '2026-01-01T00:15:00.000Z',
        retryAfterSeconds: 900,
        strikes: 2,
        authFailures: 10,
        notFoundHits: 0,
        requests: 15,
        lastSeenAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    history: [
      {
        id: 3,
        ip: '203.0.113.10',
        reason: 'auth_failure',
        blockedAt: '2026-01-01T00:00:00.000Z',
        blockedUntil: '2026-01-01T00:15:00.000Z',
        durationMs: 900_000,
        strikes: 2,
        status: 'active',
        unblockedAt: null,
        unblockedBy: null,
      },
    ],
    ...overrides,
  }
}

function respond(body: unknown, ok = true) {
  return Promise.resolve({ ok, json: () => Promise.resolve(body) })
}

describe('AbuseProtectionPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows active blocks, history and limits, and unblocks an address', async () => {
    const blocked = makeStatus()
    const cleared = makeStatus({
      summary: { activeBlocks: 0, trackedClients: 3, blocksSinceStart: 3, manualUnblocksSinceStart: 2 },
      active: [],
      history: [
        {
          ...blocked.history[0]!,
          status: 'unblocked',
          unblockedAt: '2026-01-01T00:02:00.000Z',
          unblockedBy: 'admin',
        },
      ],
    })
    let current = blocked
    apiMock.mockImplementation((input: string, init?: RequestInit) => {
      if (input === '/api/v1/security/bad-actors/unblock') {
        expect(init?.method).toBe('POST')
        expect(init?.body).toBe(JSON.stringify({ ip: '203.0.113.10' }))
        current = cleared
        return respond({ ip: '203.0.113.10', unblocked: true })
      }
      if (input === '/api/v1/security/bad-actors') return respond(current)
      return respond({}, false)
    })

    const wrapper = mount(AbuseProtectionPage)
    await flushPromises()

    expect(wrapper.text()).toContain('203.0.113.10')
    expect(wrapper.text()).toContain('Failed sign-in')
    expect(wrapper.text()).toContain('Active blocks')
    expect(wrapper.text()).toContain('10 failed sign-ins, 0 unknown routes, 15 requests')

    const unblock = wrapper.findAll('button').find((button) => button.text().includes('Unblock'))
    expect(unblock).toBeDefined()
    await unblock!.trigger('click')
    await flushPromises()

    expect(apiMock).toHaveBeenCalledWith('/api/v1/security/bad-actors/unblock', expect.objectContaining({ method: 'POST' }))
    expect(toastSuccess).toHaveBeenCalledWith('Unblocked 203.0.113.10.')
    expect(wrapper.text()).toContain('Unblocked')
    expect(wrapper.text()).toContain('Unblocked by: admin')
  })

  it('shows the disabled notice and empty states', async () => {
    apiMock.mockImplementation(() =>
      respond(
        makeStatus({
          enabled: false,
          active: [],
          history: [],
          summary: { activeBlocks: 0, trackedClients: 0, blocksSinceStart: 0, manualUnblocksSinceStart: 0 },
        }),
      ),
    )

    const wrapper = mount(AbuseProtectionPage)
    await flushPromises()

    expect(wrapper.text()).toContain('Abuse protection is disabled.')
    expect(wrapper.text()).toContain('No addresses are currently blocked.')
    expect(wrapper.text()).toContain('No blocks have been recorded since the server restarted.')
  })
})

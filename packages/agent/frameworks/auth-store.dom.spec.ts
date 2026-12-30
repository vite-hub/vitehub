import { expect, it, vi } from "vitest"

import { pluginHookState, sessionStoreOf } from "../../auth/src/internal/session-client.ts"
import { pendingState } from "../../auth/src/internal/session-wake.ts"

it("disconnects loaded session and plugin atoms between consumers", async () => {
  const stop = vi.fn()
  const subscribe = vi.fn(() => stop)
  const atom = { get: () => pendingState(async () => undefined), subscribe }
  const client = { $store: { atoms: { session: atom, activeOrganization: atom } } }
  const session = sessionStoreOf(client, undefined)
  const plugin = pluginHookState(client, async () => client, "useActiveOrganization")
  for (const count of [2, 4]) {
    const leave = [session, plugin].map(store => store.listen(() => undefined))
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(count))
    for (const unsubscribe of leave) unsubscribe()
    expect(stop).toHaveBeenCalledTimes(count)
  }
})

it("does not subscribe if the last consumer leaves before load completes", async () => {
  const subscribe = vi.fn()
  const client = { $store: { atoms: { session: { subscribe }, activeOrganization: { subscribe } } } }
  const session = sessionStoreOf(client, undefined)
  const plugin = pluginHookState(client, async () => client, "useActiveOrganization")
  for (const store of [session, plugin]) {
    const leave = store.listen(() => undefined)
    leave()
  }
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(subscribe).not.toHaveBeenCalled()
})

it("reports current and previous values for session and plugin stores", async () => {
  const next = pendingState(async () => undefined)
  const atom = { subscribe(listener: (state: typeof next) => void) {
    listener(next)
    return () => undefined
  } }
  const client = { $store: { atoms: { session: atom, activeOrganization: atom } } }
  const session = sessionStoreOf(client, undefined)
  const plugin = pluginHookState(client, async () => client, "useActiveOrganization")
  for (const store of [session, plugin]) {
    const initial = store.get()
    const changed = vi.fn()
    const leave = store.listen(changed)
    await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(next, initial))
    expect(store.value).toBe(next)
    leave()
  }
})

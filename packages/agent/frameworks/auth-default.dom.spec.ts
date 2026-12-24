import { expect, it, vi } from "vitest"

import { provideAuth, sessionStoreOf } from "../../auth/src/internal/session-client.ts"
import { authClient as react, createAuthClient, loadAuthClient } from "../../auth/src/react.ts"
import { authClient as svelte } from "../../auth/src/svelte.svelte.ts"
import { ada, backend } from "./auth-framework.ts"

vi.mock("#vitehub/auth/client", () => ({
  default: { sessionOptions: { refetchInterval: 43, refetchOnWindowFocus: false } },
  extensions: [],
}))

it("uses the registered polling and focus settings for seeded default clients", () => {
  const timer = vi.spyOn(globalThis, "setTimeout")
  const events = vi.spyOn(document, "addEventListener")
  try {
    for (const client of [react, svelte]) {
      timer.mockClear()
      const leave = sessionStoreOf(client, provideAuth(client, ada)).listen(() => undefined)
      leave()
      expect(timer.mock.calls.some(([, delay]) => delay === 43000)).toBe(true)
      expect(events.mock.calls.some(([name]) => name === "visibilitychange")).toBe(false)
    }
  }
  finally {
    vi.restoreAllMocks()
  }
})

it("defers hydration if the seeded page leaves during the lazy import", async () => {
  const { options, state } = backend(ada)
  const client = createAuthClient(options)
  const store = sessionStoreOf(client, provideAuth(client, ada))
  const leave = store.listen(() => undefined)
  const loading = loadAuthClient(client)
  leave()
  await loading
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(state.reads).toBe(0)
  const stop = store.listen(() => undefined)
  expect(store.get().data).toEqual(ada)
  stop()
})

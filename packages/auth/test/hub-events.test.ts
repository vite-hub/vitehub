import { installHubEventEmitter } from "@vite-hub/runtime/internal/hub-events"
import { afterEach, expect, it } from "vitest"

import { createAuthEventsPlugin } from "../src/event-plugin.ts"

import type { AuthEvent } from "../src/events.ts"

afterEach(() => installHubEventEmitter(undefined))

it("saves auth.event with the type and user id only, after the store recorded it", async () => {
  const emitted: { data: unknown, key: string | undefined }[] = []
  installHubEventEmitter({ listens: name => name === "auth.event", emit: async (_name, data, options) => { emitted.push({ data, key: options.key }) }, stage: async () => ({ statements: [] }) })
  const stored: AuthEvent[] = []
  const plugin = createAuthEventsPlugin({ store: { append: async (event) => { stored.push(event) }, list: async () => ({ events: [] }), aggregate: async () => ({ days: [], totals: { signUps: 0, signIns: 0, activeUsers: 0, methods: {} } }) } })
  const init = plugin.init?.({} as never)
  const hooks = (init as { options: { databaseHooks: { user: { create: { after: (user: { id: string }, ctx: null) => Promise<void> } } } } }).options.databaseHooks
  await hooks.user.create.after({ id: "user-1" }, null)
  expect(emitted).toEqual([{ data: { type: "user.signed_up", user: "user-1" }, key: stored[0]!.id }])
})

import { vi } from "vitest"

import { createEmail } from "../../src/client.ts"
import { posthogCapabilities } from "../../src/capabilities.ts"
import posthog from "../../src/drivers/posthog.ts"
import { defineEmailConformanceSuite } from "./spec.ts"

let status = 202
let requests = 0

const fetchFake = vi.fn(async () => {
  const failing = status
  status = 202
  if (failing !== 202) return Response.json({ code: "throttled", detail: "Too many requests." }, { status: failing })
  return Response.json({ message_id: `ph_${++requests}`, replayed: false }, { status: 202 })
})

defineEmailConformanceSuite({
  capabilities: posthogCapabilities,
  client: definition => createEmail({ ...definition, driver: posthog({ apiKey: "phs_test", fetch: fetchFake }) }),
  delivered: () => requests,
  failure: { arm: () => { status = 429 }, code: "EMAIL_RATE_LIMITED", retryable: true },
  name: "posthog",
})

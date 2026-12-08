import { vi } from "vitest"

import { createEmail } from "../../src/client.ts"
import { resendCapabilities } from "../../src/capabilities.ts"
import resend from "../../src/drivers/resend.ts"
import { defineEmailConformanceSuite } from "./spec.ts"

let status = 200
let requests = 0

const fetchFake = vi.fn(async () => {
  requests++
  const failing = status
  status = 200
  return Response.json(failing === 200 ? { id: `re_${requests}` } : { message: "Too many requests." }, { status: failing })
})

defineEmailConformanceSuite({
  capabilities: resendCapabilities,
  client: () => createEmail({ driver: resend({ apiKey: "re_test", fetch: fetchFake }) }),
  delivered: () => requests,
  failure: { arm: () => { status = 429 }, code: "EMAIL_RATE_LIMITED", retryable: true },
  name: "resend",
})

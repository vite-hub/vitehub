import { createEmail } from "../../src/client.ts"
import { cloudflareCapabilities } from "../../src/capabilities.ts"
import cloudflare from "../../src/drivers/cloudflare.ts"
import { defineEmailConformanceSuite } from "./spec.ts"

class FakeEmailMessage {
  constructor(readonly from: string, readonly to: string, readonly raw: string) {}
}

let sent = 0
let failNext = false

const binding = {
  send: async () => {
    if (failNext) {
      failNext = false
      throw new Error("The binding refused the message.")
    }
    sent++
  },
}

defineEmailConformanceSuite({
  capabilities: cloudflareCapabilities,
  client: () => createEmail({ driver: cloudflare({ binding, EmailMessage: FakeEmailMessage }) }),
  delivered: () => sent,
  failure: { arm: () => { failNext = true }, code: "EMAIL_PROVIDER_FAILED", retryable: false },
  name: "cloudflare",
})

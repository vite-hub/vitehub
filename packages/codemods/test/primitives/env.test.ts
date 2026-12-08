import { describe, expect, it } from "vitest"

import { planRenames } from "../../src/primitives/index.ts"

import { renames } from "@vite-hub/internal/renames"

describe("primitives: env", () => {
  it("renames toleranceSeconds and rewrites the number durations", () => {
    const code = [
      "import { seal, verifyWebhook } from \"vite-hub/env\"",
      "const ticket = await seal(\"app:upload\", value, { ttl: 900 })",
      "const [error] = await verifyWebhook(event, { provider: \"stripe\", secret: \"STRIPE_WEBHOOK_SECRET\", toleranceSeconds: 600 })",
      "",
    ].join("\n")
    const planned = planRenames("server/api/stripe.post.ts", code, renames)
    expect(planned?.after).toBe([
      "import { seal, verifyWebhook } from \"vite-hub/env\"",
      "const ticket = await seal(\"app:upload\", value, { ttl: \"15m\" })",
      "const [error] = await verifyWebhook(event, { provider: \"stripe\", secret: \"STRIPE_WEBHOOK_SECRET\", tolerance: \"10m\" })",
      "",
    ].join("\n"))
  })
})

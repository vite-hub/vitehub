import { describe, expect, it } from "vitest"

import { emailServerEnv } from "../src/server-env.ts"

const apiKey = { kind: "env", secret: true, source: { kind: "env", name: "EMAIL_API_KEY" } }

describe("Email Server Env fields", () => {
  it("describes the options of the PostHog driver with PostHog words", () => {
    const fields = emailServerEnv({ apiKey, templateKey: { kind: "env", source: { kind: "env", name: "EMAIL_TEMPLATE_KEY" } } }, "posthog")

    expect(fields).toEqual({
      apiKey: { description: "The PostHog project secret API key that sends the email of this app.", names: ["EMAIL_API_KEY"], secret: true },
      templateKey: { description: "The PostHog template key of a message that has no template.", names: ["EMAIL_TEMPLATE_KEY"], secret: false },
    })
  })

  it("keeps the Resend description of apiKey for the other drivers", () => {
    expect(emailServerEnv({ apiKey }, "resend").apiKey).toMatchObject({ description: "The Resend API key that sends the email of this app." })
  })
})

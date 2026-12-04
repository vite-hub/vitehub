import { expect, it } from "vitest"

import { isAgentTypeDiagnostic } from "../src/agent-diagnostics.ts"
import { channelDelivery } from "../src/capabilities/index.ts"

import { pullAgentChannel, runChannelStateTransaction } from "../src/internal/channel-state.ts"

import { createGmailOAuthClient } from "../src/internal/gmail-channel.ts"

it("reports a refused Gmail OAuth refresh with a code, the HTTP status, and a fix", async () => {
  const fetch: typeof globalThis.fetch = async () => Response.json({ error: "invalid_grant" }, { status: 400 })
  const client = createGmailOAuthClient({ clientId: crypto.randomUUID(), clientSecret: "secret", refreshToken: "revoked" }, fetch)
  await expect(client({ method: "GET", path: "labels" })).rejects.toMatchObject({
    code: "AGENT_GMAIL_OAUTH_REFRESH_FAILED",
    message: "Google OAuth token refresh failed with HTTP 400: invalid_grant.",
    status: 400,
    fix: expect.stringContaining("refresh token"),
  })
})

const channel = { name: "teams", send: async () => ({ id: "m" }) }

it("reports channelDelivery({ maxCalls: 0 }) with a code and a fix", () => {
  const error = (() => {
    try { channelDelivery({ channel, maxCalls: 0 } as never) }
    catch (caught) { return caught }
  })()
  expect(error).toMatchObject({
    code: "AGENT_CHANNEL_DELIVERY_MAX_CALLS_INVALID",
    message: "[vitehub] channelDelivery({ maxCalls }) must be a positive integer.",
    fix: expect.stringContaining("channelDelivery({ maxCalls })"),
  })
  // An option error keeps the input-error status that the TypeError had.
  expect(isAgentTypeDiagnostic(error)).toBe(true)
})

it("reports a reminder without required: true with a code and a fix", () => {
  expect(() => channelDelivery({ channel, reminder: true } as never)).toThrow(expect.objectContaining({
    code: "AGENT_CHANNEL_DELIVERY_REMINDER_NOT_REQUIRED",
    fix: expect.stringContaining("required: true"),
  }))
})

it("reports a Channel State transaction without a key with a code and a fix", async () => {
  await expect(runChannelStateTransaction({} as never, undefined, "", () => undefined)).rejects.toMatchObject({
    code: "AGENT_CHANNEL_STATE_TRANSACTION_INVALID",
    message: "[vitehub] channelState.transaction() needs a non-empty key.",
    fix: expect.stringContaining("channelState.transaction(key, run)"),
  })
})

it("reports context.pull() outside the Channel webhook route with a code and a fix", async () => {
  await expect(pullAgentChannel({ trigger: { id: "poll" } } as never, { key: "inbox", initialCursor: 0, fetch: async () => ({ items: [], next: 0, more: false }), trigger: "poll" } as never)).rejects.toMatchObject({
    code: "AGENT_CHANNEL_PULL_STATE_MISSING",
    fix: expect.stringContaining("context.pull()"),
  })
})

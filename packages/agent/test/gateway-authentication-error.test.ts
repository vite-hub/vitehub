import { afterEach, describe, expect, it, vi } from "vitest"

import { toAgentPublicError } from "../src/agent-error.ts"
import { defineAgent, runAgent, streamAgent } from "../src/index.ts"
import type { StreamEvent } from "../src/messages.ts"

function gatewayAuthenticationError(): Error {
  const error = new Error("\u001B[1mAI Gateway authentication failed: No authentication provided.\u001B[0m")
  error.name = "GatewayAuthenticationError"
  Object.assign(error, {
    [Symbol.for("vercel.ai.gateway.error")]: true,
    [Symbol.for("vercel.ai.gateway.error.GatewayAuthenticationError")]: true,
    statusCode: 401,
    type: "authentication_error",
  })
  return error
}

describe("AI Gateway authentication failures", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("classifies a missing Gateway key after the event stream starts", async () => {
    vi.stubEnv("AI_GATEWAY_API_KEY", undefined)
    vi.stubEnv("VERCEL_OIDC_TOKEN", undefined)
    const agent = defineAgent({ driver: { model: "openai/gpt-5.1-mini" }, runtime: false })

    const [error, stream] = await streamAgent(agent, { prompt: "hello" })
    expect(error).toBeUndefined()
    if (!stream) throw new Error("Expected an event stream.")
    const events: StreamEvent[] = []
    for await (const event of stream) events.push(event)
    expect(events).toContainEqual(expect.objectContaining({
      code: "AGENT_MODEL_GATEWAY_UNAUTHENTICATED",
      error: expect.stringContaining("AI_GATEWAY_API_KEY"),
      type: "error",
    }))
  })

  it("returns AGENT_MODEL_GATEWAY_UNAUTHENTICATED from runAgent() and streamAgent()", async () => {
    const failure = gatewayAuthenticationError()
    const agent = defineAgent({ driver: { run() { throw failure } }, runtime: false })

    const [error] = await runAgent(agent, { prompt: "hello" })
    expect(error).toMatchObject({
      code: "AGENT_MODEL_GATEWAY_UNAUTHENTICATED",
      docs: "https://vitehub.dev/docs/agents/diagnostics/agent_model_gateway_unauthenticated",
      fix: expect.stringContaining("AI_GATEWAY_API_KEY"),
    })
    expect(error?.fix).toContain("agent.models.emulate")
    expect(error?.cause).toBe(failure)

    const [streamError] = await streamAgent(agent, { prompt: "hello" })
    expect(streamError?.code).toBe("AGENT_MODEL_GATEWAY_UNAUTHENTICATED")
  })

  it("finds the error inside an AI SDK retry and a wrapping cause", async () => {
    const failure = gatewayAuthenticationError()
    const retry = Object.assign(new Error("retries failed"), { name: "AI_RetryError", lastError: failure })
    const agent = defineAgent({ driver: { run() { throw new Error("Driver failed.", { cause: retry }) } }, runtime: false })

    const [error] = await runAgent(agent, {})
    expect(error?.code).toBe("AGENT_MODEL_GATEWAY_UNAUTHENTICATED")
  })

  it("finds the errors that ai rethrows in dev and in production", async () => {
    const devError = Object.assign(new Error("\u001B[1m\u001B[31mUnauthenticated request to AI Gateway.\u001B[0m"), { name: "GatewayAuthenticationError" })
    const productionError = Object.assign(new Error("Unauthenticated. Configure AI_GATEWAY_API_KEY or use a provider module."), {
      name: "GatewayError",
      [Symbol.for("vercel.ai.error")]: true,
    })
    for (const failure of [devError, productionError]) {
      const [error] = await runAgent(defineAgent({ driver: { run() { throw failure } }, runtime: false }), {})
      expect(error).toMatchObject({ code: "AGENT_MODEL_GATEWAY_UNAUTHENTICATED", cause: failure })
    }
  })

  it("keeps AGENT_RUN_FAILED for other errors that mention the AI Gateway", async () => {
    const failures = [
      new Error("Unauthenticated. Configure AI_GATEWAY_API_KEY or use a provider module."),
      Object.assign(new Error("Gateway timed out."), { name: "GatewayError" }),
    ]
    for (const failure of failures) {
      const [error] = await runAgent(defineAgent({ driver: { run() { throw failure } }, runtime: false }), {})
      expect(error?.code).toBe("AGENT_RUN_FAILED")
    }
  })

  it("tells chat users that the AI provider rejected the credentials", () => {
    expect(toAgentPublicError(gatewayAuthenticationError(), "http")).toEqual({
      code: "PROVIDER_AUTHENTICATION_FAILED",
      error: "AI provider credentials were rejected.",
    })
  })
})

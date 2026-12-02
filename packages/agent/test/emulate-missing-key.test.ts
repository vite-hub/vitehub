import { execFileSync } from "node:child_process"

import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { languageModelRoute } from "../src/internal/agent-emulation.ts"
import { materializeAgentModel } from "../src/internal/agent-model.ts"

beforeEach(() => {
  vi.stubEnv("AI_GATEWAY_API_KEY", undefined)
  vi.stubEnv("VERCEL_OIDC_TOKEN", undefined)
  vi.stubEnv("VITEHUB_MODELS", undefined)
  vi.stubEnv("VITEHUB_EMULATE_URL", "http://127.0.0.1:4014")
  vi.stubEnv("VITEHUB_DEV_MODEL_FALLBACK_URL", "http://127.0.0.1:4014")
  vi.stubEnv("NODE_ENV", "development")
})

afterEach(() => {
  vi.unstubAllEnvs()
})

it("sends a model ID without a key to the dev emulator", async () => {
  expect(languageModelRoute(await materializeAgentModel("openai/gpt-5.1", {}))).toMatchObject({ gateway: "emulate", modelId: "openai/gpt-5.1", api: "responses" })
})

it("reads the key from the Cloudflare env before it falls back", async () => {
  const model = await materializeAgentModel("openai/gpt-5.1", { cloudflare: { env: { AI_GATEWAY_API_KEY: "test-key" } } })
  expect(languageModelRoute(model)).toBeUndefined()
})

it("keeps the AI Gateway when a key or a Vercel OIDC token is set", async () => {
  vi.stubEnv("AI_GATEWAY_API_KEY", "test-key")
  expect(languageModelRoute(await materializeAgentModel("openai/gpt-5.1", {}))).toBeUndefined()
  vi.stubEnv("AI_GATEWAY_API_KEY", undefined)
  vi.stubEnv("VERCEL_OIDC_TOKEN", "oidc")
  expect(languageModelRoute(await materializeAgentModel("openai/gpt-5.1", {}))).toBeUndefined()
})

it("never falls back in production", async () => {
  vi.stubEnv("NODE_ENV", "production")
  expect(languageModelRoute(await materializeAgentModel("openai/gpt-5.1", {}))).toBeUndefined()
})

it("does not fall back with only an explicit emulator URL and no NODE_ENV", async () => {
  vi.stubEnv("NODE_ENV", undefined)
  vi.stubEnv("VITEHUB_DEV_MODEL_FALLBACK_URL", undefined)
  expect(languageModelRoute(await materializeAgentModel("openai/gpt-5.1", {}))).toBeUndefined()
})

it("names the adapter to install when an Anthropic fallback cannot import it", () => {
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict"
    import { registerHooks } from "node:module"

    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === "@ai-sdk/anthropic") throw new Error("Cannot find package '@ai-sdk/anthropic'")
        return nextResolve(specifier, context)
      },
    })
    const { defineAgent, runAgent } = await import(process.argv[1])
    const agent = defineAgent({ runtime: false, driver: { model: "anthropic/claude-sonnet-4.6" } })
    const [error] = await runAgent(agent, { prompt: "hello" })
    assert.equal(error?.cause?.code, "GATEWAYS_R0010")
    assert.ok(error.cause.message.includes("pnpm add @ai-sdk/anthropic"))
  `, new URL("../dist/index.js", import.meta.url).href], { stdio: "inherit", timeout: 4_000 })
})

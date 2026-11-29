import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { languageModelRoute } from "../src/internal/agent-emulation.ts"
import { materializeAgentModel } from "../src/internal/agent-model.ts"

beforeEach(() => {
  vi.stubEnv("AI_GATEWAY_API_KEY", undefined)
  vi.stubEnv("VERCEL_OIDC_TOKEN", undefined)
  vi.stubEnv("VITEHUB_MODELS", undefined)
  vi.stubEnv("VITEHUB_EMULATE_URL", "http://127.0.0.1:4014")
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

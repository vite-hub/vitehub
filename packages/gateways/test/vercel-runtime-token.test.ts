import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { generateText } from "ai"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { languageModel } from "../src/ai-sdk.ts"
import { ask, vercel } from "../src/index.ts"
import { resolveAiGatewayRoute } from "../src/internal.ts"

const requestContext = Symbol.for("@vercel/request-context")

function stubRequestToken(token: string) {
  vi.stubGlobal(requestContext, { get: () => ({ headers: { "x-vercel-oidc-token": token } }) })
}

const chatCompletion = () => Response.json({
  choices: [{ finish_reason: "stop", index: 0, message: { content: "Hi", role: "assistant" } }],
  created: 1,
  id: "chatcmpl-1",
  model: "model",
  object: "chat.completion",
  usage: { completion_tokens: 1, prompt_tokens: 2, total_tokens: 3 },
})

beforeEach(() => {
  for (const name of ["AI_GATEWAY_API_KEY", "VITEHUB_VERCEL_API_KEY", "VERCEL_OIDC_TOKEN", "VITEHUB_VERCEL_OIDC_TOKEN", "VERCEL_OIDC_TOKEN_FILE"]) vi.stubEnv(name, undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe("vercel() with the OIDC token of a deployment", () => {
  it("sends the token of each request with AI SDK models", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => chatCompletion())
    const model = languageModel(vercel(), "model", { fetch })
    for (const token of ["first-request", "second-request"]) {
      stubRequestToken(token)
      await generateText({ model, prompt: "Hello" })
      const headers = new Headers(fetch.mock.lastCall?.[1]?.headers)
      expect(headers.get("authorization")).toBe(`Bearer ${token}`)
      expect(headers.get("ai-gateway-auth-method")).toBe("oidc")
    }
  })

  it("answers ask() and serves Drivers with the request token", async () => {
    stubRequestToken("request-token")
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ answers: { fits: { type: "boolean", probability: 0.8 } } }))
    await expect(vercel({ fetch }).ask("state", { fits: ask.chance("Does it fit?") })).resolves.toEqual([undefined, { fits: { type: "chance", chance: 0.8 } }])
    expect(new Headers(fetch.mock.lastCall?.[1]?.headers).get("authorization")).toBe("Bearer request-token")
    expect(await resolveAiGatewayRoute(vercel(), "codex", {})).toMatchObject({ apiKey: "request-token" })
  })

  it("reads the Daemon token file again after Vercel rotates it", async () => {
    const folder = await mkdtemp(join(tmpdir(), "vitehub-gateway-oidc-"))
    try {
      const file = join(folder, "token")
      vi.stubEnv("VERCEL_OIDC_TOKEN_FILE", file)
      for (const token of ["first", "rotated"]) {
        await writeFile(file, `${token}\n`)
        expect(await resolveAiGatewayRoute(vercel(), "codex", {})).toMatchObject({ apiKey: token })
      }
    }
    finally {
      await rm(folder, { force: true, recursive: true })
    }
  })

  it("keeps configured credentials ahead of the request token", async () => {
    stubRequestToken("request-token")
    const env = (_preset: string, field: string) => field === "oidcToken" ? "provider-token" : undefined
    expect(await resolveAiGatewayRoute(vercel(), "codex", { env })).toMatchObject({ apiKey: "provider-token" })
    vi.stubEnv("AI_GATEWAY_API_KEY", "gateway-key")
    expect(await resolveAiGatewayRoute(vercel(), "codex", {})).toMatchObject({ apiKey: "gateway-key" })
    await expect(resolveAiGatewayRoute(vercel({ apiKey: undefined }), "codex", {})).rejects.toMatchObject({ code: "GATEWAYS_R0002" })
  })
})

import { createServer } from "node:http"
import { generateText, streamText } from "ai"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import { languageModel } from "../src/ai-sdk.ts"
import { resolveAiGatewayRoute } from "../src/definition.ts"
import { aiGatewayHarnessRoute, anthropic, openai } from "../src/index.ts"

import type { IncomingHttpHeaders } from "node:http"
import type { AddressInfo } from "node:net"

interface Seen {
  body: Record<string, unknown>
  headers: IncomingHttpHeaders
  path: string
}

interface ExchangeReply {
  body?: unknown
  delay?: number
  status?: number
}

const realFetch = globalThis.fetch
const providerHosts = new Set(["api.anthropic.com", "api.openai.com", "auth.openai.com"])
const tokenPaths = new Set(["/api.anthropic.com/v1/oauth/token", "/auth.openai.com/oauth/token"])
let origin = ""
let seen: Seen[] = []
let replies: ExchangeReply[] = []
let issued = 0

const messageEvents = [
  { type: "message_start", message: { content: [], id: "msg_1", model: "claude", role: "assistant", stop_reason: null, stop_sequence: null, type: "message", usage: { input_tokens: 2, output_tokens: 0 } } },
  { type: "content_block_start", content_block: { text: "", type: "text" }, index: 0 },
  { type: "content_block_delta", delta: { text: "Hi", type: "text_delta" }, index: 0 },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
  { type: "message_stop" },
]

const message = { content: [{ text: "Hello", type: "text" }], id: "msg_1", model: "claude", role: "assistant", stop_reason: "end_turn", stop_sequence: null, type: "message", usage: { input_tokens: 2, output_tokens: 1 } }

const server = createServer((request, response) => {
  let raw = ""
  request.on("data", (chunk: Buffer) => {
    raw += chunk.toString()
  })
  request.on("end", () => {
    const path = request.url ?? ""
    const body = raw ? JSON.parse(raw) as Record<string, unknown> : {}
    seen.push({ body, headers: request.headers, path })
    if (tokenPaths.has(path)) {
      const reply = replies.shift() ?? {}
      setTimeout(() => {
        response.writeHead(reply.status ?? 200, { "content-type": "application/json" })
        response.end(JSON.stringify(reply.body ?? { access_token: `access-${++issued}`, expires_in: 3600, token_type: "Bearer" }))
      }, reply.delay ?? 0)
      return
    }
    if (path === "/api.anthropic.com/v1/messages" && body.stream) {
      response.writeHead(200, { "content-type": "text/event-stream" })
      response.end(messageEvents.map(item => `event: ${item.type}\ndata: ${JSON.stringify(item)}\n\n`).join(""))
      return
    }
    if (path === "/api.anthropic.com/v1/messages") {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify(message))
      return
    }
    response.writeHead(400, { "content-type": "application/json" })
    response.end(JSON.stringify({ error: { message: "not served" } }))
  })
})

const exchanges = () => seen.filter(request => tokenPaths.has(request.path))
const modelRequests = () => seen.filter(request => !tokenPaths.has(request.path))

const claude = (identityToken = vi.fn(async () => "jwt-secret")) => anthropic({ federation: { federationRuleId: "fdrl_1", identityToken, organizationId: "org_1" } })

beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise(resolve => server.close(resolve))
})

beforeEach(() => {
  seen = []
  replies = []
  issued = 0
  vi.stubEnv("ANTHROPIC_API_KEY", "stored-anthropic-key")
  vi.stubEnv("OPENAI_API_KEY", "stored-openai-key")
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input))
    if (!providerHosts.has(url.host)) throw new Error(`Unexpected request to ${url.host}`)
    return await realFetch(`${origin}/${url.host}${url.pathname}`, init)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  Reflect.deleteProperty(globalThis, Symbol.for("@vercel/request-context"))
})

describe("anthropic({ federation })", () => {
  it("exchanges the identity token and streams with the access token as a bearer token", async () => {
    const identityToken = vi.fn(async () => "jwt-secret")
    const gateway = anthropic({ federation: { federationRuleId: "fdrl_1", identityToken, organizationId: "org_1", serviceAccountId: "svac_1", workspaceId: "wrkspc_1" } })

    expect(await streamText({ model: languageModel(gateway, "claude-opus-5-5"), prompt: "Hello" }).text).toBe("Hi")

    expect(exchanges().map(request => request.body)).toEqual([{
      assertion: "jwt-secret",
      federation_rule_id: "fdrl_1",
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      organization_id: "org_1",
      service_account_id: "svac_1",
      workspace_id: "wrkspc_1",
    }])
    expect(exchanges()[0]!.headers["content-type"]).toBe("application/json")
    expect(modelRequests()).toHaveLength(1)
    expect(modelRequests()[0]!.headers.authorization).toBe("Bearer access-1")
    expect(modelRequests()[0]!.headers["x-api-key"]).toBeUndefined()
  })

  it("leaves out the optional IDs", async () => {
    await resolveAiGatewayRoute(claude(), "claude-code", {})
    expect(Object.keys(exchanges()[0]!.body).sort()).toEqual(["assertion", "federation_rule_id", "grant_type", "organization_id"])
  })

  it("keeps the access token until shortly before it expires, and reads a new identity token to renew it", async () => {
    const identityToken = vi.fn(async () => `jwt-${identityToken.mock.calls.length}`)
    const model = languageModel(claude(identityToken), "claude-opus-5-5")
    const start = Date.now()
    const now = vi.spyOn(Date, "now").mockReturnValue(start)

    await generateText({ model, prompt: "Hello" })
    now.mockReturnValue(start + (3600 - 61) * 1000)
    await generateText({ model, prompt: "Hello" })
    expect(exchanges()).toHaveLength(1)
    expect(identityToken).toHaveBeenCalledTimes(1)

    now.mockReturnValue(start + (3600 - 60) * 1000)
    await generateText({ model, prompt: "Hello" })
    expect(exchanges().map(request => request.body.assertion)).toEqual(["jwt-1", "jwt-2"])
    expect(modelRequests().map(request => request.headers.authorization)).toEqual(["Bearer access-1", "Bearer access-1", "Bearer access-2"])
  })

  it.each([undefined, 60])("does not reuse a token with expires_in %s", async (expiresIn) => {
    replies = [{ body: { access_token: "short", expires_in: expiresIn } }]
    const gateway = claude()
    await resolveAiGatewayRoute(gateway, "claude-code", {})
    await resolveAiGatewayRoute(gateway, "claude-code", {})
    expect(exchanges()).toHaveLength(2)
  })

  it("shares one exchange between concurrent calls", async () => {
    replies = [{ delay: 50 }]
    const model = languageModel(claude(), "claude-opus-5-5")
    const texts = await Promise.all([1, 2, 3].map(async () => (await generateText({ model, prompt: "Hello" })).text))

    expect(texts).toEqual(["Hello", "Hello", "Hello"])
    expect(exchanges()).toHaveLength(1)
  })

  it("lets one caller abort without failing the others", async () => {
    replies = [{ delay: 100 }]
    const gateway = claude()
    const controller = new AbortController()
    const aborted = resolveAiGatewayRoute(gateway, "claude-code", { abortSignal: controller.signal })
    const other = resolveAiGatewayRoute(gateway, "claude-code", {})
    controller.abort(new Error("caller left"))

    await expect(aborted).rejects.toThrow("caller left")
    expect((await other).apiKey).toBe("access-1")
    expect(exchanges()).toHaveLength(1)
  })

  it("discards errors from the identity source and exchange transport", async () => {
    const failure = new Error("jwt-secret")
    const gateway = claude(vi.fn(async () => "jwt-secret").mockRejectedValueOnce(failure))
    vi.mocked(globalThis.fetch).mockRejectedValueOnce(failure)
    for (const code of ["GATEWAYS_FEDERATION_TOKEN_MISSING", "GATEWAYS_FEDERATION_EXCHANGE_FAILED"]) {
      const error = await resolveAiGatewayRoute(gateway, "claude-code", {}).catch((reason: unknown) => reason)
      expect(error).toMatchObject({ code })
      expect(String(error)).not.toContain("jwt-secret")
      expect(error).not.toHaveProperty("cause", failure)
    }
    expect((await resolveAiGatewayRoute(gateway, "claude-code", {})).apiKey).toBe("access-1")
  })

  it("does not keep a failed exchange, and keeps tokens and bodies out of the error", async () => {
    replies = [{ body: { error: "invalid_grant", error_description: "body-secret" }, status: 401 }, { body: { token_type: "Bearer" } }]
    const model = languageModel(claude(), "claude-opus-5-5")

    const failed = await generateText({ maxRetries: 0, model, prompt: "Hello" }).catch((error: unknown) => error)
    expect(failed).toMatchObject({ code: "GATEWAYS_FEDERATION_EXCHANGE_FAILED", message: expect.stringContaining("anthropic") })
    expect(String(failed)).toContain("401")
    expect(JSON.stringify(failed)).not.toMatch(/body-secret|jwt-secret/)
    expect(String(failed)).not.toMatch(/body-secret|jwt-secret/)

    await expect(generateText({ maxRetries: 0, model, prompt: "Hello" })).rejects.toMatchObject({ code: "GATEWAYS_FEDERATION_EXCHANGE_FAILED", message: expect.stringContaining("200") })
    expect((await generateText({ model, prompt: "Hello" })).text).toBe("Hello")
    expect(exchanges()).toHaveLength(3)
    expect(modelRequests()).toHaveLength(1)
  })

  it("reads the Vercel runtime token, then VERCEL_OIDC_TOKEN, and never falls back to the stored key", async () => {
    const gateway = anthropic({ federation: { federationRuleId: "fdrl_1", organizationId: "org_1" } })
    await expect(resolveAiGatewayRoute(gateway, "claude-code", {})).rejects.toMatchObject({ code: "GATEWAYS_FEDERATION_TOKEN_MISSING" })
    expect(seen).toEqual([])

    vi.stubEnv("VERCEL_OIDC_TOKEN", "env-jwt")
    await resolveAiGatewayRoute(anthropic({ federation: { federationRuleId: "fdrl_1", organizationId: "org_1" } }), "claude-code", {})
    Reflect.set(globalThis, Symbol.for("@vercel/request-context"), { get: () => ({ headers: { "x-vercel-oidc-token": "request-jwt" } }) })
    await resolveAiGatewayRoute(anthropic({ federation: { federationRuleId: "fdrl_1", organizationId: "org_1" } }), "claude-code", {})
    expect(exchanges().map(request => request.body.assertion)).toEqual(["env-jwt", "request-jwt"])
  })

  it("serves the Claude Code Driver with a bearer token", async () => {
    const gateway = claude()
    expect(aiGatewayHarnessRoute(gateway, "claude-code")).toBe("claude-code")
    expect(await resolveAiGatewayRoute(gateway, "claude-code", {})).toEqual({ apiKey: "access-1", auth: "bearer", baseURL: "https://api.anthropic.com", headers: [] })
  })

  it("takes no other credential option", () => {
    const federation = { federationRuleId: "fdrl_1", organizationId: "org_1" }
    // @ts-expect-error Federation supplies the credential.
    expect(() => anthropic({ apiKey: "k", federation })).toThrow(expect.objectContaining({ code: "GATEWAYS_R0001" }))
    // @ts-expect-error Federation supplies the credential.
    expect(() => anthropic({ binding: "CLAUDE", federation })).toThrow(expect.objectContaining({ code: "GATEWAYS_R0001" }))
    // @ts-expect-error Federation supplies the credential.
    expect(() => anthropic({ federation, headers: { "x-team": "a" } })).toThrow(expect.objectContaining({ code: "GATEWAYS_R0001" }))
    // @ts-expect-error organizationId is required.
    expect(() => anthropic({ federation: { federationRuleId: "fdrl_1" } })).toThrow(expect.objectContaining({ code: "GATEWAYS_R0001" }))
  })
})

describe("openai({ federation })", () => {
  it("exchanges the identity token and calls both model APIs with the access token", async () => {
    const gateway = openai({ federation: { identityProviderId: "idp_1", identityToken: async () => "jwt-secret", serviceAccountId: "sa_1" } })
    for (const api of ["chat", "responses"] as const) {
      await expect(generateText({ maxRetries: 0, model: languageModel(gateway, "gpt-5", { api }), prompt: "Hello" })).rejects.toThrow()
    }

    expect(exchanges().map(request => request.body)).toEqual([{
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      identity_provider_id: "idp_1",
      service_account_id: "sa_1",
      subject_token: "jwt-secret",
      subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
    }])
    expect(modelRequests().map(request => [request.path, request.headers.authorization])).toEqual([
      ["/api.openai.com/v1/chat/completions", "Bearer access-1"],
      ["/api.openai.com/v1/responses", "Bearer access-1"],
    ])
  })

  it("serves the Codex Driver and names the provider in exchange errors", async () => {
    replies = [{ body: { error: "access_denied" }, status: 403 }]
    const gateway = openai({ federation: { identityProviderId: "idp_1", identityToken: () => "jwt-secret", serviceAccountId: "sa_1" } })
    expect(aiGatewayHarnessRoute(gateway, "codex")).toBe("codex")
    await expect(resolveAiGatewayRoute(gateway, "codex", {})).rejects.toMatchObject({ code: "GATEWAYS_FEDERATION_EXCHANGE_FAILED", message: expect.stringMatching(/openai.*403/) })
    expect(await resolveAiGatewayRoute(gateway, "codex", {})).toMatchObject({ apiKey: "access-1", auth: "bearer", baseURL: "https://api.openai.com/v1" })
  })
})

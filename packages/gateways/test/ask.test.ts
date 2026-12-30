import { afterEach, describe, expect, it, vi } from "vitest"

import { ask, cliproxy, cloudflare, defineAiGateway, typesafe, vercel } from "../src/index.ts"
import { askAiGateway } from "../src/internal.ts"
import { prepareJevQuestions } from "../src/jev.ts"

afterEach(() => {
  vi.unstubAllEnvs()
})

const questions = {
  category: ask.choice("Which category fits?", { groceries: "Food shops.", rent: "Housing." }),
  fits: ask.chance("Does any category fit?"),
}

const typesafeAnswer = () => Response.json({
  answers: {
    category: { type: "choice", choice: "groceries", confidence: 0.9, probabilities: { groceries: 0.95, rent: 0.05 } },
    fits: { type: "noul", noul: 0.8 },
  },
  model: "jev-1.14",
  usage: { input_tokens: 40, output_tokens: 0 },
})

const vercelAnswer = () => Response.json({
  answers: {
    category: { type: "choice", choice: "groceries", confidence: 0.9, probabilities: { groceries: 0.95, rent: 0.05 } },
    fits: { type: "boolean", probability: 0.8 },
  },
})

const expected = {
  category: { type: "choice", choice: "groceries", confidence: 0.9, probabilities: { groceries: 0.95, rent: 0.05 } },
  fits: { type: "chance", chance: 0.8 },
}

function request(fetch: ReturnType<typeof vi.fn<typeof globalThis.fetch>>) {
  const [url, init] = fetch.mock.calls[0] ?? []
  return { body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers), url: String(url) }
}

describe("gateway.ask()", () => {
  it("asks the TypeSafe API with a TypeSafe key", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => typesafeAnswer())
    await expect(typesafe({ apiKey: "ts-key", fetch }).ask("Mercadona 23.10", questions)).resolves.toEqual([undefined, expected])

    const sent = request(fetch)
    expect(sent.url).toBe("https://api.typesafe.ai/v1/systemone")
    expect(sent.headers.get("authorization")).toBe("Bearer ts-key")
    expect(sent.headers.has("cf-aig-authorization")).toBe(false)
    expect(sent.body).toEqual({
      model: "jev-latest",
      questions: {
        category: { criteria: { groceries: "Food shops.", rent: "Housing." }, instructions: "Which category fits?", type: "choice" },
        fits: { instructions: "Does any category fit?", type: "noul" },
      },
      state: "Mercadona 23.10",
    })
  })

  it("reports the model and token usage of each request", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => typesafeAnswer())
    const onUsage = vi.fn()
    await typesafe({ apiKey: "ts-key", fetch }).ask("state", questions, { onUsage })

    expect(onUsage).toHaveBeenCalledWith({ model: "jev-1.14", provider: "typesafe", usage: { inputTokens: 40, outputTokens: 0, totalTokens: 40 } })
  })

  it("asks Vercel AI Gateway with an AI Gateway key and the gateway model", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => vercelAnswer())
    await expect(vercel({ apiKey: "gateway-key", fetch }).ask("Mercadona 23.10", questions)).resolves.toEqual([undefined, expected])

    const sent = request(fetch)
    expect(sent.url).toBe("https://ai-gateway.vercel.sh/v4/ai/evaluation-model")
    expect(sent.headers.get("authorization")).toBe("Bearer gateway-key")
    expect(sent.headers.get("ai-model-id")).toBe("typesafe-ai/jev")
    expect(sent.body).toMatchObject({ questions: { fits: { type: "boolean" } }, state: "Mercadona 23.10" })
  })

  it("uses provider-backed Vercel OIDC credentials without reading a host credential", async () => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", "host-token")
    vi.stubEnv("AI_GATEWAY_API_KEY", "host-key")
    const fetch = vi.fn<typeof globalThis.fetch>(async () => vercelAnswer())
    const env = vi.fn(async (_preset: string, field: string) => field === "oidcToken" ? { unseal: () => "provider-token" } : undefined)
    await expect(askAiGateway(vercel({ fetch }), "state", questions, { context: { env } })).resolves.toEqual([undefined, expected])
    expect(request(fetch).headers.get("authorization")).toBe("Bearer provider-token")
    expect(request(fetch).headers.get("ai-gateway-auth-method")).toBe("oidc")
  })

  it("prefers a Vercel API key over OIDC, even when their values match", async () => {
    vi.stubEnv("AI_GATEWAY_API_KEY", "same-key")
    vi.stubEnv("VERCEL_OIDC_TOKEN", "same-key")
    const fetch = vi.fn<typeof globalThis.fetch>(async () => vercelAnswer())
    await vercel({ fetch }).ask("state", questions)
    expect(request(fetch).headers.get("ai-gateway-auth-method")).toBe("api-key")
    await expect(vercel({ apiKey: undefined, fetch }).ask("state", questions)).rejects.toMatchObject({ code: "GATEWAYS_R0002" })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it.each([undefined, async () => " "])("rejects an unresolved required header before sending a request", async (value) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => typesafeAnswer())
    for (const preset of [typesafe, vercel]) {
      await expect(preset({ apiKey: "key", fetch, headers: { "x-required": value } }).ask("state", questions)).rejects.toMatchObject({ code: "GATEWAYS_R0003" })
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it("asks TypeSafe through a Cloudflare AI Gateway custom provider", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => typesafeAnswer())
    const gateway = cloudflare({ accountId: "account", typesafeApiKey: "ts-key", fetch, gatewayId: "finance", model: "jev-1.14", token: "cf-token" })
    await expect(gateway.ask("Mercadona 23.10", questions)).resolves.toEqual([undefined, expected])

    const sent = request(fetch)
    expect(sent.url).toBe("https://gateway.ai.cloudflare.com/v1/account/finance/custom-typesafe/v1/systemone")
    expect(sent.headers.get("authorization")).toBe("Bearer ts-key")
    expect(sent.headers.get("cf-aig-authorization")).toBe("Bearer cf-token")
    expect(sent.body).toMatchObject({ model: "jev-1.14", state: "Mercadona 23.10" })
  })

  it("uses the custom provider slug and leaves out the token of an open gateway", async () => {
    vi.stubEnv("CLOUDFLARE_AI_GATEWAY_TOKEN", undefined)
    const fetch = vi.fn<typeof globalThis.fetch>(async () => typesafeAnswer())
    await cloudflare({ accountId: "account", typesafeApiKey: "ts-key", fetch, gatewayId: "finance", slug: "jev" }).ask("state", questions)

    const sent = request(fetch)
    expect(sent.url).toBe("https://gateway.ai.cloudflare.com/v1/account/finance/custom-jev/v1/systemone")
    expect(sent.headers.has("cf-aig-authorization")).toBe(false)
  })

  it("reads each preset's credentials from the host Env", async () => {
    vi.stubEnv("TYPESAFE_API_KEY", "env-ts-key")
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "env-account")
    vi.stubEnv("CLOUDFLARE_AI_GATEWAY_ID", "env-gateway")
    vi.stubEnv("CLOUDFLARE_AI_GATEWAY_TOKEN", "env-token")
    vi.stubEnv("AI_GATEWAY_API_KEY", "env-gateway-key")
    const fetch = vi.fn<typeof globalThis.fetch>(async () => typesafeAnswer())
    await typesafe({ fetch }).ask("state", questions)
    await cloudflare({ fetch }).ask("state", questions)
    const vercelFetch = vi.fn<typeof globalThis.fetch>(async () => vercelAnswer())
    await vercel({ fetch: vercelFetch }).ask("state", questions)

    expect(fetch.mock.calls.map(([url, init]) => [String(url), new Headers(init?.headers).get("authorization"), new Headers(init?.headers).get("cf-aig-authorization")])).toEqual([
      ["https://api.typesafe.ai/v1/systemone", "Bearer env-ts-key", null],
      ["https://gateway.ai.cloudflare.com/v1/env-account/env-gateway/custom-typesafe/v1/systemone", "Bearer env-ts-key", "Bearer env-token"],
    ])
    expect(new Headers(vercelFetch.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer env-gateway-key")
  })

  it("names the missing variables before any request", async () => {
    for (const name of ["TYPESAFE_API_KEY", "VITEHUB_TYPESAFE_API_KEY", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_AI_GATEWAY_ID"]) vi.stubEnv(name, undefined)
    const fetch = vi.fn<typeof globalThis.fetch>(async () => typesafeAnswer())
    await expect(typesafe({ fetch }).ask("state", questions)).rejects.toMatchObject({ code: "GATEWAYS_R0002", message: expect.stringContaining("Set TYPESAFE_API_KEY, or pass apiKey") })
    await expect(cloudflare({ typesafeApiKey: "ts-key", fetch, gatewayId: "finance" }).ask("state", questions)).rejects.toMatchObject({
      code: "GATEWAYS_R0004",
      message: expect.stringContaining("Set CLOUDFLARE_ACCOUNT_ID, or pass accountId"),
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([401, 403])("names the key to rotate when the provider rejects it with %i", async (status) => {
    const rejected = vi.fn<typeof globalThis.fetch>(async () => Response.json({ error: "unauthorized" }, { status }))
    const explicit = await cloudflare({ accountId: "account", typesafeApiKey: "ts-key", fetch: rejected, gatewayId: "finance" }).ask("state", questions).then(([error]) => error)
    expect(rejected).toHaveBeenCalledOnce()
    expect(explicit).toMatchObject({ code: "GATEWAYS_R0008", providerStatus: status, status: 503 })
    expect(String((explicit as Error).message)).toContain(`Cloudflare AI Gateway Jev provider rejected the API key with HTTP ${status}`)
    expect((explicit as { fix?: string }).fix).toContain("Pass a valid typesafeApiKey to the gateway")

    const otherExplicit = await typesafe({ apiKey: "ts-key", fetch: rejected }).ask("state", questions).then(([error]) => error)
    expect((otherExplicit as { fix?: string }).fix).toContain("Pass a valid apiKey to the gateway")

    vi.stubEnv("TYPESAFE_API_KEY", "env-ts-key")
    const fromEnv = await typesafe({ fetch: rejected }).ask("state", questions).then(([error]) => error)
    expect((fromEnv as { fix?: string }).fix).toBe("Set or rotate TYPESAFE_API_KEY.")
  })

  it("fails with a diagnostic when a model-only gateway is asked anyway", async () => {
    const gateways = [cliproxy({ apiKey: "k", url: "https://proxy.example" }), defineAiGateway({ apiKey: "k", baseURL: { codex: "https://proxy.example/v1" }, name: "internal" })]
    for (const gateway of gateways) {
      await expect((gateway as unknown as ReturnType<typeof typesafe>).ask("state", questions)).rejects.toMatchObject({
        code: "GATEWAYS_R0005",
        message: expect.stringContaining(`Gateway "${gateway.name}" routes model requests and cannot answer Jev questions`),
      })
    }
  })

  it("keeps ask() out of copies and Driver routes", () => {
    expect({ ...typesafe({ apiKey: "k" }) }).toEqual({ apiKey: "k", baseURL: {}, name: "typesafe" })
    expect(Object.keys(vercel({ apiKey: "k" }))).toEqual(["name", "baseURL", "apiKey"])
  })

  it("runs multi-batch ask.each() requests with bounded concurrency and preserves key and usage order", async () => {
    const items = Array.from({ length: 12 }, (_, index) => `k${index}`)
    const largeQuestions = ask.each(items, {
      key: item => item,
      question: item => ask.if(`Evaluate ${item}: ${"x".repeat(22_000)}`),
    })
    let active = 0
    let maxActive = 0
    let callIndex = 0
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      const current = callIndex++
      active++
      maxActive = Math.max(maxActive, active)
      const body = JSON.parse(String(init?.body)) as { questions: Record<string, unknown> }
      const delay = (6 - current) * 15
      await new Promise(resolve => setTimeout(resolve, Math.max(delay, 5)))
      active--
      const keys = Object.keys(body.questions)
      return Response.json({
        answers: Object.fromEntries(keys.map(name => [name, { type: "noul", noul: 0.9 }])),
        model: "jev-test",
        usage: { input_tokens: 100 + current, output_tokens: keys.length },
      })
    })
    const usages: unknown[] = []
    const [error, answers] = await typesafe({ apiKey: "ts-key", fetch }).ask("ticket", largeQuestions, { onUsage: usage => usages.push(usage) })
    expect(error).toBeUndefined()
    expect(fetch).toHaveBeenCalledTimes(6)
    expect(maxActive).toBeGreaterThan(1)
    expect(maxActive).toBeLessThanOrEqual(5)
    expect(Object.keys(answers!)).toEqual(items)
    expect(usages).toEqual([
      { model: "jev-test", provider: "typesafe", usage: { inputTokens: 100, outputTokens: 2, totalTokens: 102 } },
      { model: "jev-test", provider: "typesafe", usage: { inputTokens: 101, outputTokens: 2, totalTokens: 103 } },
      { model: "jev-test", provider: "typesafe", usage: { inputTokens: 102, outputTokens: 2, totalTokens: 104 } },
      { model: "jev-test", provider: "typesafe", usage: { inputTokens: 103, outputTokens: 2, totalTokens: 105 } },
      { model: "jev-test", provider: "typesafe", usage: { inputTokens: 104, outputTokens: 2, totalTokens: 106 } },
      { model: "jev-test", provider: "typesafe", usage: { inputTokens: 105, outputTokens: 2, totalTokens: 107 } },
    ])
  })

  it("cancels sibling multi-batch requests on a partial provider error and does not start remaining batches", async () => {
    const items = Array.from({ length: 14 }, (_, index) => `k${index}`)
    const largeQuestions = ask.each(items, {
      key: item => item,
      question: item => ask.if(`Evaluate ${item}: ${"x".repeat(22_000)}`),
    })
    let abortedSiblings = 0
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { questions: Record<string, unknown> }
      if (Object.hasOwn(body.questions, "k2")) {
        return Response.json({ error: { message: "bad key" } }, { status: 401 })
      }
      return await new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => {
          resolve(Response.json({
            answers: Object.fromEntries(Object.keys(body.questions).map(name => [name, { type: "noul", noul: 0.9 }])),
          }))
        }, 500)
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer)
          abortedSiblings++
          reject(init.signal?.reason)
        }, { once: true })
      })
    })
    const [error, answers] = await typesafe({ apiKey: "ts-key", fetch }).ask("ticket", largeQuestions)
    expect(answers).toBeUndefined()
    expect(error).toMatchObject({ code: "GATEWAYS_R0008", providerStatus: 401, status: 503 })
    expect(fetch).toHaveBeenCalledTimes(5)
    expect(abortedSiblings).toBe(4)
  })

  it("propagates caller abort signals across multi-batch ask.each() requests", async () => {
    const items = Array.from({ length: 12 }, (_, index) => `k${index}`)
    const largeQuestions = ask.each(items, {
      key: item => item,
      question: item => ask.if(`Evaluate ${item}: ${"x".repeat(22_000)}`),
    })
    const controller = new AbortController()
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      return await new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) {
          reject(init.signal.reason)
          return
        }
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true })
        if (fetch.mock.calls.length === 2) controller.abort(new Error("caller cancelled"))
      })
    })
    await expect(askAiGateway(typesafe({ apiKey: "ts-key", fetch }), "ticket", largeQuestions, { signal: controller.signal })).rejects.toThrow("caller cancelled")
    expect(fetch.mock.calls.length).toBeLessThanOrEqual(5)
  })

  it("reflects mutations to a reused questions object across calls", async () => {
    const sentPrompts: string[] = []
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { questions: { flag: { instructions: string } } }
      sentPrompts.push(body.questions.flag.instructions)
      return Response.json({ answers: { flag: { type: "noul", noul: 0.9 } } })
    })
    const mutableQuestions = { flag: ask.if("Is it urgent?") }
    await typesafe({ apiKey: "ts-key", fetch }).ask("state", mutableQuestions)
    mutableQuestions.flag = ask.if("Is it spam?")
    await typesafe({ apiKey: "ts-key", fetch }).ask("state", mutableQuestions)
    expect(sentPrompts).toEqual(["Is it urgent?", "Is it spam?"])
  })

  it("leaves caller metadata mutable and reads frozen accessors afresh", () => {
    const metadata = { count: 0 }
    const category = { ...ask.choice("Which?", { a: "First", b: "Second" }), metadata }
    prepareJevQuestions({ category })
    expect(Object.isFrozen(metadata)).toBe(false)

    let prompt = "First?"
    const check = Object.freeze({ ...ask.if(prompt), get instructions() { return prompt } })
    const questions = Object.freeze({ check })
    prepareJevQuestions(questions)
    prompt = "Second?"
    expect(prepareJevQuestions(questions)[0]!.advocaat.instructions).toBe(prompt)
  })

  it("reads inherited instructions on frozen questions afresh", () => {
    let prompt = "First?"
    class Check {
      readonly type = "if" as const
      readonly threshold = 0.5
      get instructions() { return prompt }
    }
    const questions = Object.freeze({ check: Object.freeze(new Check()) })
    prepareJevQuestions(questions)
    prompt = "Second?"
    expect(prepareJevQuestions(questions)[0]!.advocaat.instructions).toBe(prompt)
  })

  it("refreshes prepared question and choice order after reinsertion", () => {
    const criteria = { groceries: "Food shops.", rent: "Housing." }
    const category = ask.choice("Which category fits?", criteria)
    const questions = { category, urgent: ask.if("Is it urgent?") }
    prepareJevQuestions(questions)
    Reflect.deleteProperty(questions, "category")
    questions.category = category
    expect(prepareJevQuestions(questions).map(item => item.name)).toEqual(["urgent", "category"])

    Reflect.deleteProperty(criteria, "groceries")
    criteria.groceries = "Food shops."
    const choice = prepareJevQuestions(questions)[1]!.wire
    expect("criteria" in choice && Object.keys(choice.criteria ?? {})).toEqual(["rent", "groceries"])
  })

  it("caches prepared questions in a WeakMap with frozen outputs and invalidates on nested mutations", () => {
    const criteria = { groceries: "Food shops.", rent: "Housing." }
    const questions = {
      category: ask.choice("Which category fits?", criteria),
      urgent: ask.if("Is it urgent?"),
    }
    const first = prepareJevQuestions(questions)
    const second = prepareJevQuestions(questions)
    expect(second).toBe(first)
    expect(Object.isFrozen(first)).toBe(true)
    expect(Object.isFrozen(first[0])).toBe(true)
    expect(Object.isFrozen(first[0]!.advocaat)).toBe(true)
    expect(Object.isFrozen(first[0]!.wire)).toBe(true)
    expect(Object.isFrozen(questions)).toBe(false)
    expect(Object.isFrozen(questions.urgent)).toBe(false)

    criteria.groceries = "Supermarkets."
    const afterCriteriaMutation = prepareJevQuestions(questions)
    expect(afterCriteriaMutation).not.toBe(first)
    expect(afterCriteriaMutation[0]!.wire).toMatchObject({ criteria: { groceries: "Supermarkets.", rent: "Housing." } })

    const mutable = questions as Record<string, ReturnType<typeof ask.if> | typeof questions.category>
    mutable.extra = ask.if("Extra check?")
    const afterKeyAdd = prepareJevQuestions(questions)
    expect(afterKeyAdd).not.toBe(afterCriteriaMutation)
    expect(afterKeyAdd.map(item => item.name)).toEqual(["category", "urgent", "extra"])
  })

  it("records request usage even when response validation rejects a missing answer", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({
      answers: {},
      model: "jev-test",
      usage: { input_tokens: 55, output_tokens: 0 },
    }))
    const onUsage = vi.fn()
    await expect(typesafe({ apiKey: "ts-key", fetch }).ask("state", { flag: ask.if("Is it urgent?") }, { onUsage })).rejects.toMatchObject({
      code: "GATEWAYS_JEV_RESPONSE_INVALID",
    })
    expect(onUsage).toHaveBeenCalledWith({
      model: "jev-test",
      provider: "typesafe",
      usage: { inputTokens: 55, outputTokens: 0, totalTokens: 55 },
    })
  })

  it("finishes valid answers before reporting a missing answer", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({
      answers: { first: { type: "noul", noul: 0.9 } },
      model: "jev-test",
      usage: { input_tokens: 55, output_tokens: 1 },
    }))
    const events: string[] = []
    const batch = { first: ask.if("Is it urgent?"), second: ask.if("Is it open?") }
    await expect(askAiGateway(typesafe({ apiKey: "ts-key", fetch }), "state", batch, {
      observe: async (event) => {
        events.push(`${event.name}:${String(event.attributes["ask.key"])}`)
      },
    })).rejects.toMatchObject({ code: "GATEWAYS_JEV_RESPONSE_INVALID" })
    expect(events).toContain("agent.tool.finish:first")
    expect(events).toContain("agent.tool.error:second")
    expect(events).not.toContain("agent.tool.error:first")
  })

  it("observes batch events concurrently with per-event error isolation and preserves answer key order", async () => {
    const items = Array.from({ length: 24 }, (_, index) => `q${index}`)
    const batchQuestions = ask.each(items, {
      key: item => item,
      question: item => ask.if(`Evaluate ${item}?`),
    })
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { questions: Record<string, unknown> }
      return Response.json({
        answers: Object.fromEntries(Object.keys(body.questions).map((name, index) => [name, { type: "noul", noul: index % 2 === 0 ? 0.9 : 0.1 }])),
        model: "jev-test",
        usage: { input_tokens: 100, output_tokens: 24 },
      })
    })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    let active = 0
    let maxActive = 0
    const seen: string[] = []
    const observe = vi.fn(async (event: { attributes: Record<string, unknown>, name: string }) => {
      active++
      maxActive = Math.max(maxActive, active)
      const key = String(event.attributes["ask.key"] ?? "usage")
      const delay = key === "q0" ? 25 : 2
      await new Promise(resolve => setTimeout(resolve, delay))
      active--
      if (key === "q3" || key === "q17") throw new Error(`observer failed for ${key}`)
      seen.push(`${event.name}:${key}`)
    })
    try {
      const [error, answers] = await askAiGateway(typesafe({ apiKey: "ts-key", fetch }), "state", batchQuestions, { observe })
      expect(error).toBeUndefined()
      expect(Object.keys(answers!)).toEqual(items)
      expect(answers!.q0).toBe(true)
      expect(answers!.q1).toBe(false)
      expect(maxActive).toBeGreaterThan(1)
      expect(maxActive).toBeLessThanOrEqual(16)
      expect(seen.filter(entry => entry.startsWith("agent.tool.start:"))).toHaveLength(22)
      expect(seen.filter(entry => entry.startsWith("agent.tool.finish:"))).toHaveLength(22)
      expect(warn).toHaveBeenCalledTimes(4)
    }
    finally {
      warn.mockRestore()
    }
  })
})

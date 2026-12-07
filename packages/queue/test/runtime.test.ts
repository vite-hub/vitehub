import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runInNewContext } from "node:vm"

import { clearActiveCloudflareEnv, getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { ViteHubError } from "@vite-hub/runtime"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Headers as ForeignHeaders, Request as ForeignRequest } from "undici"

import { createCloudflareQueueBatchHandler, createCloudflareQueueClient } from "../src/providers/cloudflare.ts"
import { queueErrorDiagnostics } from "../src/error-diagnostics.ts"
import { getCloudflareQueueBindingName } from "../src/integrations/cloudflare.ts"
import { getCloudflareQueueName } from "../src/internal/cloudflare-resource-name.ts"
import { createVercelQueueClient } from "../src/providers/vercel.ts"
import { handleHostedVercelQueueCallback, hostedVercelWaitUntil } from "../src/runtime/hosted.ts"
import { loadQueueClient, namedQueueHandle } from "../src/runtime/client.ts"
import { createQueueCloudflareWorker } from "../src/internal/runtime/cloudflare-vite.ts"
import { createCloudflareQueueRuntimeClient } from "../src/internal/runtime/cloudflare-client.ts"
import { createQueueClient } from "../src/internal/runtime/create-client.ts"
import { createVercelQueueRuntimeClient } from "../src/internal/runtime/vercel-client.ts"
import { resolveVercelQueueRegion } from "../src/internal/vercel-region.ts"
import { getQueueRuntimeClientFactory, getQueueRuntimeEvent, loadQueueDefinition, missingQueueDefinitionError, runWithQueueRequestEvent, runWithQueueRuntimeEvent, setQueueRuntimeConfig, setQueueRuntimeRegistry } from "../src/internal/runtime/state.ts"

import type { QueueDefinition, QueueJob, VercelQueueCallbackOptions, VercelQueueSDK } from "../src/types.ts"


const vercelQueueMock = vi.hoisted(() => {
  const state = {
    handleCallback: vi.fn<(handler: unknown, options?: unknown) => () => Promise<unknown>>(() => async () => new Response("queued")),
    options: undefined as { deploymentId?: null, region: string, resolveBaseUrl?: () => URL, token?: string } | undefined,
    send: vi.fn(async () => ({ messageId: "message-1" })),
  }

  return state
})

const vercelFunctionsMock = vi.hoisted(() => ({
  waitUntil: vi.fn(),
}))

it("identifies a missing generated Queue Definition", () => {
  expect(missingQueueDefinitionError("welcome")).toMatchObject({
    code: "QUEUE_DEFINITION_NOT_FOUND",
    docs: "https://vitehub.dev/docs/queue/diagnostics/queue_definition_not_found",
    why: "No Queue Definition has the name \"welcome\".",
  })
})

it("does not load inherited Queue Definitions", async () => {
  const inherited = async () => ({ run: async () => {} })
  const registry = Object.create({ inherited }) as import("../src/types.ts").QueueDefinitionRegistry
  setQueueRuntimeRegistry(registry)

  await expect(loadQueueDefinition("inherited")).resolves.toBeUndefined()
})

vi.mock("@vercel/queue", () => ({
  QueueClient: class {
    constructor(options: { deploymentId?: null, region: string, resolveBaseUrl?: () => URL, token?: string }) {
      vercelQueueMock.options = options
    }

    handleCallback = vercelQueueMock.handleCallback
    send = vercelQueueMock.send
  },
}))

vi.mock("@vercel/functions", () => ({
  waitUntil: vercelFunctionsMock.waitUntil,
}))

afterEach(() => {
  setQueueRuntimeConfig(undefined)
  setQueueRuntimeRegistry(undefined)
  vercelQueueMock.handleCallback.mockClear()
  vercelQueueMock.options = undefined
  vercelQueueMock.send.mockClear()
  vercelFunctionsMock.waitUntil.mockClear()
  delete process.env.QUEUE_REGION
  delete process.env.VERCEL_REGION
  delete process.env.VERCEL_DEPLOYMENT_ID
  delete process.env.VERCEL_QUEUE_BASE_URL
  delete process.env.VERCEL_QUEUE_TOKEN
  delete (globalThis as Record<string, unknown>).__vitehubVercelQueue
  vi.restoreAllMocks()
  clearActiveCloudflareEnv()
})

describe("cloudflare queue runtime", () => {
  it("clears the selected client factory when Queue support is disabled", () => {
    setQueueRuntimeConfig({ driver: "vercel" }, createVercelQueueRuntimeClient)
    expect(getQueueRuntimeClientFactory()).toBe(createVercelQueueRuntimeClient)

    setQueueRuntimeConfig(false)
    expect(getQueueRuntimeClientFactory()).toBeUndefined()
  })

  it("selects an explicit Queue client without generated runtime state", async () => {
    const cloudflareSend = vi.fn(async () => {})
    const cloudflare = await createQueueClient({ binding: { send: cloudflareSend, sendBatch: vi.fn(async () => {}) }, driver: "cloudflare" })
    expect(await cloudflare.send("cloudflare")).toEqual([undefined, { messageId: expect.any(String), status: "queued" }])
    expect(cloudflareSend).toHaveBeenCalledWith(expect.objectContaining({ payload: "cloudflare" }), {})

    const vercelSend = vi.fn(async () => ({ messageId: "message-1" }))
    const vercel = await createQueueClient({
      client: { handleCallback: vi.fn(), send: vercelSend },
      driver: "vercel",
      topic: "topic",
    })
    expect(await vercel.send("vercel")).toEqual([undefined, { messageId: "message-1", status: "queued" }])
    expect(vercelSend).toHaveBeenCalledWith("topic", "vercel", expect.any(Object))
  })

  it("rejects a Cloudflare binding without sendBatch", () => {
    expect(() => createCloudflareQueueClient({
      binding: { send: async () => {} } as never,
      driver: "cloudflare",
    })).toThrow(expect.objectContaining({ code: "QUEUE_INVALID_BINDING" }))
  })

  it("names only identifier bindings in a missing binding error", () => {
    let error: unknown
    try {
      createCloudflareQueueClient({ binding: "../not a binding", driver: "cloudflare" })
    }
    catch (cause) {
      error = cause
    }
    expect(error).toMatchObject({
      code: "QUEUE_BINDING_NOT_FOUND",
      why: "The Cloudflare queue client has no binding.",
    })
    expect(JSON.stringify(error)).not.toContain("not a binding")
  })

  it("accepts Cloudflare bindings implemented by a class", async () => {
    class QueueBinding {
      async send() {}
      async sendBatch() {}
    }

    const client = createCloudflareQueueClient({
      binding: new QueueBinding(),
      driver: "cloudflare",
    })

    await expect(client.send("message")).resolves.toMatchObject([undefined, { status: "queued" }])
  })

  it("rejects region for single and batch sends while forwarding supported options", async () => {
    const send = vi.fn(async () => {})
    const sendBatch = vi.fn(async () => {})
    const client = createCloudflareQueueClient({
      binding: { send, sendBatch },
      driver: "cloudflare",
    })

    const unsupportedRegion = [{
      code: "QUEUE_OPERATION_UNSUPPORTED",
      why: "The cloudflare driver cannot run `region`. Cloudflare Queues picks the location of the queue. `region` is a Vercel option.",
    }, undefined]
    await expect(client.send({ id: 1 }, { region: "weur" })).resolves.toMatchObject(unsupportedRegion)
    await expect(client.sendBatch([{ payload: { id: 2 } }], { region: "weur" })).resolves.toMatchObject(unsupportedRegion)
    const unsupportedKey = [{ code: "QUEUE_OPERATION_UNSUPPORTED", why: expect.stringContaining("`idempotency`") }, undefined]
    await expect(client.sendBatch([{ payload: {} }], { idempotencyKey: "once" } as never)).resolves.toMatchObject(unsupportedKey)
    await expect(client.sendBatch([{ payload: {}, idempotencyKey: "once" } as never])).resolves.toMatchObject(unsupportedKey)
    expect(send).not.toHaveBeenCalled()
    expect(sendBatch).not.toHaveBeenCalled()

    expect((await client.send({ id: 3 }, { contentType: "json", delay: "1s" }))[0]).toBeUndefined()
    expect(await client.sendBatch([{ payload: { id: 4 }, contentType: "json" }], { delay: "2s" })).toEqual([undefined, [{ messageId: expect.any(String), status: "queued" }]])
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ payload: { id: 3 } }), { contentType: "json", delaySeconds: 1 })
    expect(sendBatch).toHaveBeenCalledWith([{ body: expect.objectContaining({ payload: { id: 4 } }), contentType: "json", delaySeconds: 2 }])
  })

  it.each(["clear", "append"])("keeps batch receipts tied to sent messages when callers %s the input", async (mutation) => {
    let acceptBatch = () => {}
    const sendBatch = vi.fn(() => new Promise<void>((resolve) => { acceptBatch = resolve }))
    const client = createCloudflareQueueClient({
      binding: { send: vi.fn(async () => {}), sendBatch },
      driver: "cloudflare",
    })
    const items = [{ payload: "one" }, { payload: "two" }]
    const result = client.sendBatch(items)
    expect(sendBatch).toHaveBeenCalledWith([
      expect.objectContaining({ body: expect.objectContaining({ payload: "one" }) }),
      expect.objectContaining({ body: expect.objectContaining({ payload: "two" }) }),
    ])

    if (mutation === "clear") items.length = 0
    else items.push({ payload: "three" })
    acceptBatch()

    await expect(result).resolves.toEqual([undefined, [{ messageId: expect.any(String), status: "queued" }, { messageId: expect.any(String), status: "queued" }]])
  })

  it("scopes the Cloudflare environment to the downstream request", async () => {
    const env = { QUEUE_WELCOME: {} }
    const event = { env }
    await runWithQueueRequestEvent(event, async () => {
      await Promise.resolve()
      expect(getActiveCloudflareEnv()).toBe(env)
      expect(getQueueRuntimeEvent()).toBe(event)
    })
    expect(getActiveCloudflareEnv()).not.toBe(env)
    expect(getQueueRuntimeEvent()).toBeUndefined()
  })

  it("points direct Node scripts at generated provider output when no registry is loaded", async () => {
    await expect(namedQueueHandle("welcome").send({ email: "ava@example.com" })).rejects.toMatchObject({
      code: "QUEUE_DEFINITION_NOT_FOUND",
      fix: expect.stringContaining("The generated server output loads the Queue Definitions"),
    })
  })

  it("names no provider before the generated runtime installs the Queue config", () => {
    const queue = namedQueueHandle("welcome")
    expect(() => queue.driver).toThrow(expect.objectContaining({ code: "QUEUE_RUNTIME_NOT_INSTALLED" }))
    setQueueRuntimeConfig({ driver: "cloudflare" })
    expect(queue.driver).toBe("cloudflare")
  })

  it("reports a disabled Queue before looking up the definition", async () => {
    const handler = vi.fn(async () => {})
    setQueueRuntimeConfig(false)
    setQueueRuntimeRegistry({ welcome: async () => ({ default: { run: handler } }) })

    await expect(namedQueueHandle("welcome").send({ email: "ava@example.com" })).rejects.toMatchObject({ code: "QUEUE_DISABLED" })
    setQueueRuntimeRegistry(undefined)
    await expect(namedQueueHandle("welcome").send({ email: "ava@example.com" })).rejects.toMatchObject({ code: "QUEUE_DISABLED" })
    expect(handler).not.toHaveBeenCalled()
  })

  it("acks successful messages and retries failed ones", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {})
    const ack = vi.fn()
    const retry = vi.fn()
    const batchHandler = createCloudflareQueueBatchHandler({
      onMessage: async (message) => {
        if (message.body === "fail") {
          throw new Error("boom")
        }
      },
    })

    await batchHandler({
      ackAll: vi.fn(),
      messages: [
        { ack, attempts: 1, body: "ok", id: "1", retry },
        { ack, attempts: 1, body: "fail", id: "2", retry },
      ],
      queue: "queue--666f6f",
      retryAll: vi.fn(),
    })

    expect(ack).toHaveBeenCalledTimes(1)
    expect(retry).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenCalledTimes(1)
  })

  it.each([
    [200, false], [200, true], [503, false], [503, true],
  ] as const)("releases a Cloudflare handler's HTTP %s body when cancellation rejects=%s", async (status, rejects) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const cancel = vi.fn(() => rejects ? Promise.reject(new Error("cleanup failed")) : Promise.resolve())
    const response = new Response(new ReadableStream({ cancel }), { status })
    const ack = vi.fn()
    const retry = vi.fn()
    const handler = createCloudflareQueueBatchHandler({ onMessage: async () => response })

    await handler({
      ackAll: vi.fn(),
      messages: [{ ack, attempts: 1, body: "payload", id: "1", retry }],
      queue: "queue--666f6f",
      retryAll: vi.fn(),
    })

    expect(cancel).toHaveBeenCalledTimes(1)
    expect(ack).toHaveBeenCalledTimes(status === 200 ? 1 : 0)
    expect(retry).toHaveBeenCalledTimes(status === 503 ? 1 : 0)
  })

  it("honors explicit Cloudflare delivery directives", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {})
    const first = { ack: vi.fn(), retry: vi.fn() }
    const second = { ack: vi.fn(), retry: vi.fn() }
    const onError = vi.fn((_error: unknown, message: { body: string }) => message.body === "override" ? "retry" as const : "ack" as const)
    const batchHandler = createCloudflareQueueBatchHandler<string>({
      onError,
      onMessage: async () => {
        throw new ViteHubError("INVALID_PAYLOAD", "Invalid payload.")
      },
    })

    await batchHandler({
      ackAll: vi.fn(),
      messages: [
        { ...first, attempts: 2, body: "default", id: "1" },
        { ...second, attempts: 2, body: "override", id: "2" },
      ],
      queue: "queue--696d6167652d657870697279",
      retryAll: vi.fn(),
    })

    expect(first.ack).toHaveBeenCalledTimes(1)
    expect(first.retry).not.toHaveBeenCalled()
    expect(second.ack).not.toHaveBeenCalled()
    expect(second.retry).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledTimes(2)
    expect(report).toHaveBeenCalledTimes(2)
    expect(report.mock.calls[0]?.[1]).toMatchObject({ queue: "image-expiry", retryable: true })
  })

  it.each([
    [undefined, false, "retry"],
    [undefined, true, "ack"],
    ["ack", false, "ack"],
    ["ack", true, "ack"],
    ["retry", false, "retry"],
    ["retry", true, "retry"],
    [{ retry: { delay: "30s" } }, false, "retry"],
    [{ retry: { delay: "30s" } }, true, "retry"],
  ] as const)("preserves the message receiver for action %j with non-retryable error %s", async (action, nonRetryable, expected) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const message = { ack: vi.fn(), attempts: 1, body: "fail", id: "1", retry: vi.fn() }
    const batchHandler = createCloudflareQueueBatchHandler({
      onError: () => action,
      onMessage: async () => {
        throw nonRetryable
          ? queueErrorDiagnostics.QUEUE_UNSUPPORTED_OPTION({ options: "`region`", provider: "cloudflare" })
          : new Error("handler failed")
      },
    })

    await batchHandler({ ackAll: vi.fn(), messages: [message], queue: "queue--666f6f", retryAll: vi.fn() })

    expect(message.ack).toHaveBeenCalledTimes(expected === "ack" ? 1 : 0)
    expect(message.retry).toHaveBeenCalledTimes(expected === "retry" ? 1 : 0)
    expect(message[expected].mock.contexts).toEqual([message])
    if (typeof action === "object") {
      expect(message.retry).toHaveBeenCalledWith({ delaySeconds: 30 })
    } else if (expected === "retry") {
      expect(message.retry).toHaveBeenCalledWith({ delaySeconds: 10 })
    } else {
      expect(message.ack).toHaveBeenCalledWith()
    }
  })

  it("falls back to retry when the Cloudflare onError hook throws", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {})
    const retry = vi.fn()
    const onError = vi.fn(() => { throw new Error("error hook failed") })
    const batchHandler = createCloudflareQueueBatchHandler({
      onError,
      onMessage: async () => { throw new Error("handler failed") },
    })

    await expect(batchHandler({
      ackAll: vi.fn(),
      messages: [{ ack: vi.fn(), attempts: 1, body: "fail", id: "1", retry }],
      queue: "queue--666f6f",
      retryAll: vi.fn(),
    })).resolves.toBeUndefined()

    expect(onError).toHaveBeenCalledOnce()
    expect(retry).toHaveBeenCalledOnce()
    expect(report).toHaveBeenCalledTimes(2)
  })

  it("reports a removed Cloudflare retry option and uses the fallback", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {})
    const message = { ack: vi.fn(), attempts: 1, body: "fail", id: "1", retry: vi.fn() }
    const batchHandler = createCloudflareQueueBatchHandler({
      onError: () => ({ retry: { delaySeconds: 60 } }) as never,
      onMessage: async () => { throw new Error("handler failed") },
    })
    await batchHandler({ ackAll: vi.fn(), messages: [message], queue: "queue--666f6f", retryAll: vi.fn() })
    expect(report).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ error: expect.objectContaining({ code: "QUEUE_UNSUPPORTED_OPTION" }) }))
    expect(message.retry).toHaveBeenCalledExactlyOnceWith({ delaySeconds: 10 })
  })

  it.each([
    [undefined, 1, 10],
    [undefined, 3, 40],
    [{ delay: "1 minute" }, 2, 120],
    [{ backoff: "constant", delay: "5s" }, 4, 5],
    [{ delay: "1 day" }, 1, 12 * 60 * 60],
    [{ delay: "10s", maxDelay: "30s" }, 2, 20],
    [{ delay: "10s", maxDelay: "30s" }, 3, 30],
    [{ delay: "10s", maxDelay: "30s" }, 9, 30],
    [{ delay: "1500ms" }, 1, 2],
    [{ delay: "10s", maxDelay: "1500ms" }, 1, 1],
    [{ delay: "10s", maxDelay: "500ms" }, 1, 0],
  ] as const)("retries a Cloudflare message with retries %j after attempt %s in %s seconds", async (retries, attempts, delaySeconds) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const message = { ack: vi.fn(), attempts, body: "fail", id: "1", retry: vi.fn() }
    const batchHandler = createCloudflareQueueBatchHandler({ onMessage: async () => { throw new Error("handler failed") }, retries })
    await batchHandler({ ackAll: vi.fn(), messages: [message], queue: "queue--666f6f", retryAll: vi.fn() })
    expect(message.retry).toHaveBeenCalledExactlyOnceWith({ delaySeconds })
  })

  it("acknowledges non-retryable Cloudflare errors when the onError hook throws", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {})
    const ack = vi.fn()
    const retry = vi.fn()
    const onError = vi.fn(() => { throw new Error("error hook failed") })
    const batchHandler = createCloudflareQueueBatchHandler({
      onError,
      onMessage: async () => {
        throw queueErrorDiagnostics.QUEUE_UNSUPPORTED_OPTION({ options: "`region`", provider: "cloudflare" })
      },
    })

    await expect(batchHandler({
      ackAll: vi.fn(),
      messages: [{ ack, attempts: 1, body: "fail", id: "1", retry }],
      queue: "queue--666f6f",
      retryAll: vi.fn(),
    })).resolves.toBeUndefined()

    expect(onError).toHaveBeenCalledOnce()
    expect(ack).toHaveBeenCalledOnce()
    expect(retry).not.toHaveBeenCalled()
    expect(report).toHaveBeenCalledTimes(2)
  })

  it.each([
    ["inherited", Object.create({ retry: { delay: "30s" } })],
    ["callable", Object.assign(() => undefined, { retry: { delay: "30s" } })],
    ["array", Object.assign([], { retry: { delay: "30s" } })],
  ].flatMap(([kind, action]) => [false, true].map(nonRetryable => ({ kind, action, nonRetryable }))))("ignores $kind Cloudflare retry directives with non-retryable error $nonRetryable", async ({ action, nonRetryable }) => {
    const ack = vi.fn()
    const retry = vi.fn()
    const onError = vi.fn(() => action)
    const batchHandler = createCloudflareQueueBatchHandler({
      onError,
      onMessage: async () => {
        throw nonRetryable
          ? queueErrorDiagnostics.QUEUE_UNSUPPORTED_OPTION({ options: "`region`", provider: "cloudflare" })
          : new Error("boom")
      },
    })

    await batchHandler({
      ackAll: vi.fn(),
      messages: [{ ack, attempts: 1, body: "fail", id: "1", retry }],
      queue: "queue--666f6f",
      retryAll: vi.fn(),
    })

    expect(ack).toHaveBeenCalledTimes(nonRetryable ? 1 : 0)
    expect(retry).toHaveBeenCalledTimes(nonRetryable ? 0 : 1)
    if (nonRetryable) expect(ack).toHaveBeenCalledWith()
    else expect(retry).toHaveBeenCalledWith({ delaySeconds: 10 })
  })

  it("maps Cloudflare send failures without exposing provider payloads", async () => {
    const cause = new Error("Bearer secret-token failed at https://queue.example/private")
    const binding = {
      send: vi.fn().mockRejectedValue(cause),
      sendBatch: vi.fn().mockRejectedValue(cause),
    }
    const client = createCloudflareQueueClient({ binding, driver: "cloudflare" })

    const [sendError] = await client.send({ email: "ava@example.com" })
    const [batchError] = await client.sendBatch([{ payload: { email: "ava@example.com" } }])

    expect(sendError).toMatchObject({
      cause,
      code: "QUEUE_PROVIDER_FAILED",
      why: "The cloudflare queue provider failed during send.",
    })
    expect(batchError).toMatchObject({
      cause,
      code: "QUEUE_PROVIDER_FAILED",
      why: "The cloudflare queue provider failed during send-batch.",
    })
    expect(JSON.stringify([sendError, batchError])).not.toMatch(/secret-token|queue\.example|private/)
  })

  it("returns abort and custom errors from Cloudflare send as provider failures", async () => {
    const abort = Object.assign(new Error("caller stopped queue send"), { name: "AbortError" })
    const custom = new ViteHubError("WELCOME_EMAIL_REJECTED", "Welcome email was rejected.")
    const send = vi.fn()
      .mockRejectedValueOnce(abort)
      .mockRejectedValueOnce(custom)
    const client = createCloudflareQueueClient({
      binding: { send, sendBatch: vi.fn(async () => {}) },
      driver: "cloudflare",
    })

    await expect(client.send({ email: "ava@example.com" })).resolves.toMatchObject([{ cause: abort, code: "QUEUE_PROVIDER_FAILED" }, undefined])
    await expect(client.send({ email: "ava@example.com" })).resolves.toMatchObject([{ cause: custom, code: "QUEUE_PROVIDER_FAILED" }, undefined])
  })

  it("redacts unsafe queue identifiers from definition lookup failures", async () => {
    const name = "https://user:secret-token@queue.example/private"

    const error = await namedQueueHandle(name).send({ email: "ava@example.com" }).catch(error => error)

    expect(error).toMatchObject({
      code: "QUEUE_DEFINITION_NOT_FOUND",
      why: "No Queue Definition has the requested name.",
    })
    expect(JSON.stringify(error)).not.toMatch(/secret-token|queue\.example|private|user:/)
  })

  it("rejects inherited Queue Definition markers", async () => {
    const handler = vi.fn(async () => {})
    setQueueRuntimeRegistry({
      inherited: async () => Object.create({ default: { run: handler } }),
    })

    await expect(namedQueueHandle("inherited").send({ email: "ava@example.com" })).rejects.toMatchObject({ code: "QUEUE_DEFINITION_NOT_FOUND" })
    expect(handler).not.toHaveBeenCalled()
  })

  it("rejects inherited Queue Definition handlers", async () => {
    const handler = vi.fn(async () => {})
    setQueueRuntimeRegistry({
      inherited: async () => Object.create({ run: handler }),
    })

    await expect(namedQueueHandle("inherited").send({ email: "ava@example.com" })).rejects.toMatchObject({ code: "QUEUE_DEFINITION_NOT_FOUND" })
    expect(handler).not.toHaveBeenCalled()
  })

  it("maps Queue Definition loader failures while retaining the internal cause", async () => {
    const cause = new Error("Bearer secret-token failed at https://queue.example/private")
    const name = "https://user:secret-token@queue.example/private"
    setQueueRuntimeRegistry({ [name]: async () => Promise.reject(cause) })

    const error = await namedQueueHandle(name).send({ email: "ava@example.com" }).catch(error => error)

    expect(error).toMatchObject({
      cause,
      code: "QUEUE_DEFINITION_LOAD_FAILED",
      why: "A Queue Definition failed to load.",
    })
    expect(JSON.stringify(error)).not.toMatch(/secret-token|queue\.example|private|user:/)
  })

  it("defaults omitted queue config to the Cloudflare provider", async () => {
    const send = vi.fn(async () => {})
    const worker = createQueueCloudflareWorker({
      app: async () => Response.json((await namedQueueHandle("welcome").send({ email: "ava@example.com" }))[1]),
      registry: {
        welcome: async () => ({
          default: {
            run: async () => {},
          },
        }),
      },
    })

    const response = await worker.fetch(new Request("https://example.com/"), {
      [getCloudflareQueueBindingName("welcome")]: {
        send,
        sendBatch: vi.fn(async () => {}),
      },
    }, { waitUntil: vi.fn() })

    expect(await response.json()).toEqual(expect.objectContaining({
      status: "queued",
    }))
    expect(send).toHaveBeenCalledTimes(1)
    expect(vercelQueueMock.send).not.toHaveBeenCalled()
  })

  it("reports a missing Cloudflare binding without deployment runtime defaults", async () => {
    setQueueRuntimeConfig({ cache: true, namePrefix: "", driver: "cloudflare" }, createCloudflareQueueRuntimeClient)
    setQueueRuntimeRegistry({
      welcome: async () => ({
        default: { run: async () => {} },
      }),
    })

    const binding = getCloudflareQueueBindingName("welcome")
    await expect(namedQueueHandle("welcome").send({ email: "ava@example.com" })).rejects.toMatchObject({
      code: "QUEUE_BINDING_NOT_FOUND",
      fix: expect.stringContaining("generated binding"),
      why: `The Cloudflare queue binding "${binding}" is not in the Worker env.`,
    })
  })

  it("isolates overlapping Cloudflare fetch environments", async () => {
    let arrivals = 0
    let release!: () => void
    const bothStarted = new Promise<void>(resolve => {
      release = resolve
    })
    const worker = createQueueCloudflareWorker({
      app: async () => {
        const before = getActiveCloudflareEnv()?.REQUEST_ID
        arrivals += 1
        if (arrivals === 2) release()
        await bothStarted
        return Response.json({ after: getActiveCloudflareEnv()?.REQUEST_ID, before })
      },
    })

    const [first, second] = await Promise.all([
      worker.fetch(new Request("https://example.com/first"), { REQUEST_ID: "first" }, { waitUntil: vi.fn() }),
      worker.fetch(new Request("https://example.com/second"), { REQUEST_ID: "second" }, { waitUntil: vi.fn() }),
    ])

    await expect(first.json()).resolves.toEqual({ after: "first", before: "first" })
    await expect(second.json()).resolves.toEqual({ after: "second", before: "second" })
  })

  it("isolates overlapping Cloudflare consumer environments", async () => {
    let arrivals = 0
    let release!: () => void
    const bothStarted = new Promise<void>(resolve => {
      release = resolve
    })
    const observed = new Map<string, unknown[]>()
    const worker = createQueueCloudflareWorker({
      registry: {
        welcome: async () => ({
          default: {
            run: async ({ payload }) => {
              const requestId = String(payload && typeof payload === "object" && "requestId" in payload ? payload.requestId : "")
              const values = [getActiveCloudflareEnv()?.REQUEST_ID]
              observed.set(requestId, values)
              arrivals += 1
              if (arrivals === 2) release()
              await bothStarted
              values.push(getActiveCloudflareEnv()?.REQUEST_ID)
            },
          },
        }),
      },
    })
    const createBatch = (requestId: string) => ({
      ackAll: vi.fn(),
      messages: [{ ack: vi.fn(), attempts: 1, body: { requestId }, id: requestId, retry: vi.fn() }],
      queue: "welcome",
      retryAll: vi.fn(),
    })

    await Promise.all([
      worker.queue(createBatch("first"), { REQUEST_ID: "first" }, { waitUntil: vi.fn() }),
      worker.queue(createBatch("second"), { REQUEST_ID: "second" }, { waitUntil: vi.fn() }),
    ])

    expect(observed.get("first")).toEqual(["first", "first"])
    expect(observed.get("second")).toEqual(["second", "second"])
  })

  it("ignores inherited physical queue definitions", async () => {
    const handler = vi.fn(async () => {})
    const definitions = Object.create({ evil: "welcome" }) as Record<string, string>
    const worker = createQueueCloudflareWorker({
      definitions,
      registry: { welcome: async () => ({ default: { run: handler } }) },
    })

    await expect(worker.queue({
      ackAll: vi.fn(),
      messages: [{ ack: vi.fn(), attempts: 1, body: "x", id: "1", retry: vi.fn() }],
      queue: "evil",
      retryAll: vi.fn(),
    }, {}, { waitUntil: vi.fn() })).rejects.toMatchObject({ code: "QUEUE_DEFINITION_NOT_FOUND" })
    expect(handler).not.toHaveBeenCalled()
  })

  it("dispatches prefixed physical names in manually constructed Cloudflare workers", async () => {
    const handler = vi.fn(async () => {})
    const worker = createQueueCloudflareWorker({
      queue: { namePrefix: "preview-", driver: "cloudflare" },
      registry: {
        abcdefghijklmnop: async () => ({
          default: { run: handler },
        }),
        welcome: async () => ({
          default: { run: handler },
        }),
      },
    })

    await worker.queue({
      ackAll: vi.fn(),
      messages: [{ ack: vi.fn(), attempts: 1, body: { id: 1 }, id: "1", retry: vi.fn() }],
      queue: "preview-queue--77656c636f6d65",
      retryAll: vi.fn(),
    }, {}, { waitUntil: vi.fn() })

    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ payload: { id: 1 } }))
    await worker.queue({
      ackAll: vi.fn(),
      messages: [{ ack: vi.fn(), attempts: 1, body: { id: 2 }, id: "2", retry: vi.fn() }],
      queue: "preview-queue--6162636465666768696a6b6c6d6e6f70",
      retryAll: vi.fn(),
    }, {}, { waitUntil: vi.fn() })
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ payload: { id: 2 } }))

    await worker.queue({
      ackAll: vi.fn(),
      messages: [{ ack: vi.fn(), attempts: 1, body: { id: 3 }, id: "3", retry: vi.fn() }],
      queue: "preview-welcome",
      retryAll: vi.fn(),
    }, {}, { waitUntil: vi.fn() })
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ payload: { id: 3 } }))

    await expect(worker.queue({
      ackAll: vi.fn(),
      messages: [],
      queue: "queue--77656c636f6d65",
      retryAll: vi.fn(),
    }, {}, { waitUntil: vi.fn() })).rejects.toMatchObject({ code: "QUEUE_DEFINITION_NOT_FOUND" })
    await expect(worker.queue({
      ackAll: vi.fn(),
      messages: [],
      queue: "preview-welcome-0123456789abcdef0123456789abcdef",
      retryAll: vi.fn(),
    }, {}, { waitUntil: vi.fn() })).rejects.toMatchObject({ code: "QUEUE_DEFINITION_NOT_FOUND" })
  })

  it.each([
    ["a prefixed name", { queue: { namePrefix: "preview-", driver: "cloudflare" as const } }, "preview-queue--77656c636f6d65", "welcome", "welcome"],
    ["a bounded name", { queue: { namePrefix: `${"deployment".repeat(8)}-`, driver: "cloudflare" as const } }, getCloudflareQueueName("welcome", `${"deployment".repeat(8)}-`), "welcome", "welcome"],
    ["a generated mapping", { definitions: { "preview-queue--77656c636f6d65": "welcome" } }, "preview-queue--77656c636f6d65", "welcome", "welcome"],
    ["a non-ASCII name", { queue: { namePrefix: "preview-", driver: "cloudflare" as const } }, "preview-queue--636166c3a9", "café", "preview-queue--636166c3a9"],
  ])("identifies the queue in delivery reports of %s", async (_case, options, physicalName, definitionName, reportedName) => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {})
    const handler = vi.fn(async () => { throw new Error("SMTP down") })
    const worker = createQueueCloudflareWorker({ ...options, registry: { [definitionName]: async () => ({ default: { run: handler } }) } })
    const retry = vi.fn()

    await worker.queue({
      ackAll: vi.fn(),
      messages: [{ ack: vi.fn(), attempts: 1, body: {}, id: "1", retry }],
      queue: physicalName,
      retryAll: vi.fn(),
    }, {}, { waitUntil: vi.fn() })

    expect(handler).toHaveBeenCalledOnce()
    expect(retry).toHaveBeenCalledOnce()
    expect(report.mock.calls[0]?.[1]).toMatchObject({ queue: reportedName })
  })

  it("derives bounded physical names from manual worker registries", async () => {
    const handler = vi.fn(async () => {})
    const worker = createQueueCloudflareWorker({
      queue: { namePrefix: `${"deployment".repeat(8)}-`, driver: "cloudflare" },
      registry: {
        "images/nested/optimization-aaaaaaaa": async () => ({ default: { run: handler } }),
      },
    })

    await worker.queue({
      ackAll: vi.fn(),
      messages: [{ ack: vi.fn(), attempts: 1, body: { id: 1 }, id: "1", retry: vi.fn() }],
      queue: "deploymentdeploymentdeployment-f537f0129ff2b8673b34a44f70a00fad",
      retryAll: vi.fn(),
    }, {}, { waitUntil: vi.fn() })

    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ payload: { id: 1 } }))
  })

  it("rejects unknown physical and logical Cloudflare queue mappings", async () => {
    const worker = createQueueCloudflareWorker({
      definitions: { "preview-queue--77656c636f6d65": "missing" },
      registry: {},
    })
    const createBatch = (queue: string) => ({
      ackAll: vi.fn(),
      messages: [{ ack: vi.fn(), attempts: 1, body: {}, id: "1", retry: vi.fn() }],
      queue,
      retryAll: vi.fn(),
    })

    await expect(worker.queue(createBatch("unknown"), {}, { waitUntil: vi.fn() })).rejects.toMatchObject({ code: "QUEUE_DEFINITION_NOT_FOUND", why: "No Queue Definition has the name \"unknown\"." })
    await expect(worker.queue(createBatch("preview-queue--77656c636f6d65"), {}, { waitUntil: vi.fn() })).rejects.toMatchObject({ code: "QUEUE_DEFINITION_NOT_FOUND", why: "No Queue Definition has the name \"missing\"." })
  })

  it("uses nested Cloudflare waitUntil for deferred dispatch", async () => {
    const send = vi.fn(async () => {})
    const waitUntil = vi.fn()
    const sendBatch = vi.fn(async () => {})

    setQueueRuntimeConfig({ driver: "cloudflare" }, createCloudflareQueueRuntimeClient)
    setQueueRuntimeRegistry({
      welcome: async () => ({
        default: {
          run: async () => {},
        },
      }),
    })

    await runWithQueueRuntimeEvent({
      context: {
        cloudflare: {
          context: { waitUntil },
          env: {
            [getCloudflareQueueBindingName("welcome")]: { send, sendBatch },
          },
        },
      },
    }, async () => {
      namedQueueHandle("welcome").defer({ email: "ava@example.com" })
      await Promise.resolve()
    })

    expect(waitUntil).toHaveBeenCalledTimes(1)
    await waitUntil.mock.calls[0]?.[0]
    expect(send).toHaveBeenCalledTimes(1)
    expect(vercelQueueMock.send).not.toHaveBeenCalled()
  })

  it("binds Cloudflare waitUntil to the original owner", async () => {
    const send = vi.fn(async () => {})
    const sendBatch = vi.fn(async () => {})
    const owner = {
      calls: 0,
      waitUntil(this: { calls: number }, promise: Promise<unknown>) {
        this.calls += 1
        void promise
      },
    }

    setQueueRuntimeConfig({ driver: "cloudflare" }, createCloudflareQueueRuntimeClient)
    setQueueRuntimeRegistry({
      welcome: async () => ({
        default: {
          run: async () => {},
        },
      }),
    })

    await runWithQueueRuntimeEvent({
      req: {
        runtime: {
          cloudflare: {
            context: owner,
            env: {
              [getCloudflareQueueBindingName("welcome")]: { send, sendBatch },
            },
          },
        },
      },
    }, async () => {
      namedQueueHandle("welcome").defer({ email: "ava@example.com" })
      await Promise.resolve()
    })

    expect(owner.calls).toBe(1)
  })

  it("uses request waitUntil for deferred Cloudflare queue dispatch", async () => {
    const send = vi.fn(async () => {})
    const sendBatch = vi.fn(async () => {})
    const waitUntil = vi.fn()

    setQueueRuntimeConfig({ driver: "cloudflare" }, createCloudflareQueueRuntimeClient)
    setQueueRuntimeRegistry({
      welcome: async () => ({
        default: {
          run: async () => {},
        },
      }),
    })

    await runWithQueueRuntimeEvent({
      req: {
        runtime: {
          cloudflare: {
            env: {
              [getCloudflareQueueBindingName("welcome")]: { send, sendBatch },
            },
          },
        },
        waitUntil,
      },
    }, async () => {
      namedQueueHandle("welcome").defer({ email: "ava@example.com" })
      await Promise.resolve()
    })

    expect(waitUntil).toHaveBeenCalledTimes(1)
    await waitUntil.mock.calls[0]?.[0]
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("uses request runtime Cloudflare context for deferred dispatch", async () => {
    const send = vi.fn(async () => {})
    const waitUntil = vi.fn()

    setQueueRuntimeConfig({ driver: "cloudflare" }, createCloudflareQueueRuntimeClient)
    setQueueRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => {} } }),
    })

    await runWithQueueRuntimeEvent({
      req: {
        runtime: {
          cloudflare: {
            context: { waitUntil },
            env: { [getCloudflareQueueBindingName("welcome")]: { send, sendBatch: vi.fn() } },
          },
        },
      },
    }, async () => {
      namedQueueHandle("welcome").defer({ email: "ava@example.com" })
      await Promise.resolve()
    })

    expect(waitUntil).toHaveBeenCalledTimes(1)
    await waitUntil.mock.calls[0]?.[0]
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("clears the active Cloudflare env for an explicitly unbound request", async () => {
    const send = vi.fn(async () => {})
    setQueueRuntimeConfig({ driver: "cloudflare" }, createCloudflareQueueRuntimeClient)
    setQueueRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => {} } }),
    })

    const env = { [getCloudflareQueueBindingName("welcome")]: { send, sendBatch: vi.fn() } }
    await runWithQueueRequestEvent({ env }, async () => {
      expect((await namedQueueHandle("welcome").send({ email: "first@example.com" }))[0]).toBeUndefined()

      await expect(runWithQueueRequestEvent({ env: undefined }, () => namedQueueHandle("welcome").send({ email: "second@example.com" }))).rejects.toMatchObject({
        code: "QUEUE_BINDING_NOT_FOUND",
      })
    })
    expect(send).toHaveBeenCalledTimes(1)
  })

  describe("job.retry on Cloudflare", () => {
    const deliver = async (definition: QueueDefinition, attempts = 1) => {
      const message = { ack: vi.fn(), attempts, body: "x", id: "1", retry: vi.fn() }
      const worker = createQueueCloudflareWorker({ registry: { welcome: async () => ({ default: definition }) } })
      await worker.queue({ ackAll: vi.fn(), messages: [message], queue: "welcome", retryAll: vi.fn() }, {}, { waitUntil: vi.fn() })
      return message
    }

    it.each([["90s", 90], ["5m", 300], ["1200ms", 2]] as const)("retries the message after delay %j in %s seconds, with no error", async (delay, delaySeconds) => {
      const report = vi.spyOn(console, "error").mockImplementation(() => {})
      const onError = vi.fn()
      const message = await deliver({ onError, run: ({ retry }) => { retry({ delay }); return new Response(null, { status: 500 }) } })
      expect(message.retry).toHaveBeenCalledExactlyOnceWith({ delaySeconds })
      expect(message.ack).not.toHaveBeenCalled()
      expect(onError).not.toHaveBeenCalled()
      expect(report).not.toHaveBeenCalled()
    })

    it.each([
      ["QUEUE_RETRY_DELAY_TOO_LONG", { delay: "2h" }, 1],
      ["QUEUE_RETRY_DELAY_TOO_LONG", { delay: "3601s" }, 1],
    ] as const)("fails the job with %s for %j in attempt %s", async (code, options, attempts) => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      const onError = vi.fn()
      const message = await deliver({ onError, run: ({ retry }) => retry(options) }, attempts)
      expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code }), expect.anything(), expect.anything())
      expect(message.ack).toHaveBeenCalledOnce()
      expect(message.retry).not.toHaveBeenCalled()
    })

    it("reports exhausted retries and leaves the message to Cloudflare", async () => {
      const report = vi.spyOn(console, "error").mockImplementation(() => {})
      const onError = vi.fn()
      const definition: QueueDefinition = { onError, retries: { limit: 1 }, run: ({ retry }) => retry({ delay: "1m" }) }
      const first = await deliver(definition)
      const last = await deliver(definition, 2)

      expect(first.retry).toHaveBeenCalledExactlyOnceWith({ delaySeconds: 60 })
      expect(last.ack).not.toHaveBeenCalled()
      expect(last.retry).toHaveBeenCalledExactlyOnceWith()
      expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: "QUEUE_RETRY_EXHAUSTED" }), last, expect.anything())
      expect(report).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({
        error: expect.objectContaining({ code: "QUEUE_RETRY_EXHAUSTED" }), retryable: false,
      }))
    })

    it("honors explicit acknowledgement of exhausted retries", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      const message = await deliver({ onError: () => "ack", retries: { limit: 0 }, run: ({ retry }) => retry({ delay: "0s" }) })
      expect(message.ack).toHaveBeenCalledOnce()
      expect(message.retry).not.toHaveBeenCalled()
    })

    it("acknowledges a successful handler without serializing its result", async () => {
      const report = vi.spyOn(console, "error").mockImplementation(() => {})
      const message = await deliver({ run: () => 1n })
      expect(message.ack).toHaveBeenCalledOnce()
      expect(message.retry).not.toHaveBeenCalled()
      expect(report).not.toHaveBeenCalled()
    })

    it("fails a message whose handler returns a failed HTTP status", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      const message = await deliver({ run: () => new Response(null, { status: 503 }) }, 1)
      expect(message.ack).not.toHaveBeenCalled()
      expect(message.retry).toHaveBeenCalledExactlyOnceWith({ delaySeconds: 10 })
    })
  })
})

describe("vercel provider", () => {
  it.each(["unused", "consumed", "locked"])("preserves hosted callback Requests from an independent Fetch implementation with a %s body", async (state) => {
    const request = runInNewContext(`
      new Request("https://queue.example.test/callback", { method: "POST", body: "payload" })
    `, { Request: ForeignRequest }) as Request
    expect(request.constructor).not.toBe(Request)
    expect(Object.getPrototypeOf(request) === Request.prototype).toBe(false)
    expect(request).not.toBeInstanceOf(Request)
    if (state === "consumed") await request.text()
    const reader = state === "locked" ? request.body?.getReader() : undefined
    let captured: unknown
    vercelQueueMock.handleCallback.mockImplementationOnce(() => async (...values: unknown[]) => {
      captured = values[0]
      return "handled"
    })
    const definition = { run: async () => undefined }
    setQueueRuntimeConfig({ driver: "vercel", region: "iad1" }, createVercelQueueRuntimeClient)
    setQueueRuntimeRegistry({ welcome: async () => ({ default: definition }) })

    expect(await (await handleHostedVercelQueueCallback(request, "welcome", definition)).json()).toBe("handled")
    expect(captured).toBe(request)
    expect(request.bodyUsed).toBe(state === "consumed")
    reader?.releaseLock()
    if (state !== "consumed") expect(await request.text()).toBe("payload")
  })

  it("uses the sdk send and callback contract", async () => {
    const send = vi.fn(async () => ({ messageId: "message-1" }))
    const handleCallback = vi.fn(() => async () => new Response("queued"))
    const client = await createVercelQueueClient({
      client: {
        handleCallback,
        send,
      },
      driver: "vercel",
      topic: "topic--77656c636f6d65",
    })

    await client.send({ email: "ava@example.com" })
    expect(send).toHaveBeenCalledWith("topic--77656c636f6d65", { email: "ava@example.com" }, expect.objectContaining({
      idempotencyKey: expect.any(String),
    }))

    const response = await client.callback(async () => {}, {})(new Request("https://example.com"))
    expect(response).toBeInstanceOf(Response)
    expect(handleCallback).toHaveBeenCalledTimes(1)
  })

  it("sends with the OIDC token of VERCEL_OIDC_TOKEN_FILE in a Vercel Daemon", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-queue-oidc-"))
    const tokenFile = join(directory, "token")
    await writeFile(tokenFile, "first-token\n")
    vi.stubEnv("VERCEL_OIDC_TOKEN_FILE", tokenFile)
    try {
      const client = await createVercelQueueClient({ driver: "vercel", region: "iad1", topic: "topic--77656c636f6d65" })
      await client.send({ email: "ava@example.com" })
      expect(vercelQueueMock.options).toEqual({ region: "iad1", token: "first-token" })
      await writeFile(tokenFile, "second-token\n")
      await client.send({ email: "ava@example.com" })
      expect(vercelQueueMock.options).toEqual({ region: "iad1", token: "second-token" })
      expect(vercelQueueMock.send).toHaveBeenCalledTimes(2)
    }
    finally {
      vi.unstubAllEnvs()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("sends Vercel batches through sendBatch with an idempotency key on every job", async () => {
    const sendBatch = vi.fn(async (_topic: string, messages: readonly unknown[]) => messages.map((_, index) => index === 1
      ? { messageId: null, status: "deferred" as const }
      : { messageId: `message-${index}`, status: "sent" as const }))
    const client = await createVercelQueueClient({
      client: { handleCallback: vi.fn(), send: vi.fn(), sendBatch },
      driver: "vercel",
      topic: "topic--77656c636f6d65",
    })

    await expect(client.sendBatch([
      { payload: { email: "ava@example.com" }, retention: undefined },
      { payload: { email: "ben@example.com" }, delay: "4500ms", idempotencyKey: "welcome-ben", retention: "60.5s" },
    ], { delay: "1m", retention: "60.5s" })).resolves.toEqual([undefined, [
      { messageId: "message-0", status: "queued" },
      { messageId: undefined, status: "queued" },
    ]])
    expect(sendBatch).toHaveBeenCalledExactlyOnceWith("topic--77656c636f6d65", [
      { delaySeconds: 60, idempotencyKey: expect.stringMatching(/^queue_/), payload: { email: "ava@example.com" }, retentionSeconds: 61 },
      { delaySeconds: 5, idempotencyKey: "welcome-ben", payload: { email: "ben@example.com" }, retentionSeconds: 61 },
    ])
  })

  it.each([60, "-60s", "forever"])("returns RUNTIME_DURATION_INVALID for a retention of %j and does not call Vercel", async (retention) => {
    const send = vi.fn(async () => ({ messageId: "message-1" }))
    const sendBatch = vi.fn(async () => [{ messageId: "message-1", status: "sent" as const }])
    const client = await createVercelQueueClient({
      client: { handleCallback: vi.fn(), send, sendBatch },
      driver: "vercel",
      topic: "topic--77656c636f6d65",
    })

    // @ts-expect-error The test passes a number, which is not a Duration.
    const [sendError] = await client.send({}, { retention })
    // @ts-expect-error The test passes a number, which is not a Duration.
    const [batchError] = await client.sendBatch([{ body: {} }], { retention })
    expect(sendError).toMatchObject({ code: "RUNTIME_DURATION_INVALID", why: expect.stringContaining(`\`retention\` is ${JSON.stringify(retention)}`) })
    expect(batchError).toMatchObject({ code: "RUNTIME_DURATION_INVALID" })
    expect(send).not.toHaveBeenCalled()
    expect(sendBatch).not.toHaveBeenCalled()
  })

  it("returns QUEUE_PROVIDER_FAILED with the per-job results when Vercel rejects a batch job", async () => {
    const results = [
      { messageId: "message-0", status: "sent" as const },
      { error: "Payload too large", retryable: false, status: "failed" as const, statusCode: 413 },
    ]
    const client = await createVercelQueueClient({
      client: { handleCallback: vi.fn(), send: vi.fn(), sendBatch: vi.fn(async () => results) },
      driver: "vercel",
      topic: "topic--77656c636f6d65",
    })

    const [error, sent] = await client.sendBatch([{ payload: 1 }, { payload: 2 }])
    expect(sent).toBeUndefined()
    expect(error).toMatchObject({ code: "QUEUE_PROVIDER_FAILED", cause: { results } })
  })

  it.each(["mixed results", "a request-level error"])("reuses caller-provided Vercel batch keys after %s", async (failure) => {
    const results = [
      { messageId: "message-0", status: "sent" as const },
      { messageId: "message-1", status: "sent" as const },
    ]
    const sendBatch = vi.fn<NonNullable<VercelQueueSDK["sendBatch"]>>().mockResolvedValue(results)
    if (failure === "mixed results") {
      sendBatch.mockResolvedValueOnce([
        results[0]!,
        { error: "Unavailable", retryable: true, status: "failed", statusCode: 503 },
      ])
    } else {
      sendBatch.mockRejectedValueOnce(new Error("Connection lost after acceptance"))
    }
    const client = await createVercelQueueClient({
      client: { handleCallback: vi.fn(), send: vi.fn(), sendBatch },
      driver: "vercel",
      topic: "topic--77656c636f6d65",
    })
    const items = [{ payload: 1, idempotencyKey: "job-1" }, { payload: 2, idempotencyKey: "job-2" }]

    const [error] = await client.sendBatch(items)
    expect(error).toMatchObject({ code: "QUEUE_PROVIDER_FAILED" })
    await expect(client.sendBatch(items)).resolves.toEqual([undefined, [
      { messageId: "message-0", status: "queued" },
      { messageId: "message-1", status: "queued" },
    ]])
    expect(sendBatch.mock.calls.map(([, messages]) => messages.map(message => message.idempotencyKey))).toEqual([
      ["job-1", "job-2"],
      ["job-1", "job-2"],
    ])
  })

  it("generates fresh keys when retrying a Vercel batch without caller-provided keys", async () => {
    const sendBatch = vi.fn<NonNullable<VercelQueueSDK["sendBatch"]>>()
      .mockResolvedValueOnce([
        { messageId: "message-0", status: "sent" },
        { error: "Unavailable", retryable: true, status: "failed", statusCode: 503 },
      ])
      .mockResolvedValue([
        { messageId: "message-0-retry", status: "sent" },
        { messageId: "message-1", status: "sent" },
      ])
    const client = await createVercelQueueClient({
      client: { handleCallback: vi.fn(), send: vi.fn(), sendBatch },
      driver: "vercel",
      topic: "topic--77656c636f6d65",
    })
    const items = [{ payload: 1 }, { payload: 2 }]

    const [error] = await client.sendBatch(items)
    expect(error).toMatchObject({ code: "QUEUE_PROVIDER_FAILED" })
    const [retryError] = await client.sendBatch(items)
    expect(retryError).toBeUndefined()
    expect(sendBatch).toHaveBeenCalledTimes(2)
    const [first, retry] = sendBatch.mock.calls.map(([, messages]) => messages)
    for (const [index, message] of first!.entries()) {
      expect(message.idempotencyKey).toMatch(/^queue_/)
      expect(retry![index]!.idempotencyKey).toMatch(/^queue_/)
      expect(retry![index]!.idempotencyKey).not.toBe(message.idempotencyKey)
    }
    expect(items).toEqual([{ payload: 1 }, { payload: 2 }])
  })

  it("fails a Vercel batch explicitly when the client has no sendBatch", async () => {
    const client = await createVercelQueueClient({
      client: { handleCallback: vi.fn(), send: vi.fn() },
      driver: "vercel",
      topic: "topic--77656c636f6d65",
    })

    const [error] = await client.sendBatch([{ payload: 1 }])
    expect(error).toMatchObject({ code: "QUEUE_PROVIDER_FAILED", cause: expect.objectContaining({ message: expect.stringContaining("sendBatch()") }) })
  })

  it("uses an installed @vercel/queue client that has stable sendBatch", async () => {
    const { QueueClient } = await vi.importActual<typeof import("@vercel/queue")>("@vercel/queue")
    expect(typeof new QueueClient({ region: "iad1" }).sendBatch).toBe("function")
  })

  it("rejects a null direct Vercel SDK client", async () => {
    await expect(createVercelQueueClient({
      client: null as never,
      driver: "vercel",
      topic: "topic--77656c636f6d65",
    })).rejects.toMatchObject({ code: "QUEUE_VERCEL_SDK_INVALID" })
  })

  it("accepts class-backed direct Vercel SDK clients", async () => {
    class QueueClient {
      handleCallback() {
        return async () => new Response("class")
      }

      async send() {
        return { messageId: "class" }
      }
    }

    const client = await createVercelQueueClient({
      client: new QueueClient(),
      driver: "vercel",
      topic: "topic--77656c636f6d65",
    })

    await expect(client.send({ email: "ava@example.com" })).resolves.toEqual([undefined, {
      messageId: "class",
      status: "queued",
    }])
  })

  it("uses provider region as the default send region", async () => {
    const send = vi.fn(async () => ({ messageId: "message-1" }))
    const client = await createVercelQueueClient({
      client: {
        handleCallback: vi.fn(() => async () => new Response("queued")),
        send,
      },
      driver: "vercel",
      region: "fra1",
      topic: "topic--77656c636f6d65",
    })

    await client.send({ email: "ava@example.com" })
    await client.send({ email: "ava@example.com" }, { region: "iad1" })

    expect(send).toHaveBeenNthCalledWith(1, "topic--77656c636f6d65", { email: "ava@example.com" }, expect.objectContaining({
      idempotencyKey: expect.any(String),
      region: "fra1",
    }))
    expect(send).toHaveBeenNthCalledWith(2, "topic--77656c636f6d65", { email: "ava@example.com" }, expect.objectContaining({
      idempotencyKey: expect.any(String),
      region: "iad1",
    }))
  })

  it("maps Vercel send failures without exposing provider payloads", async () => {
    const cause = new Error("Bearer secret-token failed at https://queue.example/private")
    const client = await createVercelQueueClient({
      client: {
        handleCallback: vi.fn(() => async () => new Response("queued")),
        send: vi.fn().mockRejectedValue(cause),
      },
      driver: "vercel",
      topic: "topic--77656c636f6d65",
    })

    const [error] = await client.send({ email: "ava@example.com" })

    expect(error).toMatchObject({
      cause,
      code: "QUEUE_PROVIDER_FAILED",
      why: "The vercel queue provider failed during send.",
    })
    expect(JSON.stringify(error)).not.toMatch(/secret-token|queue\.example|private/)
  })

  it("accepts a deferred Vercel send response without a message id", async () => {
    const response = { messageId: null }
    const client = await createVercelQueueClient({
      client: {
        handleCallback: vi.fn(() => async () => new Response("queued")),
        send: vi.fn().mockResolvedValue(response),
      },
      driver: "vercel",
      topic: "topic--77656c636f6d65",
    })

    await expect(client.send({ email: "ava@example.com" })).resolves.toEqual([undefined, {
      messageId: undefined,
      status: "queued",
    }])
  })

  it("rejects a Vercel send response without a message id property", async () => {
    const client = await createVercelQueueClient({
      client: {
        handleCallback: vi.fn(() => async () => new Response("queued")),
        send: vi.fn().mockResolvedValue({}),
      },
      driver: "vercel",
      topic: "topic--77656c636f6d65",
    })

    const [error] = await client.send({ email: "ava@example.com" })

    expect(error).toMatchObject({
      code: "QUEUE_PROVIDER_INVALID_RESPONSE",
    })
  })

  it.each([
    [null, null],
    [{ messageId: "" }, { messageId: "" }],
  ])("maps malformed Vercel send responses without exposing provider payloads", async (response, cause) => {
    const client = await createVercelQueueClient({
      client: {
        handleCallback: vi.fn(() => async () => new Response("queued")),
        send: vi.fn().mockResolvedValue(response),
      },
      driver: "vercel",
      topic: "topic--77656c636f6d65",
    })

    const [error] = await client.send({ email: "ava@example.com" })

    expect(error).toMatchObject({
      cause,
      code: "QUEUE_PROVIDER_INVALID_RESPONSE",
    })
    expect(JSON.stringify(error)).not.toMatch(/providerSecret|missing-message-id|"cause"/)
  })

  it("rejects inherited Vercel SDK exports", async () => {
    const inherited = {
      QueueClient: class {
        send = async () => ({ messageId: "inherited" })
        handleCallback = () => async () => new Response("inherited")
      },
    }
    Object.defineProperty(globalThis, "__vitehubVercelQueue", {
      configurable: true,
      value: Object.create(inherited),
    })

    await expect(createVercelQueueClient({ driver: "vercel", region: "iad1", topic: "topic--77656c636f6d65" })).rejects.toMatchObject({
      code: "QUEUE_VERCEL_SDK_INVALID",
    })
  })

  it("redacts Vercel SDK load failures while retaining the internal cause", async () => {
    const cause = new Error("Cannot load secret-token from https://queue.example/private")
    Object.defineProperty(globalThis, "__vitehubVercelQueue", {
      configurable: true,
      get() {
        throw cause
      },
    })

    const error = await createVercelQueueClient({
      driver: "vercel",
      topic: "topic--77656c636f6d65",
    }).catch(error => error)

    expect(error).toMatchObject({
      cause,
      code: "QUEUE_VERCEL_SDK_UNAVAILABLE",
    })
    expect(JSON.stringify(error)).not.toMatch(/secret-token|queue\.example|private/)
  })

  it.each([302, 400, 500])("retries a Vercel handler that returns HTTP %s", async (status) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const retry = vi.fn(() => ({ afterSeconds: 30 }))
    const acknowledge = vi.fn()
    const definition = {
      run: async () => new Response("failed", { status }),
      callbackOptions: { retry },
    }
    const metadata = { deliveryCount: 1, messageId: "message-1" }
    vercelQueueMock.handleCallback.mockImplementationOnce((handler, options) => async () => {
      try {
        await (handler as (payload: unknown, metadata: unknown) => Promise<unknown>)({}, metadata)
        acknowledge()
      } catch (error) {
        return (options as VercelQueueCallbackOptions).retry?.(error, metadata)
      }
    })
    setQueueRuntimeConfig({ driver: "vercel", region: "iad1" }, createVercelQueueRuntimeClient)
    setQueueRuntimeRegistry({ welcome: async () => ({ default: definition }) })

    const result = await handleHostedVercelQueueCallback(new Request("https://example.com"), "welcome", definition)

    expect(acknowledge).not.toHaveBeenCalled()
    expect(retry).toHaveBeenCalledWith(expect.objectContaining({ message: `Queue handler returned HTTP ${status}`, status }), metadata)
    expect(await result.json()).toEqual({ afterSeconds: 30 })
  })

  it.each([undefined, 200, 204])("accepts a successful Vercel handler with status %s", async (status) => {
    const definition = { run: async () => status === undefined ? undefined : new Response(null, { status }) }
    vercelQueueMock.handleCallback.mockImplementationOnce(handler => async () => {
      await (handler as (payload: unknown) => Promise<unknown>)({})
      return "acknowledged"
    })
    setQueueRuntimeConfig({ driver: "vercel", region: "iad1" }, createVercelQueueRuntimeClient)
    setQueueRuntimeRegistry({ welcome: async () => ({ default: definition }) })

    expect(await (await handleHostedVercelQueueCallback(new Request("https://example.com"), "welcome", definition)).json()).toBe("acknowledged")
  })

  it.each([
    [200, false], [200, true], [503, false], [503, true],
  ] as const)("releases a Vercel handler's HTTP %s body when cancellation rejects=%s", async (status, rejects) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const cancel = vi.fn(() => rejects ? Promise.reject(new Error("cleanup failed")) : Promise.resolve())
    const response = new Response(new ReadableStream({ cancel }), { status })
    const retry = vi.fn(() => ({ afterSeconds: 30 }))
    const acknowledge = vi.fn()
    const definition = { run: async () => response, callbackOptions: { retry } }
    vercelQueueMock.handleCallback.mockImplementationOnce((handler, options) => async () => {
      try {
        await (handler as (payload: unknown) => Promise<unknown>)({})
        acknowledge()
      } catch (error) {
        return (options as VercelQueueCallbackOptions).retry?.(error, {})
      }
    })
    setQueueRuntimeConfig({ driver: "vercel", region: "iad1" }, createVercelQueueRuntimeClient)
    setQueueRuntimeRegistry({ welcome: async () => ({ default: definition }) })

    await handleHostedVercelQueueCallback(new Request("https://example.com"), "welcome", definition)

    expect(cancel).toHaveBeenCalledTimes(1)
    expect(acknowledge).toHaveBeenCalledTimes(status === 200 ? 1 : 0)
    expect(retry).toHaveBeenCalledTimes(status === 503 ? 1 : 0)
    if (status === 503) expect(retry).toHaveBeenCalledWith(expect.objectContaining({ status: 503 }), expect.anything())
  })

  it("retries after the retries delay when the Vercel retry callback returns undefined", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {})
    const retry = vi.fn(() => undefined)
    const definition = {
      run: async () => {
        throw new ViteHubError("INVALID_PAYLOAD", "Invalid payload.", { cause: new Error("private provider detail") })
      },
      callbackOptions: { retry },
    }
    const metadata = { deliveryCount: 3, messageId: "message-3" }

    vercelQueueMock.handleCallback.mockImplementationOnce((handler, options) => async () => {
      try {
        await (handler as (payload: unknown, metadata: unknown) => Promise<unknown>)({}, metadata)
      } catch (error) {
        return (options as VercelQueueCallbackOptions).retry?.(error, metadata)
      }
    })
    setQueueRuntimeConfig({ driver: "vercel", region: "iad1" }, createVercelQueueRuntimeClient)
    setQueueRuntimeRegistry({ welcome: async () => ({ default: definition }) })

    const result = await handleHostedVercelQueueCallback(new Request("https://example.com"), "welcome", definition)

    expect(await result.json()).toEqual({ afterSeconds: 40 })
    expect(retry).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]?.[1]).toMatchObject({
      attempts: 3,
      id: "message-3",
      provider: "vercel",
      queue: "welcome",
      retryable: true,
    })
    expect(JSON.stringify(report.mock.calls[0]?.[1])).not.toContain("private provider detail")
  })

  it.each([
    [{ limit: 3 }, 4, { acknowledge: true }],
    [{ limit: 3 }, 3, { afterSeconds: 40 }],
    [{ backoff: "constant", delay: "1m", limit: 10 }, 5, { afterSeconds: 60 }],
    [{ delay: "2h", limit: 1 }, 1, { afterSeconds: 3600 }],
    [{ delay: "10s", limit: 10, maxDelay: "30s" }, 2, { afterSeconds: 20 }],
    [{ delay: "10s", limit: 10, maxDelay: "30s" }, 6, { afterSeconds: 30 }],
    [{ delay: "10m", limit: 10, maxDelay: "2h" }, 9, { afterSeconds: 3600 }],
    [{ delay: "1500ms" }, 1, { afterSeconds: 2 }],
    [{ delay: "10s", maxDelay: "1500ms" }, 1, { afterSeconds: 1 }],
    [{ delay: "10s", maxDelay: "500ms" }, 1, { afterSeconds: 0 }],
  ] as const)("follows retries %j on Vercel after delivery %s", async (retries, deliveryCount, directive) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const definition = { run: async () => { throw new Error("SMTP down") }, retries }
    vercelQueueMock.handleCallback.mockImplementationOnce((handler, options) => async () => {
      try {
        await (handler as (payload: unknown, metadata: unknown) => Promise<unknown>)({}, { deliveryCount })
      } catch (error) {
        return (options as VercelQueueCallbackOptions).retry?.(error, { deliveryCount, messageId: "message-1" })
      }
    })
    setQueueRuntimeConfig({ driver: "vercel", region: "iad1" }, createVercelQueueRuntimeClient)
    setQueueRuntimeRegistry({ welcome: async () => ({ default: definition }) })

    const result = await handleHostedVercelQueueCallback(new Request("https://example.com"), "welcome", definition)

    expect(await result.json()).toEqual(directive)
  })

  it.each([
    { deliveryCount: 1, expiresIn: 7200, limit: 1, retrySeconds: 3600 },
    { deliveryCount: 1, expiresIn: 60, limit: 1, retrySeconds: 59 },
    { deliveryCount: 1, expiresIn: 0, limit: 1, retrySeconds: undefined },
    { deliveryCount: 2, expiresIn: 7200, limit: 0, retrySeconds: undefined },
  ])("bounds Vercel SDK leases and redeliveries (%j)", async ({ deliveryCount, expiresIn, limit, retrySeconds }) => {
    const now = new Date("2026-01-01T00:00:00Z")
    vi.spyOn(Date, "now").mockReturnValue(now.getTime())
    vi.spyOn(console, "error").mockImplementation(() => {})
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }))
    const sdk = await vi.importActual<typeof import("@vercel/queue")>("@vercel/queue")
    Object.defineProperty(globalThis, "__vitehubVercelQueue", { configurable: true, value: sdk })
    process.env.VERCEL_QUEUE_BASE_URL = "https://broker.example.com"
    process.env.VERCEL_QUEUE_TOKEN = "test-token"
    const handler = vi.fn(async () => { throw new Error("SMTP down") })
    const definition = { run: handler, retries: { delay: "2h", limit } } satisfies QueueDefinition
    setQueueRuntimeConfig({ driver: "vercel", region: "iad1" }, createVercelQueueRuntimeClient)
    setQueueRuntimeRegistry({ welcome: async () => ({ default: definition }) })

    const request = new Request("https://example.com", {
      body: "{}",
      headers: {
        "ce-type": "com.vercel.queue.v2beta",
        "ce-vqsconsumergroup": "welcome",
        "ce-vqsdeliverycount": String(deliveryCount),
        "ce-vqsexpiresat": new Date(now.getTime() + expiresIn * 1000).toISOString(),
        "ce-vqsmessageid": "message-1",
        "ce-vqsqueuename": "welcome",
        "ce-vqsreceipthandle": "receipt-1",
        "content-type": "application/json",
      },
      method: "POST",
    })
    const result = await handleHostedVercelQueueCallback(request, "welcome", definition)

    expect(result.status).toBe(200)
    expect(handler).toHaveBeenCalledTimes(deliveryCount > limit + 1 ? 0 : 1)
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch.mock.calls[0]?.[1]).toMatchObject(retrySeconds === undefined
      ? { method: "DELETE" }
      : { body: JSON.stringify({ visibilityTimeoutSeconds: retrySeconds }), method: "PATCH" })
  })

  it.each([
    { deliveryCount: 1, expiresIn: 7200, limit: 3, retrySeconds: 300 },
    { deliveryCount: 2, expiresIn: 120, limit: 3, retrySeconds: 119 },
    { deliveryCount: 4, expiresIn: 7200, limit: 3, retrySeconds: undefined },
  ])("redelivers a Vercel job after job.retry with no error (%j)", async ({ deliveryCount, expiresIn, limit, retrySeconds }) => {
    const now = new Date("2026-01-01T00:00:00Z")
    vi.spyOn(Date, "now").mockReturnValue(now.getTime())
    const report = vi.spyOn(console, "error").mockImplementation(() => {})
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }))
    const sdk = await vi.importActual<typeof import("@vercel/queue")>("@vercel/queue")
    Object.defineProperty(globalThis, "__vitehubVercelQueue", { configurable: true, value: sdk })
    process.env.VERCEL_QUEUE_BASE_URL = "https://broker.example.com"
    process.env.VERCEL_QUEUE_TOKEN = "test-token"
    const callbackRetry = vi.fn(() => undefined)
    const definition = {
      callbackOptions: { retry: callbackRetry },
      run: vi.fn((job: QueueJob) => job.retry({ delay: "5m" })),
      retries: { limit },
    } satisfies QueueDefinition
    setQueueRuntimeConfig({ driver: "vercel", region: "iad1" }, createVercelQueueRuntimeClient)
    setQueueRuntimeRegistry({ welcome: async () => ({ default: definition }) })

    const request = new Request("https://example.com", {
      body: "{}",
      headers: {
        "ce-type": "com.vercel.queue.v2beta",
        "ce-vqsconsumergroup": "welcome",
        "ce-vqsdeliverycount": String(deliveryCount),
        "ce-vqsexpiresat": new Date(now.getTime() + expiresIn * 1000).toISOString(),
        "ce-vqsmessageid": "message-1",
        "ce-vqsqueuename": "welcome",
        "ce-vqsreceipthandle": "receipt-1",
        "content-type": "application/json",
      },
      method: "POST",
    })
    const result = await handleHostedVercelQueueCallback(request, "welcome", definition)

    expect(result.status).toBe(200)
    expect(definition.run).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledOnce()
    expect(callbackRetry).not.toHaveBeenCalled()
    if (retrySeconds === undefined) {
      expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: "DELETE" })
      expect(report.mock.calls[0]?.[1]).toMatchObject({ error: { code: "QUEUE_RETRY_EXHAUSTED" }, retryable: false })
    }
    else {
      expect(fetch.mock.calls[0]?.[1]).toMatchObject({ body: JSON.stringify({ visibilityTimeoutSeconds: retrySeconds }), method: "PATCH" })
      expect(report).not.toHaveBeenCalled()
    }
  })

  it("preserves an explicit Vercel retry directive", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const retry = vi.fn(() => ({ afterSeconds: 30 } as const))
    const definition = {
      run: async () => {
        throw new ViteHubError("INVALID_PAYLOAD", "Invalid payload.")
      },
      callbackOptions: { retry },
    }
    const metadata = { deliveryCount: 1, messageId: "message-1" }

    vercelQueueMock.handleCallback.mockImplementationOnce((handler, options) => async () => {
      try {
        await (handler as (payload: unknown, metadata: unknown) => Promise<unknown>)({}, metadata)
      } catch (error) {
        return (options as VercelQueueCallbackOptions).retry?.(error, metadata)
      }
    })
    setQueueRuntimeConfig({ driver: "vercel", region: "iad1" }, createVercelQueueRuntimeClient)
    setQueueRuntimeRegistry({ welcome: async () => ({ default: definition }) })

    const result = await handleHostedVercelQueueCallback(new Request("https://example.com"), "welcome", definition)

    expect(await result.json()).toEqual({ afterSeconds: 30 })
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it("infers the sdk region from the Vercel runtime env", async () => {
    process.env.VERCEL_REGION = "iad1"

    const client = await createVercelQueueClient({
      driver: "vercel",
      topic: "topic--77656c636f6d65",
    })

    await client.send({ email: "ava@example.com" })

    expect(vercelQueueMock.options).toEqual({ region: "iad1" })
    expect(vercelQueueMock.send).toHaveBeenCalledWith("topic--77656c636f6d65", { email: "ava@example.com" }, expect.objectContaining({
      idempotencyKey: expect.any(String),
    }))
  })

  it("sends to the local Vercel Queue broker of VERCEL_QUEUE_BASE_URL in a build", async () => {
    process.env.VERCEL_QUEUE_BASE_URL = "http://127.0.0.1:4100/queues"
    process.env.VERCEL_QUEUE_TOKEN = "local-token"

    await createVercelQueueClient({ driver: "vercel", topic: "topic--77656c636f6d65" })

    expect(vercelQueueMock.options).toEqual({ deploymentId: null, region: "iad1", resolveBaseUrl: expect.any(Function), token: "local-token" })
    expect(vercelQueueMock.options?.resolveBaseUrl?.().href).toBe("http://127.0.0.1:4100/queues")
  })

  it("ignores VERCEL_QUEUE_BASE_URL on a Vercel deployment", async () => {
    process.env.VERCEL_DEPLOYMENT_ID = "dpl_123"
    process.env.VERCEL_QUEUE_BASE_URL = "http://127.0.0.1:4100"
    process.env.VERCEL_REGION = "fra1"

    await createVercelQueueClient({ driver: "vercel", topic: "topic--77656c636f6d65" })

    expect(vercelQueueMock.options).toEqual({ region: "fra1" })
  })

  it.each([
    { baseUrl: "http://127.0.0.1:4100", token: undefined },
    { baseUrl: "127.0.0.1:4100", token: "local-token" },
    { baseUrl: "localhost:4100", token: "local-token" },
  ])("rejects an incomplete local Vercel Queue broker $baseUrl", async ({ baseUrl, token }) => {
    process.env.VERCEL_QUEUE_BASE_URL = baseUrl
    if (token) process.env.VERCEL_QUEUE_TOKEN = token

    await expect(createVercelQueueClient({ driver: "vercel", topic: "topic--77656c636f6d65" })).rejects.toMatchObject({
      code: "QUEUE_VERCEL_LOCAL_BROKER_INVALID",
    })
  })

  it("infers the sdk region from Nitro request headers", async () => {
    await runWithQueueRuntimeEvent({ req: { headers: { "x-vercel-id": "fra1::iad1::request" } } }, async () => {
      const client = await createVercelQueueClient({
        driver: "vercel",
        topic: "topic--77656c636f6d65",
      })

      await client.send({ email: "ava@example.com" })
    })

    expect(vercelQueueMock.options).toEqual({ region: "fra1" })
  })

it("does not cache regions inferred from Vercel requests", async () => {
    setQueueRuntimeConfig({ driver: "vercel" }, createVercelQueueRuntimeClient)
    setQueueRuntimeRegistry({
      welcome: async () => ({ run: async () => {} }),
    })

    await runWithQueueRuntimeEvent({ req: { headers: { "x-vercel-id": "fra1::request" } } }, () => namedQueueHandle("welcome").send({ email: "ava@example.com" }))
    expect(vercelQueueMock.options).toEqual({ region: "fra1" })
    await runWithQueueRuntimeEvent({ req: { headers: { "x-vercel-id": "iad1::request" } } }, () => namedQueueHandle("welcome").send({ email: "ava@example.com" }))
    expect(vercelQueueMock.options).toEqual({ region: "iad1" })
  })

  it.each([
    { explicit: "sfo1", queue: "fra1", runtime: "iad1", expected: "sfo1" },
    { explicit: undefined, queue: "fra1", runtime: "iad1", expected: "fra1" },
    { explicit: undefined, queue: undefined, runtime: "iad1", expected: "iad1" },
  ])("shares globally selected region $expected across request contexts", async ({ explicit, queue, runtime, expected }) => {
    if (queue) process.env.QUEUE_REGION = queue;
    process.env.VERCEL_REGION = runtime;
    setQueueRuntimeConfig({ driver: "vercel", region: explicit }, createVercelQueueRuntimeClient);
    setQueueRuntimeRegistry({ welcome: async () => ({ run: async () => {} }) });
    const first = await runWithQueueRuntimeEvent({ request: new Request("https://example.com", { headers: { "ce-vqsregion": "ams1" } }) }, () => loadQueueClient("welcome"));
    const second = await runWithQueueRuntimeEvent({ req: { headers: { "x-vercel-id": "hnd1::request" } } }, () => loadQueueClient("welcome"));
    expect(first).toBe(second);
    expect(vercelQueueMock.options).toEqual({ region: expected });
  });

  it("prefers the queue-region header while keeping request-selected clients separate", async () => {
    setQueueRuntimeConfig({ driver: "vercel" }, createVercelQueueRuntimeClient);
    setQueueRuntimeRegistry({ welcome: async () => ({ run: async () => {} }) });
    const first = await runWithQueueRuntimeEvent({ request: new Request("https://example.com", { headers: { "ce-vqsregion": "fra1", "x-vercel-id": "iad1::request" } }) }, () => loadQueueClient("welcome"));
    expect(vercelQueueMock.options).toEqual({ region: "fra1" });
    const second = await runWithQueueRuntimeEvent({ req: { headers: new Headers({ "ce-vqsregion": "hnd1" }) } }, () => loadQueueClient("welcome"));
    expect(first).not.toBe(second);
    expect(vercelQueueMock.options).toEqual({ region: "hnd1" });
  });

  it("uses Vercel waitUntil for deferred dispatch", async () => {
    process.env.VERCEL_REGION = "iad1"
    setQueueRuntimeConfig({ driver: "vercel" }, createVercelQueueRuntimeClient)
    setQueueRuntimeRegistry({
      "welcome-email": async () => ({
        default: {
          run: async () => {},
        },
      }),
    })

    runWithQueueRuntimeEvent({ waitUntil: hostedVercelWaitUntil }, () => namedQueueHandle("welcome-email").defer({ email: "ava@example.com" }))

    expect(vercelFunctionsMock.waitUntil).toHaveBeenCalledTimes(1)
    await vercelFunctionsMock.waitUntil.mock.calls[0]?.[0]
    expect(vercelQueueMock.send).toHaveBeenCalledTimes(1)
  })
})

it("reads regions from a request created in another realm", () => {
  const request = runInNewContext(`(() => {
    class Headers {}
    Headers.prototype.get = BaseHeaders.prototype.get
    class Request {
      constructor(input, init) {
        const request = new BaseRequest(input, init)
        Object.setPrototypeOf(request.headers, Headers.prototype)
        Object.setPrototypeOf(request, Request.prototype)
        return request
      }
    }
    Object.defineProperty(Request.prototype, "headers", {
      get: BaseRequest.prototype.__lookupGetter__("headers"),
    })
    return new Request("https://example.com", {
      headers: { "ce-vqsregion": "ams1" },
    })
  })()`, { BaseRequest: ForeignRequest, BaseHeaders: ForeignHeaders })
  expect(request).not.toBeInstanceOf(Request)
  expect(runWithQueueRuntimeEvent({ request }, () => resolveVercelQueueRegion(undefined))).toMatchObject({ region: "ams1" })
})

it("falls back to Vercel ID when a request has no queue-region header", () => {
  const request = new Request("https://example.com", {
    headers: { "x-vercel-id": "iad1::request" },
  })
  expect(runWithQueueRuntimeEvent({ request }, () => resolveVercelQueueRegion(undefined))).toMatchObject({ region: "iad1" })
})

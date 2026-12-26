import { afterEach, describe, expect, it, vi } from "vitest"

import { createCloudflareQueueRuntimeClient } from "../src/internal/runtime/cloudflare-client.ts"
import { createQueueCloudflareWorker } from "../src/internal/runtime/cloudflare-vite.ts"
import { getCloudflareQueueBindingName } from "../src/integrations/cloudflare.ts"
import { runWithQueueRequestEvent, setQueueRuntimeConfig, setQueueRuntimeIdempotency, setQueueRuntimeRegistry } from "../src/internal/runtime/state.ts"
import { createVercelQueueClient } from "../src/drivers/vercel.ts"
import { loadQueueClient, namedQueueHandle } from "../src/runtime/client.ts"
import { deferred } from "./support/deferred.ts"

import type { QueueClient } from "../src/types.ts"

const registry = { welcome: async () => ({ run: async () => {} }) }
const config = { driver: "vercel", region: "iad1" } as const

function createClient() {
  return createVercelQueueClient({
    client: { handleCallback: () => async () => new Response(), send: async () => ({ messageId: "message-1" }) },
    driver: "vercel",
    topic: "welcome",
  })
}

afterEach(() => {
  setQueueRuntimeConfig(undefined)
  setQueueRuntimeIdempotency(undefined)
  setQueueRuntimeRegistry(undefined)
})

describe("Queue client cache lifecycle", () => {
  it("shares a pending creation and reuses its client", async () => {
    const pending = deferred<QueueClient>()
    const started = deferred<void>()
    const factory = vi.fn(() => {
      started.resolve()
      return pending.promise
    })
    setQueueRuntimeConfig(config, factory)
    setQueueRuntimeRegistry(registry)

    const first = loadQueueClient("welcome")
    await started.promise
    const second = loadQueueClient("welcome")
    const client = await createClient()
    pending.resolve(client)

    expect(await first).toBe(client)
    expect(await second).toBe(client)
    expect(await loadQueueClient("welcome")).toBe(client)
    expect(factory).toHaveBeenCalledTimes(1)
  })

  it.each(["throw", "reject"] as const)("retries a failed creation after a factory %s", async (failure) => {
    const cause = new Error("provider unavailable")
    const client = await createClient()
    const factory = vi.fn<() => Promise<QueueClient>>(() => Promise.resolve(client)).mockImplementationOnce(() => {
      if (failure === "throw") throw cause
      return Promise.reject(cause)
    })
    setQueueRuntimeConfig(config, factory)
    setQueueRuntimeRegistry(registry)

    await expect(loadQueueClient("welcome")).rejects.toMatchObject({ cause })
    expect(await loadQueueClient("welcome")).toBe(client)
    expect(await loadQueueClient("welcome")).toBe(client)
    expect(factory).toHaveBeenCalledTimes(2)
  })

  it.each([
    ["config", "pending"],
    ["config", "resolved"],
    ["registry", "pending"],
    ["registry", "resolved"],
  ] as const)("keeps a %s replacement with a %s client when the old creation fails", async (reset, replacementState) => {
    const old = deferred<QueueClient>()
    const oldStarted = deferred<void>()
    const replacement = deferred<QueueClient>()
    const replacementStarted = deferred<void>()
    const client = await createClient()
    const factory = vi.fn<() => Promise<QueueClient>>(() => Promise.resolve(client))
      .mockImplementationOnce(() => {
        oldStarted.resolve()
        return old.promise
      })
      .mockImplementationOnce(() => {
        replacementStarted.resolve()
        return replacement.promise
      })
    setQueueRuntimeConfig(config, factory)
    setQueueRuntimeRegistry(registry)

    const first = loadQueueClient("welcome")
    const failed = expect(first).rejects.toMatchObject({ cause: new Error("old creation failed") })
    await oldStarted.promise
    if (reset === "config") setQueueRuntimeConfig(config, factory)
    else setQueueRuntimeRegistry(registry)
    const second = loadQueueClient("welcome")
    await replacementStarted.promise
    if (replacementState === "resolved") {
      replacement.resolve(client)
      await second
    }

    old.reject(new Error("old creation failed"))
    await failed
    const third = loadQueueClient("welcome")
    replacement.resolve(client)

    expect(await second).toBe(client)
    expect(await third).toBe(client)
    expect(await loadQueueClient("welcome")).toBe(client)
    expect(factory).toHaveBeenCalledTimes(2)
  })

  it("caches Cloudflare queue clients per binding and invalidates when idempotency changes", async () => {
    const firstBinding = { send: vi.fn(async () => {}), sendBatch: vi.fn(async () => {}) }
    const secondBinding = { send: vi.fn(async () => {}), sendBatch: vi.fn(async () => {}) }
    const bindingName = getCloudflareQueueBindingName("welcome")
    const factory = vi.fn(createCloudflareQueueRuntimeClient)
    setQueueRuntimeConfig({ driver: "cloudflare" }, factory)
    setQueueRuntimeRegistry(registry)

    const [a1, a2] = await runWithQueueRequestEvent({ env: { [bindingName]: firstBinding } }, async () => [
      await loadQueueClient("welcome"),
      await loadQueueClient("welcome"),
    ])
    const b1 = await runWithQueueRequestEvent({ env: { [bindingName]: secondBinding } }, () => loadQueueClient("welcome"))
    expect(a1).toBe(a2)
    expect(b1).not.toBe(a1)
    expect(factory).toHaveBeenCalledTimes(2)

    setQueueRuntimeIdempotency(async (_key, send) => {
      await send()
      return [undefined, undefined]
    })
    const a3 = await runWithQueueRequestEvent({ env: { [bindingName]: firstBinding } }, () => loadQueueClient("welcome"))
    expect(a3).not.toBe(a1)
    expect(factory).toHaveBeenCalledTimes(3)
  })

  it("loads the Queue Definition once per send() and sendBatch() and preserves cache across Cloudflare worker batches", async () => {
    const binding = { send: vi.fn(async () => {}), sendBatch: vi.fn(async () => {}) }
    const otherBinding = { send: vi.fn(async () => {}), sendBatch: vi.fn(async () => {}) }
    const bindingName = getCloudflareQueueBindingName("welcome")
    const env = { [bindingName]: binding }
    const otherEnv = { [bindingName]: otherBinding }
    const loadedClients: QueueClient[] = []
    const run = vi.fn(async () => {
      loadedClients.push(await loadQueueClient("welcome"))
    })
    const definition = { run }
    const load = vi.fn(async () => definition)
    const cfRegistry = { welcome: load }
    const factory = vi.fn(createCloudflareQueueRuntimeClient)
    setQueueRuntimeConfig({ driver: "cloudflare" }, factory)
    setQueueRuntimeRegistry(cfRegistry)

    await runWithQueueRequestEvent({ env }, async () => {
      await namedQueueHandle("welcome").send({ id: 1 })
      await namedQueueHandle("welcome").sendBatch([{ payload: { id: 2 } }])
    })
    expect(load).toHaveBeenCalledTimes(2)
    expect(factory).toHaveBeenCalledTimes(1)

    const worker = createQueueCloudflareWorker({
      definitions: { "queue--77656c636f6d65": "welcome" },
      queue: { driver: "cloudflare" },
      registry: cfRegistry,
    })
    const batch = () => ({
      ackAll: vi.fn(),
      messages: [{ ack: vi.fn(), attempts: 1, body: { payload: { id: 3 } }, id: "m1", retry: vi.fn() }],
      queue: "queue--77656c636f6d65",
      retryAll: vi.fn(),
    })
    await worker.queue(batch(), env, { waitUntil: vi.fn() })
    await worker.queue(batch(), env, { waitUntil: vi.fn() })
    await worker.queue(batch(), otherEnv, { waitUntil: vi.fn() })
    expect(run).toHaveBeenCalledTimes(3)
    expect(loadedClients).toHaveLength(3)
    expect(loadedClients[0]).toBe(loadedClients[1])
    expect(loadedClients[2]).not.toBe(loadedClients[0])
  })
})

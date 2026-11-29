import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { QueueClient } from "@vercel/queue"
import { afterEach, expect, it, vi } from "vitest"

import { createVercelQueueBroker } from "./local/vercel-queue-broker.mjs"
import { createVercelBridge, writeWebResponse } from "./local/vercel-bridge.mjs"

type Delivery = { deliveryCount: number, payload: unknown }
type Handler = (payload: unknown, metadata: { deliveryCount: number }) => Promise<void>

const topic = "topic--726576696577"
const consumer = "api_Svitehub_Squeues_Svercel_Sreview_Dfunc"
const path = "/api/vitehub/queues/vercel/review"
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.unstubAllEnvs()
})

async function startQueue(handler: Handler, options: { retry?: () => { afterSeconds: number } | undefined, visibilityTimeoutSeconds?: number } = {}) {
  const deliveries: Delivery[] = []
  let completedCallbacks = 0
  let client: QueueClient | undefined
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const headers = new Headers(Object.entries(req.headers).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
    const request = new Request(new URL(req.url ?? "/", "http://127.0.0.1"), { body: Buffer.concat(chunks), headers, method: req.method })
    if (new URL(request.url).pathname !== path || !client) return writeWebResponse(res, new Response(null, { status: 404 }))
    const callback = client.handleCallback(async (payload, metadata) => {
      deliveries.push({ deliveryCount: metadata.deliveryCount, payload })
      await handler(payload, metadata)
    }, { retry: options.retry })
    const response = await callback(request)
    completedCallbacks += 1
    await writeWebResponse(res, response)
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const broker = await createVercelQueueBroker({ consumers: [{ consumer, path, topic }], origin, visibilityTimeoutSeconds: options.visibilityTimeoutSeconds })
  cleanups.push(() => new Promise(resolve => server.close(() => resolve())), () => broker.close())
  client = new QueueClient({ deploymentId: null, region: "iad1", resolveBaseUrl: () => new URL(broker.baseUrl), token: broker.token })
  return { broker, client, deliveries, get completedCallbacks() { return completedCallbacks } }
}

async function waitFor(check: () => boolean, timeout = 5000) {
  const deadline = performance.now() + timeout
  while (!check()) {
    if (performance.now() > deadline) throw new Error("The broker did not deliver in time.")
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

it("delivers a sent message once to the function of its topic and keeps it after the acknowledgement", async () => {
  const { client, deliveries } = await startQueue(async () => {}, { visibilityTimeoutSeconds: 0.2 })

  const { messageId } = await client.send(topic, { runId: "run-1" })

  await waitFor(() => deliveries.length === 1)
  await new Promise(resolve => setTimeout(resolve, 500))
  expect(messageId).toMatch(/^msg_/)
  expect(deliveries).toEqual([{ deliveryCount: 1, payload: { runId: "run-1" } }])
})

it("delivers a message again after the retry directive of a failed handler", async () => {
  let failures = 1
  const { client, deliveries } = await startQueue(async () => {
    if (failures-- > 0) throw new Error("first attempt fails")
  }, { retry: () => ({ afterSeconds: 0 }) })

  await client.send(topic, { runId: "run-2" })

  await waitFor(() => deliveries.length === 2)
  expect(deliveries.map(delivery => delivery.deliveryCount)).toEqual([1, 2])
})

it("delivers a message again when the lease ends without an acknowledgement", async () => {
  let failures = 1
  const { client, deliveries } = await startQueue(async () => {
    if (failures-- > 0) throw new Error("first attempt fails")
  }, { visibilityTimeoutSeconds: 0.2 })

  await client.send(topic, { runId: "run-3" })

  await waitFor(() => deliveries.length === 2)
  expect(deliveries.map(delivery => delivery.deliveryCount)).toEqual([1, 2])
})

it("keeps one message for one idempotency key and waits for the delay", async () => {
  const { client, deliveries } = await startQueue(async () => {})
  const sentAt = Date.now()

  const first = await client.send(topic, { runId: "run-4" }, { delaySeconds: 1, idempotencyKey: "run-4" })
  const second = await client.send(topic, { runId: "run-4" }, { delaySeconds: 1, idempotencyKey: "run-4" })

  await waitFor(() => deliveries.length === 1)
  expect(Date.now() - sentAt).toBeGreaterThanOrEqual(1000)
  expect(second.messageId).toBe(first.messageId)
})

it("deduplicates acknowledged messages only until the original retention ends", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  const start = Date.now()
  const queue = await startQueue(async () => {})
  const options = { idempotencyKey: "retained", retentionSeconds: 60 }

  const first = await queue.client.send(topic, { runId: "original" }, options)
  await waitFor(() => queue.completedCallbacks === 1)

  vi.setSystemTime(start + 59_999)
  const duplicate = await queue.client.send(topic, { runId: "duplicate" }, options)
  expect(duplicate.messageId).toBe(first.messageId)

  vi.setSystemTime(start + 60_000)
  const next = await queue.client.send(topic, { runId: "next" }, options)
  expect(next.messageId).not.toBe(first.messageId)
  await waitFor(() => queue.completedCallbacks === 2)
  expect(queue.deliveries.map(delivery => delivery.payload)).toEqual([{ runId: "original" }, { runId: "next" }])
})

it("delivers each message of a batch", async () => {
  const { client, deliveries } = await startQueue(async () => {})

  const results = await client.sendBatch(topic, [{ payload: { runId: "a" } }, { payload: { runId: "b" } }])

  await waitFor(() => deliveries.length === 2)
  expect(results.map(result => result.status)).toEqual(["sent", "sent"])
  expect(deliveries.map(delivery => delivery.payload).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual([{ runId: "a" }, { runId: "b" }])
})

it("rejects a request without the broker token", async () => {
  const { broker } = await startQueue(async () => {})

  const response = await fetch(`${broker.baseUrl}/api/v3/topic/${topic}`, { body: "{}", method: "POST" })

  expect(response.status).toBe(401)
})

it.each(["missing server", "occupied port", "normal shutdown"])("restores the broker environment after %s", async (scenario) => {
  vi.stubEnv("VERCEL_QUEUE_BASE_URL", undefined)
  vi.stubEnv("VERCEL_QUEUE_TOKEN", "previous-token")
  const outputDir = await mkdtemp(join(tmpdir(), "vitehub-vercel-"))
  cleanups.push(() => rm(outputDir, { force: true, recursive: true }))
  const consumerDir = join(outputDir, "functions", `${path.slice(1)}.func`)
  await mkdir(consumerDir, { recursive: true })
  await writeFile(join(consumerDir, ".vc-config.json"), JSON.stringify({ experimentalTriggers: [{ consumer, topic, type: "queue/v2beta" }] }))

  const serverDir = join(outputDir, "functions", "__server.func")
  if (scenario !== "missing server") {
    await mkdir(serverDir)
    await writeFile(join(serverDir, "index.mjs"), "export default () => new Response()")
  }

  if (scenario === "occupied port") {
    const server = createServer()
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    cleanups.push(() => new Promise(resolve => server.close(() => resolve())))
    await expect(createVercelBridge({ outputDir, port: (server.address() as AddressInfo).port })).rejects.toMatchObject({ code: "EADDRINUSE" })
  }
  else if (scenario === "missing server") {
    await expect(createVercelBridge({ outputDir, port: 0 })).rejects.toThrow("Missing Vercel function entry")
  }
  else {
    const bridge = await createVercelBridge({ outputDir, port: 0 })
    await bridge.close()
  }

  expect(process.env.VERCEL_QUEUE_BASE_URL).toBeUndefined()
  expect(process.env.VERCEL_QUEUE_TOKEN).toBe("previous-token")
})

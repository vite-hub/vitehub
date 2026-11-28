import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

import { QueueClient } from "@vercel/queue"
import { afterEach, expect, it } from "vitest"

import { createVercelQueueBroker } from "./local/vercel-queue-broker.mjs"
import { writeWebResponse } from "./local/vercel-bridge.mjs"

type Delivery = { deliveryCount: number, payload: unknown }
type Handler = (payload: unknown, metadata: { deliveryCount: number }) => Promise<void>

const topic = "topic--726576696577"
const consumer = "api_Svitehub_Squeues_Svercel_Sreview_Dfunc"
const path = "/api/vitehub/queues/vercel/review"
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function startQueue(handler: Handler, options: { retry?: () => { afterSeconds: number } | undefined, visibilityTimeoutSeconds?: number } = {}) {
  const deliveries: Delivery[] = []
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
    await writeWebResponse(res, await callback(request))
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const broker = await createVercelQueueBroker({ consumers: [{ consumer, path, topic }], origin, visibilityTimeoutSeconds: options.visibilityTimeoutSeconds })
  cleanups.push(() => new Promise(resolve => server.close(() => resolve())), () => broker.close())
  client = new QueueClient({ deploymentId: null, region: "iad1", resolveBaseUrl: () => new URL(broker.baseUrl), token: broker.token })
  return { broker, client, deliveries }
}

async function waitFor(check: () => boolean, timeout = 5000) {
  const deadline = Date.now() + timeout
  while (!check()) {
    if (Date.now() > deadline) throw new Error("The broker did not deliver in time.")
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

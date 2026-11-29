import { randomBytes, randomUUID } from "node:crypto"
import { createServer } from "node:http"

const cloudEventType = "com.vercel.queue.v2beta"
const topicRoute = /^\/api\/v3\/topic\/([^/]+)(?:\/(batch)|\/consumer\/([^/]+)\/lease\/([^/]+))?$/
const defaultRetentionSeconds = 86_400

function json(res, status, body) {
  res.statusCode = status
  res.setHeader("content-type", "application/json")
  res.end(JSON.stringify(body))
}

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function readSeconds(headers, name) {
  const value = headers.get(name)
  if (value === null) return undefined
  const seconds = Number(value)
  if (!Number.isFinite(seconds) || seconds < 0) throw new RangeError(`${name} must be a number of seconds, got ${JSON.stringify(value)}.`)
  return seconds
}

function parseMultipartMixed(body, contentType) {
  const boundary = /boundary=([^;]+)/.exec(contentType ?? "")?.[1]
  if (!boundary) throw new RangeError("A batch needs a multipart/mixed boundary.")
  const delimiter = Buffer.from(`--${boundary}`)
  const parts = []
  let start = body.indexOf(delimiter)
  while (start !== -1) {
    const headerStart = start + delimiter.length
    if (body.subarray(headerStart, headerStart + 2).toString() === "--") break
    const headerEnd = body.indexOf("\r\n\r\n", headerStart)
    const next = body.indexOf(delimiter, headerEnd)
    if (headerEnd === -1 || next === -1) throw new RangeError("The batch body ends inside a part.")
    const headers = new Headers()
    for (const line of body.subarray(headerStart + 2, headerEnd).toString().split("\r\n")) {
      const colon = line.indexOf(":")
      if (colon > 0) headers.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim())
    }
    parts.push({ body: body.subarray(headerEnd + 4, next - 2), headers })
    start = next
  }
  return parts
}

export async function createVercelQueueBroker({ consumers, origin, visibilityTimeoutSeconds = 30 }) {
  const token = randomBytes(16).toString("hex")
  const messages = new Map()
  const sentKeys = new Map()

  function send(topic, payload, headers) {
    const idempotencyKey = headers.get("vqs-idempotency-key")
    const sentKey = idempotencyKey ? `${topic}\0${idempotencyKey}` : undefined
    const createdAt = new Date()
    const previous = sentKey ? sentKeys.get(sentKey) : undefined
    if (previous && createdAt < previous.expiresAt) return previous.messageId
    const messageId = `msg_${randomUUID()}`
    const delaySeconds = readSeconds(headers, "vqs-delay-seconds") ?? 0
    const retentionSeconds = readSeconds(headers, "vqs-retention-seconds") ?? defaultRetentionSeconds
    const expiresAt = new Date(createdAt.getTime() + retentionSeconds * 1000)
    for (const consumer of consumers.filter(candidate => candidate.topic === topic)) {
      const message = {
        consumer,
        contentType: headers.get("content-type") ?? "application/json",
        createdAt,
        deliveryCount: 0,
        expiresAt,
        messageId,
        payload,
        receiptHandle: undefined,
        timer: undefined,
      }
      messages.set(`${consumer.consumer}\0${messageId}`, message)
      leaseFor(message, delaySeconds)
    }
    if (sentKey) sentKeys.set(sentKey, { expiresAt, messageId })
    return messageId
  }

  function leaseFor(message, seconds) {
    clearTimeout(message.timer)
    message.timer = setTimeout(() => void deliverMessage(message), seconds * 1000)
    message.timer.unref?.()
  }

  function settle(message) {
    clearTimeout(message.timer)
    messages.delete(`${message.consumer.consumer}\0${message.messageId}`)
  }

  async function deliverMessage(message) {
    if (Date.now() >= message.expiresAt.getTime()) return settle(message)
    message.deliveryCount += 1
    message.receiptHandle = randomUUID()
    const visibilityDeadline = new Date(Date.now() + visibilityTimeoutSeconds * 1000)
    leaseFor(message, visibilityTimeoutSeconds)
    const request = new Request(new URL(message.consumer.path, origin), {
      body: message.payload,
      headers: {
        "ce-type": cloudEventType,
        "ce-vqsconsumergroup": message.consumer.consumer,
        "ce-vqscreatedat": message.createdAt.toISOString(),
        "ce-vqsdeliverycount": String(message.deliveryCount),
        "ce-vqsexpiresat": message.expiresAt.toISOString(),
        "ce-vqsmessageid": message.messageId,
        "ce-vqsqueuename": message.consumer.topic,
        "ce-vqsreceipthandle": message.receiptHandle,
        "ce-vqsvisibilitydeadline": visibilityDeadline.toISOString(),
        "content-type": message.contentType,
      },
      method: "POST",
    })
    try {
      const response = await fetch(request)
      await response.body?.cancel()
    }
    catch (error) {
      console.error(`[vercel-queue-broker] ${message.consumer.path} failed to take ${message.messageId}:`, error)
    }
  }

  function leaseRequest(topic, consumer, receiptHandle) {
    for (const message of messages.values()) {
      if (message.consumer.topic === topic && message.consumer.consumer === consumer && message.receiptHandle === receiptHandle) return message
    }
  }

  const server = createServer(async (req, res) => {
    try {
      if (req.headers.authorization !== `Bearer ${token}`) return json(res, 401, { error: "The local Vercel Queue broker needs VERCEL_QUEUE_TOKEN." })
      const url = new URL(req.url, "http://127.0.0.1")
      const match = topicRoute.exec(url.pathname)
      if (!match) return json(res, 404, { error: `No local Vercel Queue route for ${req.method} ${url.pathname}.` })
      const [, encodedTopic, batch, encodedConsumer, encodedHandle] = match
      const topic = decodeURIComponent(encodedTopic)
      const headers = new Headers(Object.entries(req.headers).filter(([, value]) => typeof value === "string"))
      if (req.method === "POST" && !batch && !encodedConsumer) {
        return json(res, 201, { messageId: send(topic, await readBody(req), headers) })
      }
      if (req.method === "POST" && batch) {
        const parts = parseMultipartMixed(await readBody(req), headers.get("content-type"))
        return json(res, 200, { results: parts.map(part => ({ messageId: send(topic, part.body, part.headers), status: "sent" })) })
      }
      if (encodedConsumer && (req.method === "DELETE" || req.method === "PATCH")) {
        const message = leaseRequest(topic, decodeURIComponent(encodedConsumer), decodeURIComponent(encodedHandle))
        if (!message) return json(res, 409, { error: "The receipt handle has no active lease." })
        if (req.method === "DELETE") settle(message)
        else leaseFor(message, JSON.parse((await readBody(req)).toString("utf8")).visibilityTimeoutSeconds)
        res.statusCode = 204
        return res.end()
      }
      return json(res, 405, { error: `The local Vercel Queue broker does not support ${req.method} ${url.pathname}.` })
    }
    catch (error) {
      json(res, error instanceof RangeError || error instanceof SyntaxError ? 400 : 500, { error: error instanceof Error ? error.message : String(error) })
    }
  })

  await new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise)
    server.listen(0, "127.0.0.1", resolvePromise)
  })

  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: async () => {
      for (const message of messages.values()) clearTimeout(message.timer)
      messages.clear()
      server.closeAllConnections()
      await new Promise(resolvePromise => server.close(resolvePromise))
    },
    token,
  }
}

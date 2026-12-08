import { checkInboundWebhook } from "@vite-hub/webhooks/verify"

import { channelErrors } from "../error-diagnostics.ts"
import { loadChannelDefinition, useChannel } from "./state.ts"

import type { ResultError } from "@vite-hub/runtime"
import type { ChannelWebhookRequest, WebhookChannelAdapter } from "../types.ts"

function receivesWebhooks<TAdapter>(adapter: TAdapter | undefined): adapter is TAdapter & WebhookChannelAdapter {
  return typeof adapter === "object" && adapter !== null && "webhook" in adapter
}

function errorResponse(error: ResultError<string>, status: number): Response {
  return Response.json({ accepted: false, ok: false, error: { code: error.code, message: error.message } }, { status })
}

function parseBody(request: Request, text: string, githubForm: boolean): unknown {
  const json = githubForm && request.headers.get("content-type")?.toLowerCase().startsWith("application/x-www-form-urlencoded")
    ? new URLSearchParams(text).get("payload") ?? ""
    : text
  return JSON.parse(json)
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes))
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("")
}

/**
 * Serves one inbound webhook of the Channel `name`: it checks the signature through `@vite-hub/webhooks`, reads the
 * event name and delivery ID, and gives the event to `useChannel(name).receive()`. That stores the delivery ID, so a
 * retry of the same delivery is a `duplicate`, and the `vitehub-channels` Queue retries the `on` handler when it throws.
 * It answers 401 for a bad signature and 503 when the provider should send the delivery again.
 */
export async function handleChannelWebhook(name: string, request: Request): Promise<Response> {
  const receivedAt = Date.now()
  const definition = await loadChannelDefinition(name)
  const adapter = definition?.adapter
  if (!receivesWebhooks(adapter)) return errorResponse(channelErrors.CHANNEL_DEFINITION_FAILED({ channel: name }), 404)
  if (request.method !== "POST") return Response.json({ accepted: false, ok: false, reason: "webhooks use POST" }, { status: 405, headers: { allow: "POST" } })
  const { webhook } = adapter
  const rawBody = new Uint8Array(await request.clone().arrayBuffer())
  const check = await checkInboundWebhook([webhook], request, { context: undefined, rawBody, receivedAt, requireHeader: true })
  if (!check.verified) {
    if (check.reason === "secret-unset") return errorResponse(channelErrors.CHANNEL_WEBHOOK_SECRET_UNSET({ channel: name }), 500)
    return errorResponse(channelErrors.CHANNEL_WEBHOOK_UNVERIFIED({ channel: name, header: check.header ?? webhook.header ?? "signature" }), 401)
  }
  const text = new TextDecoder().decode(rawBody)
  let payload: unknown
  try {
    payload = parseBody(request, text, webhook.signature === "github")
  }
  catch (cause) {
    return errorResponse(channelErrors.CHANNEL_WEBHOOK_INVALID_BODY({ cause, channel: name }), 400)
  }
  const headers = Object.fromEntries([...request.headers].map(([key, value]) => [key.toLowerCase(), value]))
  const webhookRequest: ChannelWebhookRequest = { headers, method: request.method, url: request.url }
  const event = webhook.event?.(payload, webhookRequest) ?? "webhook"
  const id = webhook.id?.(payload, webhookRequest) || await sha256Hex(rawBody)
  const [error, result] = await useChannel(name).receive({ name: event, id, data: payload })
  if (error) return errorResponse(error, error.code === "CHANNEL_INVALID_RECEIVE" ? 400 : 503)
  return Response.json({ accepted: result.status !== "ignored", ok: true, ...result })
}

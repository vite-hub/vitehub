import { inboundWebhookSignatureHeader, serverVariable, verifyInboundWebhook } from "@vite-hub/webhooks/verify"

import { agentHostOptions, channelErrors, channelsErrorDiagnostics } from "../error-diagnostics.ts"
import { loadChannelDefinition, useChannel } from "./state.ts"

import type { ResultError } from "@vite-hub/runtime"
import type { ChannelWebhookRequest, ChannelWebhookSecret, WebhookChannelAdapter } from "../types.ts"

type WebhookOptions = WebhookChannelAdapter["webhook"]

function receivesWebhooks<TAdapter>(adapter: TAdapter | undefined): adapter is TAdapter & WebhookChannelAdapter {
  return typeof adapter === "object" && adapter !== null && "webhook" in adapter
}

function errorResponse(error: Pick<ResultError<string>, "code" | "message">, status: number): Response {
  return Response.json({ accepted: false, ok: false, error: { code: error.code, message: error.message } }, { status })
}

async function resolveSecrets(secret: ChannelWebhookSecret | false | undefined): Promise<string[] | false | undefined> {
  if (secret === false || secret === undefined) return secret
  const value = typeof secret === "string" ? serverVariable(secret) : typeof secret === "function" ? await secret() : secret
  if (value === false) return false
  const text = typeof value === "object" ? value.unseal() : value
  const secrets = (text ?? "").split(",").map(item => item.trim()).filter(Boolean)
  return secrets.length ? secrets : undefined
}

async function verified(webhook: WebhookOptions, secrets: string[], request: Request, rawBody: Uint8Array<ArrayBuffer>, receivedAt: number): Promise<boolean> {
  const { signature } = webhook
  if (signature === undefined) return false
  const name = webhook.header ?? (typeof signature === "object" && "verify" in signature ? undefined : inboundWebhookSignatureHeader(signature))
  const header = name === undefined ? "" : request.headers.get(name)
  if (header === null) return false
  let valid = false
  for (const secret of secrets) {
    valid = (typeof signature === "object" && "verify" in signature
      ? await signature.verify({ header, rawBody, request: request.clone(), secret })
      : await verifyInboundWebhook({ signature, secret, header, rawBody, receivedAt })) || valid
  }
  return valid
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
 * It answers 401 for a bad signature and 503 when the provider should send the delivery again. Routes that advertise
 * their own access check set `requireSignature` so unsigned deliveries are never dispatched through them.
 */
export async function handleChannelWebhook(name: string, request: Request, options: { requireSignature?: boolean } = {}): Promise<Response> {
  const receivedAt = Date.now()
  const definition = await loadChannelDefinition(name)
  const adapter = definition?.adapter
  if (!receivesWebhooks(adapter)) return errorResponse(channelErrors.CHANNEL_DEFINITION_FAILED({ channel: name }), 404)
  if (request.method !== "POST") return Response.json({ accepted: false, ok: false, reason: "webhooks use POST" }, { status: 405, headers: { allow: "POST" } })
  const { webhook } = adapter
  const rawBody = new Uint8Array(await request.clone().arrayBuffer())
  const secrets = await resolveSecrets(webhook.secret)
  if (secrets === undefined) return errorResponse(channelErrors.CHANNEL_WEBHOOK_SECRET_UNSET({ channel: name }), 500)
  if (secrets === false ? options.requireSignature : !await verified(webhook, secrets, request, rawBody, receivedAt)) {
    const signature = webhook.signature
    const header = webhook.header ?? (signature === undefined || (typeof signature === "object" && "verify" in signature) ? "signature" : inboundWebhookSignatureHeader(signature) ?? "signature")
    return errorResponse(channelErrors.CHANNEL_WEBHOOK_UNVERIFIED({ channel: name, header }), 401)
  }
  const agentOptions = agentHostOptions.filter(option => webhook[option] !== undefined)
  if (agentOptions.length) {
    return errorResponse(channelsErrorDiagnostics.CHANNELS_WEBHOOK_NEEDS_AGENT({ channel: name, options: agentOptions.map(option => `\`${option}\``).join(" and ") }), 500)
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

import { isRecord } from "@vite-hub/internal/object"

import { channelErrors } from "../error-diagnostics.ts"

import type { ChannelSyncPlan, ChannelSyncProvider } from "./definition.ts"

interface TelegramChannelSyncOptions {
  apiBaseUrl?: string
  botToken: string
  mode: "disabled" | "webhook"
  secretToken?: string
}

function telegramApiUrl(options: TelegramChannelSyncOptions, method: string): string {
  const base = (options.apiBaseUrl || "https://api.telegram.org").replace(/\/+$/, "")
  return `${base}/bot${options.botToken}/${method}`
}

function redactTelegramDescription(
  description: string | undefined,
  options: TelegramChannelSyncOptions,
): string | undefined {
  let redacted = description?.trim()
  for (const secret of [options.botToken, options.secretToken]) {
    if (secret) redacted = redacted?.split(secret).join("[redacted]")
  }
  return redacted
}

async function telegramApi(
  options: TelegramChannelSyncOptions,
  fetchImpl: typeof fetch,
  method: string,
  body?: Record<string, unknown>,
): Promise<unknown> {
  let response: Response
  try {
    response = await fetchImpl(telegramApiUrl(options, method), {
      ...(body ? { body: JSON.stringify(body) } : {}),
      headers: { "content-type": "application/json" },
      method: "POST",
      signal: AbortSignal.timeout(30_000),
    })
  }
  catch (error) {
    throw channelErrors.CHANNEL_TELEGRAM_REQUEST_FAILED({ cause: error, method })
  }
  const result: unknown = await response.json().catch(() => undefined)
  if (!response.ok || !isRecord(result) || result.ok !== true || result.result === undefined) {
    const description = redactTelegramDescription(isRecord(result) && typeof result.description === "string" ? result.description : undefined, options)
    throw channelErrors.CHANNEL_TELEGRAM_REQUEST_REJECTED({ description, method, status: response.status })
  }
  return result.result
}

function telegramRemoteState(result: unknown): Record<string, unknown> {
  const info: Record<PropertyKey, unknown> = isRecord(result) ? result : {}
  return {
    customCertificate: info.has_custom_certificate === true,
    ...(typeof info.ip_address === "string" ? { ipAddress: info.ip_address } : {}),
    ...(typeof info.last_error_date === "number"
      ? { lastErrorAt: new Date(info.last_error_date * 1000).toISOString() }
      : {}),
    ...(typeof info.last_error_message === "string"
      ? { lastErrorMessage: info.last_error_message }
      : {}),
    ...(typeof info.max_connections === "number" ? { maxConnections: info.max_connections } : {}),
    pendingUpdateCount:
      typeof info.pending_update_count === "number" ? info.pending_update_count : 0,
    url: typeof info.url === "string" ? info.url : "",
  }
}

async function inspectTelegramWebhook(
  options: TelegramChannelSyncOptions,
  fetchImpl: typeof fetch,
): Promise<Record<string, unknown>> {
  return telegramRemoteState(
    await telegramApi(options, fetchImpl, "getWebhookInfo"),
  )
}

export function createTelegramChannelSyncProvider(
  options: TelegramChannelSyncOptions,
): ChannelSyncProvider {
  if (options.secretToken && !/^[A-Za-z0-9_-]{1,256}$/.test(options.secretToken)) {
    throw channelErrors.CHANNEL_TELEGRAM_WEBHOOK_SECRET_INVALID()
  }
  return {
    mode: options.mode,
    resourceKey: options.botToken,
    async apply(plan, fetchImpl) {
      if (plan.action === "none") return plan.current
      if (plan.action === "delete") {
        await telegramApi(options, fetchImpl, "deleteWebhook", {
          drop_pending_updates: false,
        })
      } else {
        const url = plan.desired.url
        if (typeof url !== "string" || !url)
          throw channelErrors.CHANNEL_TELEGRAM_WEBHOOK_URL_MISSING()
        await telegramApi(options, fetchImpl, "setWebhook", {
          allowed_updates: ["message"],
          drop_pending_updates: false,
          ...(options.secretToken ? { secret_token: options.secretToken } : {}),
          url,
        })
      }
      return await inspectTelegramWebhook(options, fetchImpl)
    },
    async plan({ desiredUrl, fetch, force }): Promise<ChannelSyncPlan> {
      const current = await inspectTelegramWebhook(options, fetch)
      const currentUrl = typeof current.url === "string" ? current.url : ""
      if (options.mode === "disabled") {
        return {
          action: currentUrl ? "delete" : "none",
          current,
          desired: { url: "" },
          ...(currentUrl ? { destructive: true } : {}),
        }
      }
      if (!desiredUrl)
        throw channelErrors.CHANNEL_TELEGRAM_WEBHOOK_URL_MISSING()
      const target = new URL(desiredUrl)
      if (target.protocol !== "https:")
        throw channelErrors.CHANNEL_TELEGRAM_WEBHOOK_URL_INVALID()
      if (target.port && !["80", "88", "443", "8443"].includes(target.port)) {
        throw channelErrors.CHANNEL_TELEGRAM_WEBHOOK_URL_INVALID()
      }
      return {
        action: force || currentUrl !== desiredUrl ? (currentUrl ? "update" : "create") : "none",
        current,
        desired: {
          allowedUpdates: ["message"],
          botToken: "configured",
          dropPendingUpdates: false,
          secretToken: options.secretToken ? "configured" : "not configured",
          url: desiredUrl,
        },
        unverifiable: ["allowedUpdates", "secretToken"],
      }
    },
  }
}

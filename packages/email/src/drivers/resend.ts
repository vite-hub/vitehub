import { resendCapabilities } from "../capabilities.ts";
import { emailProviderError, isEmailProviderError } from "../provider.ts";
import {
  addresses,
  applyUnsubscribe,
  bytesToBase64,
  formatAddress,
  requiredOption,
  stringToBase64,
  validateAddresses,
  validateAttachments,
} from "./shared.ts";
import { cancelled, isString, parseRecord, readResponseText, REQUEST_TIMEOUT_MS, requestText, validateIdempotencyKey } from "./http.ts";
import { isRecordOrFunction as isRecord } from "@vite-hub/internal/object";
import { parseDelay } from "@vite-hub/runtime/duration";

import type {
  EmailAttachment,
  EmailDriver,
  EmailDriverBatchContext,
  EmailDriverBatchResult,
  EmailDriverContext,
  EmailDriverResult,
  EmailMessage,
  EmailProviderError,
  EmailProviderErrorCode,
} from "../types.ts";

export interface ResendEmailDriverOptions {
  apiKey: string;
  endpoint?: string;
  fetch?: typeof fetch;
}

const BATCH_SIZE = 100;
const provider = { driver: "resend", label: "Resend" };

function responseError(
  response: Response,
  idempotencyKey: string | undefined,
  cause: unknown,
  message?: unknown,
) {
  const name = response.status === 429 && isRecord(cause) ? cause.name : undefined;
  const quota = name === "daily_quota_exceeded" ? "daily" : name === "monthly_quota_exceeded" ? "monthly" : undefined;
  const code: EmailProviderErrorCode =
    response.status === 401 || response.status === 403
      ? "AUTH"
      : response.status === 408
        ? "TIMEOUT"
        : response.status === 429
          ? "RATE_LIMIT"
          : response.status >= 500
            ? "NETWORK"
            : "PROVIDER";
  return emailProviderError(
    "resend",
    code,
    isString(message) ? message : `HTTP ${response.status}`,
    {
      cause,
      quota,
      retryable:
        (code === "RATE_LIMIT" && !quota) ||
        ((code === "TIMEOUT" || code === "NETWORK") && idempotencyKey !== undefined),
      status: response.status,
    },
  );
}

function attachment(value: EmailAttachment): Record<string, unknown> {
  return {
    content:
      typeof value.content === "string"
        ? stringToBase64(value.content)
        : bytesToBase64(value.content),
    ...(value.cid ? { content_id: value.cid } : {}),
    ...(value.contentType ? { content_type: value.contentType } : {}),
    ...(value.disposition ? { disposition: value.disposition } : {}),
    filename: value.filename,
  };
}

function payload(message: EmailMessage): Record<string, unknown> {
  validateAddresses("resend", message);
  const from = addresses(message.from)[0];
  if (!from) throw emailProviderError("resend", "INVALID_OPTIONS", "from is required.");
  const to = addresses(message.to);
  if (to.length === 0)
    throw emailProviderError(
      "resend",
      "INVALID_OPTIONS",
      "to must contain at least one recipient.",
    );
  return {
    ...(message.attachments?.length ? { attachments: message.attachments.map(attachment) } : {}),
    ...(message.bcc && addresses(message.bcc).length > 0
      ? { bcc: addresses(message.bcc).map(formatAddress) }
      : {}),
    ...(message.cc && addresses(message.cc).length > 0
      ? { cc: addresses(message.cc).map(formatAddress) }
      : {}),
    from: formatAddress(from),
    ...(message.headers || message.metadata
      ? {
          headers: {
            ...message.headers,
            ...Object.fromEntries(
              Object.entries(message.metadata ?? {}).map(([key, value]) => [
                `X-Metadata-${key}`,
                value,
              ]),
            ),
          },
        }
      : {}),
    ...(message.html !== undefined ? { html: message.html } : {}),
    ...(message.replyTo && addresses(message.replyTo).length > 0
      ? { reply_to: addresses(message.replyTo).map(formatAddress) }
      : {}),
    ...(message.delay !== undefined
      ? { scheduled_at: new Date(Date.now() + parseDelay(message.delay, { option: "delay" })).toISOString() }
      : {}),
    subject: message.subject,
    ...(message.tags ? { tags: message.tags } : {}),
    ...(message.text !== undefined ? { text: message.text } : {}),
    to: to.map(formatAddress),
  };
}

export { resendCapabilities as capabilities } from "../capabilities.ts"

export default function resendEmailDriver(options: ResendEmailDriverOptions): EmailDriver {
  const record = options !== null && typeof options === "object" ? options : undefined;
  const apiKey = record && Object.hasOwn(record, "apiKey") ? record.apiKey : undefined;
  requiredOption("resend", apiKey, "apiKey");
  if (!isString(apiKey))
    throw emailProviderError("resend", "NOT_CONFIGURED", "apiKey must be a string.");
  if (!apiKey.startsWith("re_"))
    throw emailProviderError("resend", "NOT_CONFIGURED", "apiKey must start with 're_'.");
  if (/[^\u0021-\u007E]/.test(apiKey))
    throw emailProviderError(
      "resend",
      "NOT_CONFIGURED",
      "apiKey contains an invalid HTTP header character.",
    );
  const configuredFetch = record && Object.hasOwn(record, "fetch") ? record.fetch : undefined;
  const request = configuredFetch ?? globalThis.fetch;
  if (typeof request !== "function")
    throw emailProviderError("resend", "NOT_CONFIGURED", "fetch is unavailable.");
  let url: URL;
  try {
    const configuredEndpoint = record && Object.hasOwn(record, "endpoint") ? record.endpoint : undefined;
    url = new URL(configuredEndpoint ?? "https://api.resend.com");
  } catch (cause) {
    throw emailProviderError(
      "resend",
      "NOT_CONFIGURED",
      "endpoint must be a valid HTTP or HTTPS URL.",
      { cause },
    );
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw emailProviderError("resend", "NOT_CONFIGURED", "endpoint must be a valid HTTP or HTTPS URL.");
  const endpoint = url.href.replace(/\/+$/, "");
  async function send(message: EmailMessage, context: EmailDriverContext): Promise<EmailDriverResult> {
      let body: string;
      let idempotencyKey: string | undefined;
      try {
        message = applyUnsubscribe(message, "resend");
        validateAttachments("resend", message);
        idempotencyKey = validateIdempotencyKey("resend", message.idempotencyKey, 256);
        if (idempotencyKey !== undefined && message.delay !== undefined)
          throw emailProviderError("resend", "INVALID_OPTIONS", "Resend rejects a reused idempotencyKey when the send time changes, and delay sets a new send time on each call. Send with idempotencyKey or with delay, not both.");
        body = JSON.stringify(payload(message));
      } catch (cause) {
        if (isEmailProviderError(cause)) return [cause, undefined];
        return [emailProviderError("resend", "INVALID_OPTIONS", "Resend payload is invalid.", {
          cause,
        }), undefined];
      }
      const retryable = idempotencyKey !== undefined;
      const [failure, reply] = await requestText(provider, {
        fetch: request,
        init: {
          body,
          headers: {
            authorization: `Bearer ${apiKey}`,
            "content-type": "application/json",
            ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
          },
          method: "POST",
        },
        retryable,
        signal: context.signal,
        unreadable: (response, cause) => responseError(response, idempotencyKey, cause),
        url: `${endpoint}/emails`,
      });
      if (failure) return [failure, undefined];
      const { response } = reply;
      const responseBody = parseRecord(reply.text);
      if (!response.ok) {
        return [responseError(response, idempotencyKey, responseBody, responseBody.message), undefined];
      }
      return isString(responseBody.id) && responseBody.id.trim() !== ""
        ? [undefined, { at: new Date(), driver: "resend", id: responseBody.id, provider: responseBody }]
        : [emailProviderError("resend", "PROVIDER", "Resend returned no message id."), undefined];
  }

  async function postBatch(
    payloads: Record<string, unknown>[],
    context: EmailDriverContext,
  ): Promise<{ failure: EmailProviderError } | { ids: string[]; errors: Map<number, string> }> {
    if (context.signal?.aborted)
      return { failure: emailProviderError("resend", "CANCELLED", "Resend request was cancelled.", { cause: context.signal.reason, retryable: false }) };
    const controller = new AbortController();
    const abort = () => controller.abort(context.signal?.reason);
    context.signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await request(`${endpoint}/emails/batch`, {
        body: JSON.stringify(payloads),
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          "x-batch-validation": "permissive",
        },
        method: "POST",
        signal: controller.signal,
      });
      const text = await readResponseText(provider, response, controller.signal, false);
      const body = parseRecord(text);
      if (!response.ok) return { failure: responseError(response, undefined, body, body.message) };
      const data = Array.isArray(body.data) ? body.data : [];
      const errors = new Map<number, string>();
      for (const item of Array.isArray(body.errors) ? body.errors : []) {
        if (isRecord(item) && typeof item.index === "number")
          errors.set(item.index, isString(item.message) ? item.message : "Resend rejected the message.");
      }
      const ids = data.map((item) => (isRecord(item) && isString(item.id) ? item.id : ""));
      return { errors, ids };
    } catch (cause) {
      if (isEmailProviderError(cause)) return { failure: cause };
      if (cancelled(context.signal, cause))
        return { failure: emailProviderError("resend", "CANCELLED", "Resend request was cancelled.", { cause, retryable: false }) };
      return { failure: emailProviderError("resend", "NETWORK", "Resend request failed.", { cause }) };
    } finally {
      clearTimeout(timer);
      context.signal?.removeEventListener("abort", abort);
    }
  }

  async function sendBatch(
    messages: readonly EmailMessage[],
    context: EmailDriverBatchContext,
  ): Promise<EmailDriverBatchResult> {
    const result: EmailDriverBatchResult = { created: [], errors: [] };
    const settle = (index: number, outcome: EmailDriverResult) => {
      const [error, sent] = outcome;
      if (error) result.errors.push({ error, index });
      else result.created.push({ index, result: sent });
      context.onSettled?.(index, outcome);
    };
    const eligible: { index: number; payload: Record<string, unknown> }[] = [];
    for (const [index, original] of messages.entries()) {
      try {
        const message = applyUnsubscribe(original, "resend");
        if (message.attachments?.length || message.delay !== undefined || message.idempotencyKey !== undefined) {
          settle(index, await send(message, context));
          continue;
        }
        validateAttachments("resend", message);
        eligible.push({ index, payload: payload(message) });
      } catch (cause) {
        const error = isEmailProviderError(cause)
          ? cause
          : emailProviderError("resend", "INVALID_OPTIONS", "Resend payload is invalid.", { cause });
        settle(index, [error, undefined]);
      }
    }
    for (let start = 0; start < eligible.length; start += BATCH_SIZE) {
      const chunk = eligible.slice(start, start + BATCH_SIZE);
      const posted = await postBatch(chunk.map((item) => item.payload), context);
      if ("failure" in posted) {
        for (const item of chunk) settle(item.index, [posted.failure, undefined]);
        continue;
      }
      let next = 0;
      for (const [position, item] of chunk.entries()) {
        const rejected = posted.errors.get(position);
        if (rejected !== undefined) {
          settle(item.index, [emailProviderError("resend", "PROVIDER", rejected), undefined]);
          continue;
        }
        const id = posted.ids[next++];
        if (id) settle(item.index, [undefined, { at: new Date(), driver: "resend", id }]);
        else settle(item.index, [emailProviderError("resend", "PROVIDER", "Resend returned no message id."), undefined]);
      }
    }
    return result;
  }

  return { batchSize: BATCH_SIZE, capabilities: resendCapabilities, name: "resend", send, sendBatch };
}

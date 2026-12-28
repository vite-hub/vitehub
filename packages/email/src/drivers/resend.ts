import { resendCapabilities } from "../capabilities.ts";
import { emailProviderError, isEmailProviderError } from "../provider.ts";
import {
  addressList,
  addresses,
  applyUnsubscribe,
  bytesToBase64,
  formatAddress,
  requiredOption,
  stringToBase64,
  validateAddresses,
  validateAttachments,
} from "./shared.ts";
import {
  httpStatusErrorCode,
  isString,
  ownOption,
  parseRecord,
  readHttpEndpoint,
  requestText,
  validateHttpFetch,
  validateIdempotencyKey,
} from "./http.ts";
import { mapWithLimit } from "@vite-hub/internal/concurrency";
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
} from "../types.ts";

export interface ResendEmailDriverOptions {
  apiKey: string;
  endpoint?: string;
  fetch?: typeof fetch;
}

const BATCH_SIZE = 100;
const INDIVIDUAL_CONCURRENCY = 5;
const provider = { driver: "resend", label: "Resend" };

function invalidPayloadError(cause: unknown): EmailProviderError {
  return isEmailProviderError(cause)
    ? cause
    : emailProviderError("resend", "INVALID_OPTIONS", "Resend payload is invalid.", { cause });
}

function responseError(
  response: Response,
  idempotencyKey: string | undefined,
  cause: unknown,
  message?: unknown,
) {
  const name = response.status === 429 && isRecord(cause) ? cause.name : undefined;
  const quota = name === "daily_quota_exceeded" ? "daily" : name === "monthly_quota_exceeded" ? "monthly" : undefined;
  const code = httpStatusErrorCode(response.status);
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
  const to = addressList(message.to);
  if (!to?.length) throw emailProviderError("resend", "INVALID_OPTIONS", "to must contain at least one recipient.");
  const bcc = addressList(message.bcc);
  const cc = addressList(message.cc);
  const replyTo = addressList(message.replyTo);
  return {
    ...(message.attachments?.length ? { attachments: message.attachments.map(attachment) } : {}),
    ...(bcc?.length ? { bcc } : {}),
    ...(cc?.length ? { cc } : {}),
    from: formatAddress(from),
    ...(message.headers || message.metadata
      ? {
          headers: {
            ...message.headers,
            ...Object.fromEntries(
              Object.entries(message.metadata ?? {}).map(([key, value]) => [`X-Metadata-${key}`, value]),
            ),
          },
        }
      : {}),
    ...(message.html !== undefined ? { html: message.html } : {}),
    ...(replyTo?.length ? { reply_to: replyTo } : {}),
    ...(message.delay !== undefined
      ? { scheduled_at: new Date(Date.now() + parseDelay(message.delay, { option: "delay" })).toISOString() }
      : {}),
    subject: message.subject,
    ...(message.tags ? { tags: message.tags } : {}),
    ...(message.text !== undefined ? { text: message.text } : {}),
    to,
  };
}

export { resendCapabilities as capabilities } from "../capabilities.ts"

export default function resendEmailDriver(options: ResendEmailDriverOptions): EmailDriver {
  const apiKey = ownOption(options, "apiKey");
  requiredOption("resend", apiKey, "apiKey");
  if (!isString(apiKey)) throw emailProviderError("resend", "NOT_CONFIGURED", "apiKey must be a string.");
  if (!apiKey.startsWith("re_")) throw emailProviderError("resend", "NOT_CONFIGURED", "apiKey must start with 're_'.");
  if (/[^\u0021-\u007E]/.test(apiKey)) {
    throw emailProviderError("resend", "NOT_CONFIGURED", "apiKey contains an invalid HTTP header character.");
  }
  const request = validateHttpFetch("resend", ownOption(options, "fetch"));
  const endpoint = readHttpEndpoint("resend", ownOption(options, "endpoint"), "https://api.resend.com", "endpoint must be a valid HTTP or HTTPS URL.");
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
      return [invalidPayloadError(cause), undefined];
    }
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
      retryable: idempotencyKey !== undefined,
      signal: context.signal,
      unreadable: (response, cause) => responseError(response, idempotencyKey, cause),
      url: `${endpoint}/emails`,
    });
    if (failure) return [failure, undefined];
    const responseBody = parseRecord(reply.text);
    if (!reply.response.ok) return [responseError(reply.response, idempotencyKey, responseBody, responseBody.message), undefined];
    return isString(responseBody.id) && responseBody.id.trim() !== ""
      ? [undefined, { at: new Date(), driver: "resend", id: responseBody.id, provider: responseBody }]
      : [emailProviderError("resend", "PROVIDER", "Resend returned no message id."), undefined];
  }

  async function postBatch(
    payloads: Record<string, unknown>[],
    context: EmailDriverContext,
  ): Promise<{ failure: EmailProviderError } | { ids: string[]; errors: Map<number, string> }> {
    const [failure, reply] = await requestText(provider, {
      fetch: request,
      init: {
        body: JSON.stringify(payloads),
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          "x-batch-validation": "permissive",
        },
        method: "POST",
      },
      retryable: false,
      signal: context.signal,
      unreadable: (response, cause) => responseError(response, undefined, cause),
      url: `${endpoint}/emails/batch`,
    });
    if (failure) return { failure };
    const body = parseRecord(reply.text);
    if (!reply.response.ok) return { failure: responseError(reply.response, undefined, body, body.message) };
    const data = Array.isArray(body.data) ? body.data : [];
    const errors = new Map<number, string>();
    for (const item of Array.isArray(body.errors) ? body.errors : []) {
      if (isRecord(item) && typeof item.index === "number")
        errors.set(item.index, isString(item.message) ? item.message : "Resend rejected the message.");
    }
    const ids = data.map((item) => (isRecord(item) && isString(item.id) ? item.id : ""));
    return { errors, ids };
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
    const individual: { index: number; message: EmailMessage }[] = [];
    for (const [index, original] of messages.entries()) {
      try {
        if (original.attachments?.length || original.delay !== undefined || original.idempotencyKey !== undefined) {
          individual.push({ index, message: original });
          continue;
        }
        const message = applyUnsubscribe(original, "resend");
        validateAttachments("resend", message);
        eligible.push({ index, payload: payload(message) });
      } catch (cause) {
        settle(index, [invalidPayloadError(cause), undefined]);
      }
    }
    if (individual.length > 0) {
      await mapWithLimit(individual, INDIVIDUAL_CONCURRENCY, async ({ index, message }) => {
        if (context.signal?.aborted) {
          settle(index, [emailProviderError("resend", "CANCELLED", "Resend request was cancelled.", { cause: context.signal.reason, retryable: false }), undefined]);
          return;
        }
        settle(index, await send(message, context));
      });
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
    result.created.sort((a, b) => a.index - b.index);
    result.errors.sort((a, b) => a.index - b.index);
    return result;
  }

  return { batchSize: BATCH_SIZE, capabilities: resendCapabilities, name: "resend", send, sendBatch };
}

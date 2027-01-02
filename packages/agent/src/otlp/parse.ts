import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { isUint8ArrayValue } from "../messages.ts"

const OTLP_MAX_BODY_BYTES = 4 * 1024 * 1024
export const OTLP_MAX_SPANS = 512
const OTLP_MAX_ATTRIBUTES = 64
const OTLP_MAX_STRING_LENGTH = 64 * 1024
const utf8Decoder = new TextDecoder()
const utf8Encoder = new TextEncoder()

export interface OtlpSpan {
  attributes: Record<string, unknown>
  endTime: string
  name: string
  parentSpanId?: string
  resource: Record<string, unknown>
  spanId: string
  startTime: string
  status: { code: "error" | "ok" | "unset", message?: string }
  traceId: string
}

export type OtlpParseFailure = "invalid-json" | "invalid-payload" | "payload-too-large" | "too-many-spans"

export type OtlpParseResult =
  | { ok: true, rejectedSpans: number, spans: OtlpSpan[] }
  | { code: OtlpParseFailure, message: string, ok: false }

const traceIdPattern = /^(?!0{32}$)[0-9a-fA-F]{32}$/
const spanIdPattern = /^(?!0{16}$)[0-9a-fA-F]{16}$/

function failure(code: OtlpParseFailure, message: string): OtlpParseResult {
  return { code, message, ok: false }
}

function anyValue(value: unknown): unknown {
  if (!isRuntimeRecord(value)) return undefined
  if (typeof value.stringValue === "string") return value.stringValue.slice(0, OTLP_MAX_STRING_LENGTH)
  if (typeof value.boolValue === "boolean") return value.boolValue
  if (typeof value.doubleValue === "number") return value.doubleValue
  if (typeof value.intValue === "number") return value.intValue
  if (typeof value.intValue === "string") {
    const parsed = Number(value.intValue)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  if (isRuntimeRecord(value.arrayValue) && Array.isArray(value.arrayValue.values)) {
    return value.arrayValue.values.slice(0, OTLP_MAX_ATTRIBUTES).map(anyValue).filter(item => item !== undefined)
  }
}

function attributes(value: unknown): Record<string, unknown> {
  if (!Array.isArray(value)) return {}
  const result: Record<string, unknown> = {}
  for (const entry of value.slice(0, OTLP_MAX_ATTRIBUTES)) {
    if (!isRuntimeRecord(entry) || typeof entry.key !== "string") continue
    const decoded = anyValue(entry.value)
    if (decoded !== undefined) result[entry.key] = decoded
  }
  return result
}

function isoTime(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return
  try {
    const milliseconds = Number(BigInt(value) / 1_000_000n)
    const date = new Date(milliseconds)
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
  }
  catch {
    return undefined
  }
}

function statusCode(value: unknown): "error" | "ok" | "unset" {
  if (value === 2 || value === "STATUS_CODE_ERROR") return "error"
  if (value === 1 || value === "STATUS_CODE_OK") return "ok"
  return "unset"
}

function span(value: unknown, resource: Record<string, unknown>): OtlpSpan | undefined {
  if (!isRuntimeRecord(value)) return
  const { spanId, traceId } = value
  const startTime = isoTime(value.startTimeUnixNano)
  const endTime = isoTime(value.endTimeUnixNano) ?? startTime
  if (typeof traceId !== "string" || !traceIdPattern.test(traceId)) return
  if (typeof spanId !== "string" || !spanIdPattern.test(spanId) || !startTime || !endTime) return
  const status = isRuntimeRecord(value.status) ? value.status : {}
  return {
    attributes: attributes(value.attributes),
    endTime,
    name: typeof value.name === "string" ? value.name.slice(0, OTLP_MAX_STRING_LENGTH) : "",
    ...(typeof value.parentSpanId === "string" && spanIdPattern.test(value.parentSpanId) ? { parentSpanId: value.parentSpanId.toLowerCase() } : {}),
    resource,
    spanId: spanId.toLowerCase(),
    startTime,
    status: {
      code: statusCode(status.code),
      ...(typeof status.message === "string" ? { message: status.message.slice(0, OTLP_MAX_STRING_LENGTH) } : {}),
    },
    traceId: traceId.toLowerCase(),
  }
}

export function parseOtlpTraces(payload: unknown, options: { maxSpans?: number } = {}): OtlpParseResult {
  const maxSpans = Math.min(options.maxSpans ?? OTLP_MAX_SPANS, OTLP_MAX_SPANS)
  let body = payload
  if (typeof payload === "string" || isUint8ArrayValue(payload)) {
    let text: string
    if (typeof payload === "string") {
      if (payload.length > OTLP_MAX_BODY_BYTES || (payload.length * 3 > OTLP_MAX_BODY_BYTES && utf8Encoder.encode(payload).byteLength > OTLP_MAX_BODY_BYTES)) {
        return failure("payload-too-large", "The OTLP body is larger than 4 MiB.")
      }
      text = payload
    }
    else {
      if (payload.byteLength > OTLP_MAX_BODY_BYTES) return failure("payload-too-large", "The OTLP body is larger than 4 MiB.")
      text = utf8Decoder.decode(payload)
    }
    try {
      body = JSON.parse(text)
    }
    catch {
      return failure("invalid-json", "The OTLP body is not valid JSON.")
    }
  }
  if (!isRuntimeRecord(body) || !Array.isArray(body.resourceSpans)) {
    return failure("invalid-payload", "The OTLP body has no resourceSpans array.")
  }
  const spans: OtlpSpan[] = []
  let rejectedSpans = 0
  let total = 0
  for (const resourceSpans of body.resourceSpans) {
    if (!isRuntimeRecord(resourceSpans)) continue
    const resource = attributes(isRuntimeRecord(resourceSpans.resource) ? resourceSpans.resource.attributes : undefined)
    for (const scopeSpans of Array.isArray(resourceSpans.scopeSpans) ? resourceSpans.scopeSpans : []) {
      if (!isRuntimeRecord(scopeSpans) || !Array.isArray(scopeSpans.spans)) continue
      total += scopeSpans.spans.length
      if (total > maxSpans) return failure("too-many-spans", `The OTLP request has more than ${maxSpans} spans.`)
      for (const raw of scopeSpans.spans) {
        const parsed = span(raw, resource)
        if (parsed) spans.push(parsed)
        else rejectedSpans += 1
      }
    }
  }
  return { ok: true, rejectedSpans, spans }
}

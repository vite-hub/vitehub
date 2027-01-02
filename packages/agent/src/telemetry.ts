import { isNativeError } from "@vite-hub/runtime/internal/runtime-type"
import { bytesToBase64 } from "@vite-hub/internal/base64"
import { boxedPrimitive } from "./internal/boxed-primitive.ts"
import { isBuiltinObject } from "./internal/capability-data-snapshot.ts"
import { isAggregateErrorValue, isInstance } from "./internal/intrinsic-values.ts"
import { isUnbrandedValue } from "./internal/runtime-type.ts"
import { OTLP_MAX_SPANS } from "./otlp/parse.ts"
import type { OpenTelemetryLogRecordView, OpenTelemetrySpanView } from "@vite-hub/runtime"

import type { AgentRuntimeConfig, AgentTelemetry, AgentTelemetryExportContext, MaybePromise } from "./types.ts"
import { agentDiagnostics } from "./agent-diagnostics.ts"

type OtlpResourceAttributes = Record<string, boolean | number | string>

export interface OtlpHttpJsonOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  endpoint: string
  headers?: Record<string, string> | ((context: AgentTelemetryExportContext<TRuntimeConfig>) => MaybePromise<Record<string, string>>)
  resource?: OtlpResourceAttributes | ((context: AgentTelemetryExportContext<TRuntimeConfig>) => MaybePromise<OtlpResourceAttributes>)
}

type OtlpAnyValue =
  | { arrayValue: { values: OtlpAnyValue[] } }
  | { boolValue: boolean }
  | { bytesValue: string }
  | { doubleValue: number }
  | { intValue: string }
  | { kvlistValue: { values: Array<{ key: string, value: OtlpAnyValue }> } }
  | { stringValue: string }

const retryableStatuses = new Set([429, 502, 503, 504])
const maxOtlpBinaryBytes = 3 * 1024 * 1024 - 1024

interface OtlpEncodingBudget {
  binaryBytesRemaining: number
}

function consumeOtlpBinaryBudget(budget: OtlpEncodingBudget, byteLength: number): void {
  if (byteLength > budget.binaryBytesRemaining) {
    throw agentDiagnostics.AGENT_R0859({ message: "OTLP/HTTP JSON telemetry batch exceeds the bounded binary budget." })
  }
  budget.binaryBytesRemaining -= byteLength
}

function objectTag(value: unknown): string {
  return Object.prototype.toString.call(value)
}

function isDomException(value: unknown): value is DOMException {
  if (!value || typeof value !== "object") return false
  return !isUnbrandedValue(value) && objectTag(value) === "[object DOMException]"
    && "code" in value && typeof value.code === "number"
    && "name" in value && typeof value.name === "string"
    && "message" in value && typeof value.message === "string"
}

function isDate(value: unknown): value is Date {
  if (!value || typeof value !== "object") return false
  try {
    Date.prototype.getTime.call(value)
    return true
  }
  catch {
    return false
  }
}

function isBuiltinFromAnyRealm<T>(value: unknown, constructor: abstract new (...args: never[]) => T, tag: string): value is T {
  return value instanceof constructor || (!isUnbrandedValue(value) && isBuiltinObject(value, tag))
}

async function withAncestor<T>(ancestors: Set<object>, value: object, encode: () => Promise<T>): Promise<T> {
  ancestors.add(value)
  try {
    return await encode()
  }
  finally {
    ancestors.delete(value)
  }
}

async function otlpAnyValue(value: unknown, budget: OtlpEncodingBudget, ancestors = new Set<object>()): Promise<OtlpAnyValue> {
  if (typeof value === "boolean") return { boolValue: value }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return { stringValue: String(value) }
    if (Object.is(value, -0)) return { stringValue: "-0" }
    return Number.isSafeInteger(value) ? { intValue: String(value) } : { doubleValue: value }
  }
  if (typeof value === "bigint") {
    return value >= -(2n ** 63n) && value <= 2n ** 63n - 1n
      ? { intValue: String(value) }
      : { stringValue: String(value) }
  }
  if (typeof value === "string") return { stringValue: value }
  if (ArrayBuffer.isView(value) || isBuiltinFromAnyRealm(value, ArrayBuffer, "[object ArrayBuffer]")) {
    consumeOtlpBinaryBudget(budget, value.byteLength)
    const bytes = ArrayBuffer.isView(value)
      ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
      : new Uint8Array(value)
    return {
      kvlistValue: {
        values: [
          { key: "type", value: { stringValue: ArrayBuffer.isView(value) ? value.constructor.name : "ArrayBuffer" } },
          { key: "bytes", value: { bytesValue: bytesToBase64(bytes) } },
        ],
      },
    }
  }
  if (isDate(value)) {
    const timestamp = Date.prototype.getTime.call(value)
    return {
      kvlistValue: {
        values: [
          { key: "type", value: { stringValue: "Date" } },
          { key: "value", value: { stringValue: Number.isFinite(timestamp) ? Date.prototype.toISOString.call(value) : String(value) } },
        ],
      },
    }
  }
  if (value instanceof Date) Date.prototype.getTime.call(value)
  if (isBuiltinFromAnyRealm(value, RegExp, "[object RegExp]")) {
    return {
      kvlistValue: {
        values: [
          { key: "type", value: { stringValue: "RegExp" } },
          { key: "source", value: { stringValue: value.source } },
          { key: "flags", value: { stringValue: value.flags } },
          { key: "lastIndex", value: await otlpAnyValue(value.lastIndex, budget) },
        ],
      },
    }
  }
  if (value instanceof Blob) {
    const size = Object.getOwnPropertyDescriptor(Blob.prototype, "size")?.get?.call(value)
    const mediaType = Object.getOwnPropertyDescriptor(Blob.prototype, "type")?.get?.call(value)
    if (typeof size !== "number" || typeof mediaType !== "string") {
      throw agentDiagnostics.AGENT_R0860({ message: "OTLP/HTTP JSON Blob payload is invalid." })
    }
    consumeOtlpBinaryBudget(budget, size)
    const FileConstructor = globalThis.File
    const file = typeof FileConstructor === "function" && value instanceof FileConstructor ? value : undefined
    const bytes = new Uint8Array(await Blob.prototype.arrayBuffer.call(value))
    const encodedBytes = bytesToBase64(bytes)
    if (file) {
      const name = Object.getOwnPropertyDescriptor(FileConstructor.prototype, "name")?.get?.call(file)
      const lastModified = Object.getOwnPropertyDescriptor(FileConstructor.prototype, "lastModified")?.get?.call(file)
      if (typeof name !== "string" || typeof lastModified !== "number") {
        throw agentDiagnostics.AGENT_R0861({ message: "OTLP/HTTP JSON File payload is invalid." })
      }
      return {
        kvlistValue: {
          values: [
            { key: "type", value: { stringValue: "File" } },
            { key: "name", value: { stringValue: name } },
            { key: "lastModified", value: await otlpAnyValue(lastModified, budget) },
            { key: "mediaType", value: { stringValue: mediaType } },
            { key: "size", value: { intValue: String(size) } },
            { key: "bytes", value: { bytesValue: encodedBytes } },
          ],
        },
      }
    }
    return {
      kvlistValue: {
        values: [
          { key: "type", value: { stringValue: mediaType } },
          { key: "size", value: { intValue: String(size) } },
          { key: "bytes", value: { bytesValue: encodedBytes } },
        ],
      },
    }
  }
  const primitiveWrapper = boxedPrimitive(value)
  if (primitiveWrapper) {
    return {
      kvlistValue: {
        values: [
          { key: "type", value: { stringValue: primitiveWrapper.type } },
          { key: "value", value: await otlpAnyValue(primitiveWrapper.value, budget) },
        ],
      },
    }
  }
  if (value && typeof value === "object") {
    if (ancestors.has(value)) return { stringValue: "[Circular]" }
    if (Array.isArray(value)) {
      return await withAncestor(ancestors, value, async () => {
        const values: OtlpAnyValue[] = []
        for (let index = 0; index < value.length; index++) {
          values.push(Object.hasOwn(value, index)
            ? await otlpAnyValue(value[index], budget, ancestors)
            : { stringValue: "[Array hole]" })
        }
        return { arrayValue: { values } }
      })
    }
    if (isBuiltinFromAnyRealm(value, Map, "[object Map]")) {
      return await withAncestor(ancestors, value, async () => {
        const values: OtlpAnyValue[] = []
        for (const [key, child] of value) {
          values.push({
            kvlistValue: {
              values: [
                { key: "key", value: await otlpAnyValue(key, budget, ancestors) },
                { key: "value", value: await otlpAnyValue(child, budget, ancestors) },
              ],
            },
          })
        }
        return {
          kvlistValue: {
            values: [
              { key: "type", value: { stringValue: "Map" } },
              { key: "entries", value: { arrayValue: { values } } },
            ],
          },
        }
      })
    }
    if (isBuiltinFromAnyRealm(value, Set, "[object Set]")) {
      return await withAncestor(ancestors, value, async () => {
        const values: OtlpAnyValue[] = []
        for (const child of value) values.push(await otlpAnyValue(child, budget, ancestors))
        return {
          kvlistValue: {
            values: [
              { key: "type", value: { stringValue: "Set" } },
              { key: "values", value: { arrayValue: { values } } },
            ],
          },
        }
      })
    }
    if (isDomException(value)) {
      return {
        kvlistValue: {
          values: [
            { key: "type", value: { stringValue: "DOMException" } },
            { key: "name", value: { stringValue: value.name } },
            { key: "message", value: { stringValue: value.message } },
            { key: "code", value: { intValue: String(value.code) } },
          ],
        },
      }
    }
    if (isNativeError(value)) {
      const aggregate = isInstance(value, AggregateError) || (value.name === "AggregateError" && isAggregateErrorValue(value)) ? value : undefined
      const values: Array<{ key: string, value: OtlpAnyValue }> = [
        { key: "type", value: { stringValue: aggregate ? "AggregateError" : "Error" } },
        { key: "name", value: { stringValue: value.name } },
        { key: "message", value: { stringValue: value.message } },
      ]
      return await withAncestor(ancestors, value, async () => {
        if (aggregate) {
          values.push({ key: "errors", value: await otlpAnyValue(aggregate.errors, budget, ancestors) })
        }
        if (Object.hasOwn(value, "cause")) {
          values.push({ key: "cause", value: await otlpAnyValue(value.cause, budget, ancestors) })
        }
        for (const [key, child] of Object.entries(value)) {
          if (key !== "cause" && key !== "errors") values.push({ key, value: await otlpAnyValue(child, budget, ancestors) })
        }
        return {
          kvlistValue: { values },
        }
      })
    }
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== null && prototype !== Object.prototype) {
      return { stringValue: objectTag(value) }
    }
    return await withAncestor(ancestors, value, async () => {
      const values: Array<{ key: string, value: OtlpAnyValue }> = []
      for (const [key, child] of Object.entries(value)) {
        values.push({ key, value: await otlpAnyValue(child, budget, ancestors) })
      }
      return { kvlistValue: { values } }
    })
  }
  return { stringValue: String(value) }
}

async function otlpAttributes(attributes: Record<string, unknown> | undefined, budget: OtlpEncodingBudget) {
  return Promise.all(Object.entries(attributes || {}).flatMap(([key, value]) => value === undefined && key !== "vitehub.payload.value"
    ? []
    : [{ key, value }]).map(async ({ key, value }) => ({ key, value: await otlpAnyValue(value, budget) })))
}

function unixNanos(value: string | undefined, fallback: string): string {
  const millis = Date.parse(value || fallback)
  return String(BigInt(Number.isFinite(millis) ? millis : Date.parse(fallback)) * 1_000_000n)
}

async function otlpSpan(span: OpenTelemetrySpanView, fallbackEndTime: string, budget: OtlpEncodingBudget) {
  return {
    attributes: await otlpAttributes(span.attributes, budget),
    ...(span.endTime ? { endTimeUnixNano: unixNanos(span.endTime, fallbackEndTime) } : {}),
    ...(span.events?.length
      ? {
          events: await Promise.all(span.events.map(async event => ({
            attributes: await otlpAttributes(event.attributes, budget),
            name: event.name,
            timeUnixNano: unixNanos(event.time, fallbackEndTime),
          }))),
        }
      : {}),
    kind: 1,
    name: span.name,
    ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
    spanId: span.spanId,
    startTimeUnixNano: unixNanos(span.startTime, fallbackEndTime),
    status: { code: span.status.code === "ERROR" ? 2 : span.status.code === "OK" ? 1 : 0, ...(span.status.message ? { message: span.status.message } : {}) },
    traceId: span.traceId,
  }
}

async function otlpLogRecord(record: OpenTelemetryLogRecordView, budget: OtlpEncodingBudget) {
  return {
    attributes: await otlpAttributes(record.attributes, budget),
    eventName: record.eventName,
    ...(record.severityNumber ? { severityNumber: record.severityNumber } : {}),
    ...(record.severityText ? { severityText: record.severityText } : {}),
    observedTimeUnixNano: unixNanos(record.time, record.time),
    spanId: record.spanId,
    timeUnixNano: unixNanos(record.time, record.time),
    traceId: record.traceId,
  }
}

function otlpSignalEndpoint(endpoint: string, signal: "logs" | "traces"): string {
  const url = new URL(endpoint)
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/v1/${signal}`
  return url.toString()
}

function retryAfterMs(response: Response, attempt: number): number {
  const value = response.headers.get("retry-after")
  if (value) {
    const seconds = Number(value)
    if (Number.isFinite(seconds)) return Math.min(Math.max(seconds * 1_000, 0), 10_000)
    const date = Date.parse(value)
    if (Number.isFinite(date)) return Math.min(Math.max(date - Date.now(), 0), 10_000)
  }
  return 100 * 2 ** attempt * (0.5 + Math.random())
}

async function wait(milliseconds: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, milliseconds))
}

function otlpResponseRejected(response: unknown, field: "rejectedLogRecords" | "rejectedSpans"): boolean {
  if (!response || typeof response !== "object") return false
  // SAFETY: The runtime object guard establishes a record whose optional property can be inspected.
  const partialSuccess = (response as { partialSuccess?: unknown }).partialSuccess
  if (!partialSuccess || typeof partialSuccess !== "object") return false
  // SAFETY: The runtime object guard establishes an indexable record for the named OTLP field.
  const value = (partialSuccess as Record<string, unknown>)[field]
  if (typeof value === "number") return value > 0
  return typeof value === "string" && /^\d+$/.test(value) && !/^0+$/.test(value)
}

async function postOtlp(
  endpoint: string,
  headers: Headers,
  body: string,
  rejectedField: "rejectedLogRecords" | "rejectedSpans",
): Promise<void> {
  if (new TextEncoder().encode(body).byteLength > 4 * 1024 * 1024) {
    throw agentDiagnostics.AGENT_R0862({ message: "OTLP/HTTP JSON telemetry payload exceeds 4 MiB." })
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let response: Response
    try {
      response = await fetch(endpoint, {
        body,
        headers,
        method: "POST",
        signal: AbortSignal.timeout(10_000),
      })
    }
    catch (error) {
      if (attempt < 2) {
        await wait(100 * 2 ** attempt * (0.5 + Math.random()))
        continue
      }
      throw agentDiagnostics.AGENT_R0863({ message: "OTLP/HTTP JSON telemetry export failed.", cause: error })
    }
    if (response.ok) {
      const responseBody = await response.text()
      if (!responseBody) return
      let payload: unknown
      try {
        payload = JSON.parse(responseBody)
      }
      catch (error) {
        throw agentDiagnostics.AGENT_R0864({ message: "OTLP/HTTP JSON telemetry export returned an invalid response.", cause: error })
      }
      if (otlpResponseRejected(payload, rejectedField)) {
        throw agentDiagnostics.AGENT_R0865({ message: "OTLP/HTTP JSON telemetry export was partially rejected." })
      }
      return
    }
    if (attempt < 2 && retryableStatuses.has(response.status)) {
      await wait(retryAfterMs(response, attempt))
      continue
    }
    throw agentDiagnostics.AGENT_R0866({ message: `OTLP/HTTP JSON telemetry export failed with status ${response.status}.` })
  }
}

/** Encodes spans as an OTLP/JSON `ExportTraceServiceRequest`. */
export async function otlpTracesRequest(spans: readonly OpenTelemetrySpanView[], resource: OtlpResourceAttributes): Promise<{ resourceSpans: object[] }> {
  const budget: OtlpEncodingBudget = { binaryBytesRemaining: maxOtlpBinaryBytes }
  const fallbackEndTime = spans[0]?.endTime || new Date().toISOString()
  const [resourceAttributes, encodedSpans] = await Promise.all([
    otlpAttributes(resource, budget),
    Promise.all(spans.map(span => otlpSpan(span, fallbackEndTime, budget))),
  ])
  return {
    resourceSpans: [{
      resource: { attributes: resourceAttributes },
      scopeSpans: [{
        scope: { name: "vitehub.agent" },
        spans: encodedSpans,
      }],
    }],
  }
}

export function otlpHttpJson<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig>(
  options: OtlpHttpJsonOptions<TRuntimeConfig>,
): AgentTelemetry<TRuntimeConfig> {
  return async (context) => {
    if (context.signal === "logs" ? !context.records.length : !context.spans.length) return
    const [configuredHeaders, configuredResource] = await Promise.all([
      typeof options.headers === "function" ? options.headers(context) : options.headers,
      typeof options.resource === "function" ? options.resource(context) : options.resource,
    ])
    const headers = new Headers(configuredHeaders)
    headers.set("content-type", "application/json")
    const resource = {
      "service.name": context.agent.name || "vitehub-agent",
      ...(context.agent.version ? { "service.version": context.agent.version } : {}),
      "vitehub.runtime.name": context.runtime.runtime,
      ...configuredResource,
    }
    const budget: OtlpEncodingBudget = { binaryBytesRemaining: maxOtlpBinaryBytes }
    if (context.signal === "logs") {
      const [resourceAttributes, logRecords] = await Promise.all([
        otlpAttributes(resource, budget),
        Promise.all(context.records.map(record => otlpLogRecord(record, budget))),
      ])
      await postOtlp(otlpSignalEndpoint(options.endpoint, "logs"), headers, JSON.stringify({
        resourceLogs: [{
          resource: { attributes: resourceAttributes },
          scopeLogs: [{
            logRecords,
            scope: { name: "vitehub.agent" },
          }],
        }],
      }), "rejectedLogRecords")
      return
    }
    for (let start = 0; start < context.spans.length; start += OTLP_MAX_SPANS) {
      const spans = context.spans.slice(start, start + OTLP_MAX_SPANS)
      await postOtlp(otlpSignalEndpoint(options.endpoint, "traces"), headers, JSON.stringify(await otlpTracesRequest(spans, resource)), "rejectedSpans")
    }
  }
}

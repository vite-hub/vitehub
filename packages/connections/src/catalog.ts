import { isRuntimeArrayBuffer, isRuntimeBlob, isRuntimeUint8Array } from "@vite-hub/runtime/internal/runtime-type"
import * as v from "valibot"

import { connectionsErrorDiagnostics } from "./error-diagnostics.ts"
import { isConnectionReadMethod } from "./types.ts"
import type { ConnectionActionInfo, ConnectionApiCatalog, ConnectionDefinition } from "./types.ts"

/** Match an id against a pattern with an optional trailing `.*`. */
export function matchesPattern(id: string, pattern: string): boolean {
  if (pattern === "*") return true
  if (pattern.endsWith(".*")) return id.startsWith(pattern.slice(0, -1))
  return id === pattern
}

/** The provider API catalogs of a definition, by API name. */
export function providerApis(definition: ConnectionDefinition): Readonly<Record<string, ConnectionApiCatalog>> {
  // SAFETY: ConnectionProvider maps each named API to a ConnectionApiCatalog; the default object generic erases those keys.
  return (definition.provider.apis ?? {}) as Readonly<Record<string, ConnectionApiCatalog>>
}

function apiSelection(definition: ConnectionDefinition): Readonly<Record<string, readonly string[] | undefined>> | undefined {
  // SAFETY: ConnectionApiSelection maps each named API to optional string patterns; the default object generic erases those keys.
  return definition.api as Readonly<Record<string, readonly string[] | undefined>> | undefined
}

/** List the API methods that a definition exposes, as action ids. */
export function connectionActions(definition: ConnectionDefinition): ConnectionActionInfo[] {
  const apis = providerApis(definition)
  const selection = apiSelection(definition)
  const actions: ConnectionActionInfo[] = []
  for (const [api, catalog] of Object.entries(apis)) {
    const patterns = selection
      ? Object.hasOwn(selection, api) ? selection[api] : undefined
      : ["*"]
    if (!patterns?.length) continue
    for (const [method, [httpMethod]] of Object.entries(catalog.methods)) {
      if (!patterns.some(pattern => matchesPattern(method, pattern))) continue
      const write = !isConnectionReadMethod(httpMethod)
      actions.push({
        highRisk: write && (catalog.highRisk ?? []).some(pattern => matchesPattern(method, pattern)),
        id: `${api}.${method}`,
        method: httpMethod,
        write,
      })
    }
  }
  return actions
}

export function prepareConnectionMethod(name: string, definition: ConnectionDefinition, action: string, input: unknown) {
  const dot = action.indexOf(".")
  const api = dot > 0 ? action.slice(0, dot) : ""
  const method = dot > 0 ? action.slice(dot + 1) : ""
  const apis = providerApis(definition)
  const catalog = Object.hasOwn(apis, api) ? apis[api] : undefined
  const entry = catalog && Object.hasOwn(catalog.methods, method) ? catalog.methods[method] : undefined
  const selection = apiSelection(definition)
  const patterns = selection
    ? Object.hasOwn(selection, api) ? selection[api] : undefined
    : ["*"]
  if (!catalog || !entry || !patterns?.some(pattern => matchesPattern(method, pattern))) {
    throw connectionsErrorDiagnostics.CONNECTIONS_UNKNOWN_ACTION({ action, connection: name })
  }
  const write = !isConnectionReadMethod(entry[0])
  const highRisk = write && (catalog.highRisk ?? []).some(pattern => matchesPattern(method, pattern))
  return {
    ...buildMethodRequest(catalog, method, entry, input),
    action,
    highRisk,
    write,
  }
}

/** A raw request body of a `"binary"` catalog method, and its content type. */
export interface BinaryBody {
  bytes: Blob | ArrayBuffer | Uint8Array
  type: string
}

function binaryBody(method: string, value: unknown): BinaryBody {
  if (isRuntimeBlob(value)) return { bytes: value, type: value.type || "application/octet-stream" }
  if (isRuntimeArrayBuffer(value) || isRuntimeUint8Array(value)) return { bytes: value, type: "application/octet-stream" }
  throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_INPUT({ method, parameter: "requestBody" })
}

function buildMethodRequest(
  catalog: ConnectionApiCatalog,
  method: string,
  entry: readonly [string, string, boolean | "binary"],
  input: unknown,
): { binary?: BinaryBody, body?: string, method: string, url: string } {
  const [httpMethod, template, acceptsBody] = entry
  const parsedInput = v.safeParse(v.record(v.string(), v.unknown()), input)
  const params: Record<string, unknown> = parsedInput.success ? { ...parsedInput.output } : {}
  const body = params.requestBody
  delete params.requestBody
  const path = template.replace(/\{(\+?)([^}]+)\}/g, (_match, reserved: string, parameter: string) => {
    const value = Object.hasOwn(params, parameter) ? params[parameter] : undefined
    if (value === undefined || value === null || value === "") throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_INPUT({ method, parameter })
    delete params[parameter]
    return reserved ? encodeURI(String(value)) : encodeURIComponent(String(value))
  })
  const url = new URL(path, catalog.rootUrl)
  for (const [parameter, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue
    for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(parameter, String(item))
  }
  if (acceptsBody === "binary") return { binary: binaryBody(method, body), method: httpMethod, url: url.toString() }
  return {
    body: acceptsBody && body !== undefined ? JSON.stringify(body) : undefined,
    method: httpMethod,
    url: url.toString(),
  }
}

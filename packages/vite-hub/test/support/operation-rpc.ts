import { failureStatus, operationRpcBase, type Result } from "@vite-hub/internal/operations"
import { vi } from "vitest"

import { operationRpcResponse as resultResponse } from "../../../internal/test-utils/operation-rpc.ts"

export type OperationTestAnswer =
  | { ok: true, value: unknown }
  | { ok: false, code: string, message: string, status: number, fix?: string, docs?: string, details?: Record<string, unknown> }

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

const consoleServerRpcBases = ["/api/mcp-client", "/api/operations"]

function rpcBase(pathname: string): string | undefined {
  return operationRpcBase(pathname) ?? consoleServerRpcBases.find(base => pathname.startsWith(`${base}/`) && !pathname.slice(base.length + 1).includes("/"))
}

function operationOf(url: string | URL | Request): string {
  const { pathname } = new URL(url instanceof Request ? url.url : url, "http://localhost")
  const base = rpcBase(pathname)
  if (!base) throw new TypeError(`Not an operation RPC URL: ${String(url)}`)
  return pathname.slice(base.length + 1)
}

export function operationRpcRequest(url: string | URL | Request, body: unknown): { input: unknown, operation: string } {
  return { input: typeof body === "string" && body !== "" ? JSON.parse(body) : {}, operation: operationOf(url) }
}

export function operationRpcUrl(rpc: string | URL, operation: string): string {
  return `${String(rpc).replace(/\/$/, "")}/${operation}`
}

function testResult(url: string | URL | Request, answer: OperationTestAnswer): Result {
  const operation = operationOf(url)
  if (answer.ok) return { changed: "no", durationMs: 0, ok: true, operation, output: answer.value }
  const { ok: _ok, message, ...failure } = answer
  return { changed: "unknown", durationMs: 0, failure: { ...failure, why: message }, ok: false, operation }
}

export function operationRpcResponse(url: string | URL | Request, answer: OperationTestAnswer, init: ResponseInit = {}): Response {
  return resultResponse(url, testResult(url, answer), init)
}

export function operationRpcReply(url: string | URL | Request, answer: OperationTestAnswer): Result {
  return testResult(url, answer)
}

export function operationRpcResult(body: unknown, status?: number): ReturnType<typeof JSON.parse> {
  const result = record(body)
  if (result?.ok === true && typeof result.operation === "string") return { ok: true, value: result.output }
  const failure = record(result?.failure)
  if (result?.ok !== false || !failure) return body
  const { why, status: failureStatus, ...rest } = failure
  return { ok: false, ...rest, message: why, status: failureStatus ?? status }
}

export function operationResultOf(result: Result): OperationTestAnswer {
  if (result.ok) return { ok: true, value: result.output }
  const { code, why, fix, docs, details, status } = result.failure
  return { ok: false, code, message: why, ...(fix ? { fix } : {}), ...(docs ? { docs } : {}), ...(details ? { details } : {}), status: status ?? failureStatus(code) }
}

export async function operationRpcResponseResult(response: Response): Promise<ReturnType<typeof operationRpcResult>> {
  return operationRpcResult(await response.json(), response.status)
}

function isTestAnswer(value: unknown): value is OperationTestAnswer {
  const body = record(value)
  if (body?.ok === true) return Object.hasOwn(body, "value")
  return body?.ok === false && typeof body.code === "string" && typeof body.message === "string"
}

function completeResult(url: string, value: unknown): Record<string, unknown> | undefined {
  const body = record(value)
  return typeof body?.ok === "boolean" ? { changed: "no", durationMs: 0, operation: operationOf(url), ...body } : undefined
}

function rpcUrl(input: unknown): string | undefined {
  const url = input instanceof Request ? input.url : input instanceof URL || typeof input === "string" ? String(input) : undefined
  return url !== undefined && rpcBase(new URL(url, "http://localhost").pathname) ? url : undefined
}

export function operationRpcFetch<Input, Init extends RequestInit | undefined>(fetch: (input: Input, init: Init) => Promise<Response> | Response): (input: Input, init: Init) => Promise<Response> {
  return async (input, init) => {
    const response = await fetch(input, init)
    const url = rpcUrl(input)
    if (!url) return response
    const body: unknown = await response.clone().json().catch(() => undefined)
    const result = isTestAnswer(body) ? operationRpcReply(url, body) : completeResult(url, body)
    return result ? Response.json(result, { headers: response.headers, status: response.status }) : response
  }
}

export function stubOperationFetch<Input, Init extends RequestInit | undefined>(fetch: (input: Input, init: Init) => Promise<Response> | Response): void {
  vi.stubGlobal("fetch", vi.fn(operationRpcFetch(fetch)))
}

import { failureStatus, operationRpcBase, type Result } from "@vite-hub/internal/operations"
import { operationRpcRequest as readRequest, operationRpcResponse as resultResponse, operationRpcResult as testResultBody, type OperationRpcTestResult } from "../../../internal/test-utils/operation-rpc.ts"

export type OperationTestAnswer =
  | { ok: true, value: unknown }
  | { ok: false, code: string, message: string, status: number, fix?: string, docs?: string, details?: Record<string, unknown> }

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function absolute(url: string | URL | Request): URL | Request {
  return typeof url === "string" ? new URL(url, "http://localhost") : url
}

export function operationRpcRequest(url: string | URL | Request, body: unknown): ReturnType<typeof readRequest> {
  return readRequest(absolute(url), body)
}

export function operationRpcUrl(rpc: string | URL, operation: string): string {
  return `${String(rpc).replace(/\/$/, "")}/${operation}`
}

function testResult(answer: OperationTestAnswer): OperationRpcTestResult {
  if (answer.ok) return { ok: true, output: answer.value }
  const { ok: _ok, message, ...failure } = answer
  return { ok: false, failure: { ...failure, why: message } }
}

export function operationRpcResponse(url: string | URL | Request, answer: OperationTestAnswer, init: ResponseInit = {}): Response {
  return resultResponse(absolute(url), testResult(answer), init)
}

export function operationRpcReply(url: string | URL | Request, answer: OperationTestAnswer): ReturnType<typeof testResultBody> {
  return testResultBody(absolute(url), testResult(answer))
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

function rpcUrl(input: unknown): string | undefined {
  const url = input instanceof Request ? input.url : input instanceof URL || typeof input === "string" ? String(input) : undefined
  return url !== undefined && operationRpcBase(new URL(url, "http://localhost").pathname) ? url : undefined
}

export function operationRpcFetch<Input, Init extends RequestInit | undefined>(fetch: (input: Input, init: Init) => Promise<Response>): (input: Input, init: Init) => Promise<Response> {
  return async (input, init) => {
    const response = await fetch(input, init)
    const url = rpcUrl(input)
    if (!url) return response
    const body: unknown = await response.clone().json().catch(() => undefined)
    if (!isTestAnswer(body)) return response
    return Response.json(operationRpcReply(url, body), { headers: response.headers, status: response.status })
  }
}

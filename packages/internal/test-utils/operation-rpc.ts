import type { Failure, Result } from "whocalls"
import { failureStatus } from "whocalls/http"
import { operationRpcBase } from "../src/operation-rpc-path.ts"

export type OperationRpcTestResult = { ok: true, output: unknown, message?: string } | { ok: false, failure: Failure }

function operationOf(url: string | URL | Request): string {
  const { pathname } = new URL(url instanceof Request ? url.url : url, "http://localhost")
  const base = operationRpcBase(pathname)
  if (!base) throw new TypeError(`Not an operation RPC URL: ${String(url)}`)
  return pathname.slice(base.length + 1)
}

export function operationRpcRequest(url: string | URL | Request, body: unknown): { input: unknown, operation: string } {
  return { input: typeof body === "string" && body !== "" ? JSON.parse(body) : {}, operation: operationOf(url) }
}

export function operationRpcResult(url: string | URL | Request, result: OperationRpcTestResult | Result): Result {
  if ("operation" in result) return result
  const operation = operationOf(url)
  return result.ok
    ? { changed: "no", durationMs: 0, operation, ...result }
    : { changed: "unknown", durationMs: 0, operation, ...result }
}

export function operationRpcStatus(result: OperationRpcTestResult | Result): number {
  return result.ok ? 200 : result.failure.status ?? failureStatus(result.failure.code)
}

export function operationRpcResponse(url: string | URL | Request, result: OperationRpcTestResult | Result, init: ResponseInit = {}): Response {
  return Response.json(operationRpcResult(url, result), { status: operationRpcStatus(result), ...init })
}

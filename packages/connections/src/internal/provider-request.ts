/** Dispatch provider requests and distinguish a definitive rejection from an unknown write outcome. */
import type { BinaryBody } from "../catalog.ts"
import { connectionsErrorDiagnostics } from "../error-diagnostics.ts"
import type { createConnectionTransport, StartProviderAttempt } from "../transport.ts"
import { providerMessage } from "./runtime-helpers.ts"
import { checkToolResponse } from "./tool-response.ts"

export interface DispatchContext {
  approvedTool?: { createdAt: Date, result?: unknown, schemaHash?: string, tool?: string }
  checkDeadline?: () => void
  approved?: boolean
  transport: ReturnType<typeof createConnectionTransport>
  providerExecution?: { dispatched: boolean, rejected: boolean }
}

export type SendInit = { headers?: Record<string, string>, redirect?: RequestInit["redirect"], signal?: AbortSignal }

export interface ProviderRequest {
  redirected?: boolean
  action: string
  binary?: BinaryBody
  body?: string
  highRisk: boolean
  input?: unknown
  json?: boolean
  method: string
  url: string
  write: boolean
}

export async function dispatch(context: DispatchContext, providerRequest: ProviderRequest, init: SendInit, token?: { accessToken: string, tokenType: string }, startAttempt?: StartProviderAttempt): Promise<Response> {
  const execution = providerRequest.write ? context.providerExecution : undefined
  const markDispatched = () => {
    context.checkDeadline?.()
    if (execution) {
      execution.dispatched = true
      execution.rejected = false
    }
  }
  const writeState = { approved: !!context.approved, redirected: false }
  const response = await context.transport.send(providerRequest.url, token, {
    writeState,
    body: providerRequest.binary?.bytes ?? providerRequest.body,
    json: providerRequest.json,
    headers: providerRequest.binary ? { ...init.headers, "content-type": providerRequest.binary.type } : init.headers,
    method: providerRequest.method,
    prepared: true,
    redirect: init.redirect,
    signal: init.signal,
  }, (start, signal) => {
    const begin = () => {
      markDispatched()
      return start()
    }
    return startAttempt ? startAttempt(begin, signal) : begin()
  })
  providerRequest.redirected = writeState.redirected
  if (execution) {
    execution.rejected = !writeState.redirected && response.status >= 400 && response.status < 500 && response.status !== 408
  }
  return response
}

export async function checkResponse(context: DispatchContext, providerRequest: ProviderRequest, response: Response): Promise<Response> {
  const { approved, approvedTool, providerExecution } = context
  if (!approved && providerRequest.action === "fetch") return response
  if (approved && providerRequest.write && providerRequest.redirected && !response.ok) {
    void response.body?.cancel().catch(() => undefined)
    throw connectionsErrorDiagnostics.CONNECTIONS_EXECUTION_UNKNOWN({})
  }
  if (approvedTool?.tool && providerExecution && (response.ok || response.body)) {
    approvedTool.result = await checkToolResponse(approvedTool.tool, providerRequest.body, response, providerExecution)
    return response
  }
  if (providerRequest.write && (response.status === 408 || response.status >= 500)) throw connectionsErrorDiagnostics.CONNECTIONS_EXECUTION_UNKNOWN({})
  if (response.ok) return response
  const message = await providerMessage(response)
  throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ action: providerRequest.action, message, status: response.status })
}

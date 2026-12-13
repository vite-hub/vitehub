import { afterEach, vi } from "vitest"
import { operationRpcRequest, operationRpcResponse, type OperationRpcTestResult } from "../../../internal/test-utils/operation-rpc.ts"

afterEach(() => vi.unstubAllGlobals())

export function stubConsoleRpc(...replies: OperationRpcTestResult[]): ReturnType<typeof operationRpcRequest>[] {
  const calls: ReturnType<typeof operationRpcRequest>[] = []
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    calls.push(operationRpcRequest(init.body))
    const reply = replies.shift()
    if (!reply) throw new Error("Unexpected Console request")
    return operationRpcResponse(init.body, reply.ok ? { ok: true, value: await reply.value } : reply)
  })
  return calls
}

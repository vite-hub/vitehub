import { afterEach, vi } from "vitest"
import { operationRpcRequest, operationRpcResponse, type OperationTestAnswer } from "./operation-rpc.ts"

afterEach(() => vi.unstubAllGlobals())

export function stubConsoleRpc(...replies: OperationTestAnswer[]): ReturnType<typeof operationRpcRequest>[] {
  const calls: ReturnType<typeof operationRpcRequest>[] = []
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push(operationRpcRequest(url, init.body))
    const reply = replies.shift()
    if (!reply) throw new Error("Unexpected Console request")
    return operationRpcResponse(url, reply.ok ? { ok: true, value: await reply.value } : reply)
  })
  return calls
}

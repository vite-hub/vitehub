import { describe, expect, it } from "vitest"

import { operationRpcBase } from "../src/operation-rpc.ts"

describe("operationRpcBase", () => {
  it.each([
    ["/_vitehub/rpc/kv.get", "/_vitehub/rpc"],
    ["/portal/_vitehub/rpc/mcp-client.call", "/portal/_vitehub/rpc"],
    ["/a/_vitehub/rpc/b/_vitehub/rpc/kv.get", "/a/_vitehub/rpc/b/_vitehub/rpc"],
  ])("finds the base of %s", (pathname, base) => {
    expect(operationRpcBase(pathname)).toBe(base)
  })

  it.each(["/_vitehub/rpc", "/_vitehub/rpc/", "/_vitehub/rpc/kv.get/x", "/_vitehub/rpcx/kv.get", "/api/kv.get"])("calls no operation on %s", (pathname) => {
    expect(operationRpcBase(pathname)).toBeUndefined()
  })
})

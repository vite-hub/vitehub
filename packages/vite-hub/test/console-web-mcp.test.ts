import { afterEach, describe, expect, it, vi } from "vitest"

import { registerConsoleWebMcp, type WebMcpContext } from "../src/console/runtime/client/web-mcp.ts"
import { operationRpcFetch } from "./support/operation-rpc.ts"

afterEach(() => vi.unstubAllGlobals())

const input = { type: "object", properties: { key: { type: "string" } }, required: ["key"] }
const reference = [
  { name: "kv.get", kind: "read", description: "Read one key.", input },
  { name: "kv.set", kind: "write", description: "Write one key.", input },
]

function browser(answers: Record<string, unknown>) {
  const calls = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
    const operation = String(url).split("/").at(-1)!
    return Response.json({ ok: true, value: answers[operation] })
  })
  vi.stubGlobal("fetch", operationRpcFetch(calls))
  const registerTool = vi.fn<WebMcpContext["registerTool"]>()
  return { calls, registerTool }
}

describe("Console WebMCP tools", () => {
  it("registers the read operations of the project and runs them as the page does", async () => {
    const { registerTool } = browser({ "project.get": { protocol: 1, reference }, "kv.get": { value: "dark" } })
    const tools = new AbortController()

    await registerConsoleWebMcp({ registerTool }, tools.signal)

    expect(registerTool).toHaveBeenCalledOnce()
    const [tool, options] = registerTool.mock.calls[0]!
    expect(tool).toMatchObject({ name: "kv.get", description: "Read one key.", inputSchema: input, annotations: { readOnlyHint: true } })
    expect(options.signal).toBe(tools.signal)
    await expect(tool.execute({ key: "theme" })).resolves.toEqual({ value: "dark" })
    await expect(tool.execute(undefined)).resolves.toEqual({ value: "dark" })
  })

  it.each([
    ["an app from before the reference", { protocol: 1 }, false],
    ["a project that closed during the read", { protocol: 1, reference }, true],
  ])("registers nothing for %s", async (_name, project, closed) => {
    const { calls, registerTool } = browser({ "project.get": project })
    const tools = new AbortController()
    if (closed) calls.mockImplementationOnce(async () => {
      tools.abort()
      return Response.json({ ok: true, value: project })
    })

    await registerConsoleWebMcp({ registerTool }, tools.signal).catch(() => undefined)

    expect(registerTool).not.toHaveBeenCalled()
  })
})

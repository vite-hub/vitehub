import { createRequire } from "node:module"
import { resolve } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

const transport = vi.hoisted(() => ({ fetch: vi.fn() }))
const runtimeUndici = createRequire(resolve(import.meta.dirname, "../../runtime/package.json")).resolve("undici")
vi.doMock(runtimeUndici, () => ({ Agent: class {}, fetch: transport.fetch }))
const { consoleOutboundFetch } = await import("../src/outbound-fetch.ts")

afterEach(() => transport.fetch.mockReset())

describe("consoleOutboundFetch", () => {
  it("refuses a redirect from a public host to a raw private address", async () => {
    transport.fetch.mockResolvedValueOnce(new Response(null, { headers: { location: "http://169.254.169.254/latest/meta-data/" }, status: 302 }))
    await expect(consoleOutboundFetch(false)("https://mcp.example.com/mcp")).rejects.toMatchObject({ code: "RUNTIME_FETCH_BLOCKED" })
    expect(transport.fetch).toHaveBeenCalledTimes(1)
  })

  it("refuses a local name at the first hop", async () => {
    await expect(consoleOutboundFetch(false)("http://localhost:3000/mcp")).rejects.toMatchObject({ code: "RUNTIME_FETCH_BLOCKED" })
    expect(transport.fetch).not.toHaveBeenCalled()
  })

  it("is the global fetch when private addresses are allowed", () => {
    expect(consoleOutboundFetch(true)).toBe(fetch)
  })
})

import { afterEach, describe, expect, it } from "vitest"

import { listConsoleMcp, resetConsoleMcp } from "../src/mcp-client.ts"
import type { ConsoleMcpScope } from "../src/mcp-client.ts"
import type { ConsoleMcpRecords } from "../src/mcp-client-records.ts"

const emptyRecords = (onConnections: () => Promise<[]>): ConsoleMcpRecords => ({
  client: async () => undefined,
  connection: async () => undefined,
  connections: onConnections,
  remove: async () => {},
  removeClient: async () => {},
  save: async () => true,
  saveClient: async () => {},
})

afterEach(() => {
  resetConsoleMcp()
})

describe("listConsoleMcp discovery concurrency", () => {
  it("runs owned connection loading and app discovery in parallel and deduplicates in-flight probes", async () => {
    const events: string[] = []
    let probeCalls = 0
    let releaseConnections!: () => void
    let releaseProbe!: () => void
    const connectionsGate = new Promise<void>((resolve) => {
      releaseConnections = resolve
    })
    const probeGate = new Promise<void>((resolve) => {
      releaseProbe = resolve
    })

    const scope: ConsoleMcpScope = {
      allowPrivate: false,
      apps: async () => [
        { label: "App A", url: "https://app.example.com/one" },
        { label: "App B", url: "https://app.example.com/two" },
      ],
      fetch: async () => {
        probeCalls++
        events.push("probe-start")
        await probeGate
        return new Response(JSON.stringify({
          authorization_servers: ["https://auth.example.com"],
          resource: "https://app.example.com/mcp",
          resource_name: "App MCP",
        }), { headers: { "content-type": "application/json" }, status: 200 })
      },
      records: emptyRecords(async () => {
        events.push("owned-start")
        await connectionsGate
        return []
      }),
      redirectUrl: "https://console.example.com/mcp-client/callback",
      userId: "user-1",
    }

    const first = listConsoleMcp(scope)
    const second = listConsoleMcp(scope)
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(events).toContain("owned-start")
    expect(events).toContain("probe-start")
    expect(probeCalls).toBe(1)

    releaseConnections()
    releaseProbe()

    const [resultA, resultB] = await Promise.all([first, second])
    expect(resultA.servers).toEqual([{ authorizationServer: "https://auth.example.com", label: "App MCP", url: "https://app.example.com/mcp" }])
    expect(resultB.servers).toEqual(resultA.servers)
    expect(probeCalls).toBe(1)
  })
})

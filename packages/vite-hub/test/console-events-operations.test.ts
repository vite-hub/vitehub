import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { operationCliPath, operationsOf } from "@vite-hub/internal/operations"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { hasEventsDatabase } from "../src/console/build.ts"
import { consoleOperationModules } from "../src/console/operation-modules.ts"
import { consoleOperationContributions } from "../src/console/vite.ts"
import { installConsoleSections } from "../src/console/runtime/server/sections.ts"
import { listConsoleSections } from "../src/console/runtime/server/sections.get.ts"
import { requestEvent } from "./console-event.ts"
import { consoleAccess } from "./support/console-access.ts"
import { consoleFeatureFix } from "../src/console/runtime/server/feature-operations.ts"
import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import { installConsoleAccess } from "../src/console/runtime/server/access.ts"
import { installConsoleOperations } from "../src/console/runtime/server/operation-contributions.ts"
import { eventDeliveryOperations, eventConsoleOperations } from "../src/database/console/operations.ts"
import { handleConsoleRpcRequest } from "./support/console-rpc.ts"
import { operationRpcBody, operationRpcResponseResult } from "../../internal/test-utils/operation-rpc.ts"

import type { EventDelivery } from "@vite-hub/database/events"

const events = {
  deliveries: vi.fn(),
  replay: vi.fn(),
  retry: vi.fn(),
}

const secret = "token=sk_live_secret"
const delivery: EventDelivery = { attempts: 10, createdAt: 1, event: "evt_1", id: "obx_1", lastError: `connect failed ${secret}`, listener: "notify-team", name: "forms.submit", nextAttemptAt: 2, state: "failed" }

function call(operation: string, input: unknown = {}, surface?: "cli" | "mcp", confirmation?: "confirmed" | "required") {
  return handleConsoleRpcRequest(new Request("http://vitehub.local/_vitehub/rpc", {
    body: operationRpcBody(operation, input),
    headers: {
      "content-type": "application/json",
      [consoleRpcHeader]: "1",
      ...surface ? { "x-vitehub-surface": surface } : {},
      ...confirmation ? { "x-vitehub-confirmation": confirmation } : {},
    },
    method: "POST",
  }))
}

beforeEach(() => {
  vi.resetAllMocks()
  events.deliveries.mockResolvedValue([delivery])
  installConsoleOperations([{ operations: eventConsoleOperations(async () => events), plugin: "vite-hub" }], { invoke: true })
})

afterEach(() => {
  installConsoleAccess({ mode: "open" })
  installConsoleOperations([])
})

describe("events operations", () => {
  it.each([
    { names: [], available: false },
    { names: ["analytics", "audit"], available: false },
    { names: ["analytics"], available: true },
    { names: ["default", "audit"], available: true },
  ])("offers Events in CLI, MCP and read-only navigation with Databases $names only when a default resolves", async ({ names, available }) => {
    const root = mkdtempSync(join(tmpdir(), "vitehub-console-events-"))
    try {
      const sections = names.length ? ["databases"] : []
      const dir = join(root, "server/databases")
      mkdirSync(dir, { recursive: true })
      for (const name of names) writeFileSync(join(dir, `${name}.ts`), `export default defineDatabase({ name: "${name}", schema: {} })`)
      const [cli] = consoleOperationContributions(() => sections, () => ({ discoveryRoot: root, projectRoot: root }))
      const operations = operationsOf(await cli?.load?.())
      expect(operations.some(operation => operation.name === "databases.browse")).toBe(names.length > 0)
      expect(operations.filter(operation => operation.name.startsWith("events."))).toHaveLength(available ? 3 : 0)

      const modules = consoleOperationModules.filter(entry => entry.enabled({ documents: false, events: hasEventsDatabase(names), sections, site: false }))
      const selected = (await Promise.all(modules.map(entry => entry.load()))).flat()
      installConsoleOperations([{ operations: selected, plugin: "vite-hub" }])
      installConsoleSections(root, sections)
      installConsoleAccess({ authorize: () => ({ sections: ["databases:read"] }), mode: "open" })
      const navigation = await listConsoleSections(await consoleAccess(requestEvent(new Request("https://app.example/_vitehub/api/sections"))))
      expect(navigation.operations ?? []).toEqual(available ? ["events.deliveries"] : [])
      if (!available && names.length) {
        const response = await call("events.deliveries", {}, "mcp")
        expect(response.status).toBe(404)
        expect(await response.text()).toContain("single Database")
      }
    }
    finally {
      rmSync(root, { force: true, recursive: true })
    }
  })

  it("names them in the Databases section with their own CLI commands and a feature fix", () => {
    const found = eventDeliveryOperations
    expect(found.map(({ invoke, kind, name, section }) => ({ invoke, kind, name, section }))).toEqual([
      { invoke: undefined, kind: "read", name: "events.deliveries", section: "databases" },
      { invoke: true, kind: "destructive", name: "events.replay", section: "databases" },
      { invoke: true, kind: "write", name: "events.retry", section: "databases" },
    ])
    expect(found.map(operation => operationCliPath(operation))).toEqual([
      { command: "deliveries", namespace: "events" },
      { command: "replay", namespace: "events" },
      { command: "retry", namespace: "events" },
    ])
    for (const { name } of found) expect(consoleFeatureFix(name), name).toContain("database")
  })

  it.each([undefined, "cli", "mcp"] as const)("lists safe delivery metadata on the %s surface, never the data or the error text", async (surface) => {
    const response = await call("events.deliveries", {}, surface)
    expect(response.status).toBe(200)
    const { value } = await operationRpcResponseResult(response) as { value: { deliveries: Array<Record<string, unknown>> } }
    expect(value.deliveries).toEqual([{ attempts: 10, createdAt: 1, event: "evt_1", failed: true, id: "obx_1", listener: "notify-team", name: "forms.submit", nextAttemptAt: 2, state: "failed" }])
    expect(JSON.stringify(value)).not.toContain(secret)
  })

  it("filters by listener, state, and event id, and rejects a filter it does not know", async () => {
    await call("events.deliveries", { event: "evt_1", limit: 5, listener: "notify-team", state: "failed" })
    expect(events.deliveries).toHaveBeenCalledWith({ event: "evt_1", limit: 5, listener: "notify-team", state: "failed" })
    expect((await call("events.deliveries", { state: "sending" })).status).toBe(400)
    expect((await call("events.deliveries", { payload: true })).status).toBe(400)
    expect((await call("events.deliveries", { limit: 501 })).status).toBe(400)
  })

  it.each([undefined, "cli", "mcp"] as const)("retries one failed delivery on the %s surface", async (surface) => {
    events.retry.mockResolvedValue(true)
    const response = await call("events.retry", { id: "obx_1" }, surface, surface ? "required" : undefined)
    await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ ok: true, value: { retried: true } })
    expect(events.retry).toHaveBeenCalledWith("obx_1")
  })

  it("says so when no failed delivery has the id", async () => {
    events.retry.mockResolvedValue(false)
    const response = await call("events.retry", { id: "obx_9" })
    expect(response.status).toBe(404)
  })

  it.each(["cli", "mcp"] as const)("asks for confirmation before it replays on the %s surface, then replays that delivery alone", async (surface) => {
    events.replay.mockResolvedValue("obx_2")
    const refused = await call("events.replay", { id: "obx_1" }, surface, "required")
    expect(refused.status).toBe(409)
    expect(events.replay).not.toHaveBeenCalled()

    const confirmed = await call("events.replay", { id: "obx_1" }, surface, "confirmed")
    await expect(operationRpcResponseResult(confirmed)).resolves.toMatchObject({ ok: true, value: { delivery: "obx_2" } })
    expect(events.replay).toHaveBeenCalledTimes(1)
    expect(events.replay).toHaveBeenCalledWith("obx_1")
  })

  it("says so when no finished delivery has the id", async () => {
    events.replay.mockResolvedValue(undefined)
    expect((await call("events.replay", { id: "obx_9" }, undefined, "confirmed")).status).toBe(404)
  })

  it("reads under a read-only grant but never retries or replays", async () => {
    installConsoleAccess({ authorize: () => ({ sections: ["databases:read"] }), mode: "open" })
    expect((await call("events.deliveries")).status).toBe(200)
    expect((await call("events.retry", { id: "obx_1" })).status).toBe(403)
    expect((await call("events.replay", { id: "obx_1" }, undefined, "confirmed")).status).toBe(403)
    expect(events.retry).not.toHaveBeenCalled()
    expect(events.replay).not.toHaveBeenCalled()
  })

  it("gives nothing to an access without the Databases section", async () => {
    installConsoleAccess({ authorize: () => ({ sections: ["kv", "webhooks"] }), mode: "open" })
    for (const [name, input] of [["events.deliveries", {}], ["events.retry", { id: "obx_1" }], ["events.replay", { id: "obx_1" }]] as const) {
      expect((await call(name, input, undefined, "confirmed")).status, name).toBe(403)
    }
    expect(events.deliveries).not.toHaveBeenCalled()
  })
})

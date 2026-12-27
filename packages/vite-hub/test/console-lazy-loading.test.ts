import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { codexDriver, defineAgent } from "@vite-hub/agent"
import { installAgentInvocations } from "@vite-hub/agent/invocations/app"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "@vite-hub/agent/server"
import { defineOperation, installedOperationRegistry, installOperationRegistryLoader } from "@vite-hub/internal/operations"
import * as v from "valibot"
import { afterEach, describe, expect, it, vi } from "vitest"

import { writeConsoleAppModule } from "../src/console/app-module.ts"
import { consoleStateKey } from "../src/console/internal.ts"
import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import { installConsoleAccess, withConsoleAccess } from "../src/console/runtime/server/access.ts"
import { getConsoleAgentDefinition, getConsoleAgents, installConsoleAgentDefinitions, loadConsoleAgents } from "../src/console/runtime/server/agents.ts"
import { getConsoleDefinitions, installConsoleDefinitions } from "../src/console/runtime/server/definitions.ts"
import { installConsoleDocuments, loadConsoleDocumentActions } from "../src/console/runtime/server/documents.ts"
import { installConsoleEnv } from "../src/console/runtime/server/env.ts"
import { getConsoleInvocations, installConsoleInvocations } from "../src/console/runtime/server/invocations.ts"
import * as operationContributions from "../src/console/runtime/server/operation-contributions.ts"
import { defineConsoleOperation } from "../src/console/runtime/server/operations.ts"
import { handleConsoleRpcRequest } from "../src/console/runtime/server/rpc.ts"
import { installConsoleRuntime, loadConsoleOperation } from "../src/console/runtime/server/runtime.ts"
import { installConsoleSections } from "../src/console/runtime/server/sections.ts"
import { requestEvent } from "./console-event.ts"
import { consoleTestKey } from "./support/console-signature.ts"
import { operationRpcResponseResult } from "./support/operation-rpc.ts"
import { tempDir } from "./support/temp-dir.ts"

import type { ConsoleContributedSection } from "../src/console/runtime/definitions.ts"
import type { ConsoleDocumentActions } from "../src/console/runtime/server/documents.ts"

const runtimeKey = Symbol.for("vitehub.console.runtime")
const pendingAgentsKey = Symbol.for("vitehub.console.agents.pending")
const policyKey = Symbol.for("vitehub.console.access")

afterEach(() => {
  for (const key of [consoleStateKey, runtimeKey, pendingAgentsKey, policyKey]) {
    Reflect.deleteProperty(globalThis, key)
  }
  installAgentInvocations({})
  installOperationRegistryLoader(undefined)
  operationContributions.installConsoleOperations([])
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function rpcRequest(operation: string, body: Record<string, unknown> = {}) {
  return new Request(`http://localhost/_vitehub/rpc/${operation}`, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", [consoleRpcHeader]: "1" },
    method: "POST",
  })
}

async function callRpc(operation: string, body: Record<string, unknown> = {}) {
  const request = rpcRequest(operation, body)
  const route = withConsoleAccess(
    (_event, access) => handleConsoleRpcRequest(request, { access }),
    { anySection: true, runtime: "none" },
  )
  return await route(requestEvent(request, { remoteAddress: "127.0.0.1" }))
}

describe("Console per-namespace and per-agent lazy loading", () => {
  it("loads only the requested namespace on a cold RPC and nothing on unauthorized 401", async () => {
    const kvLoad = vi.fn(async () => ({
      operations: [defineOperation({
        description: "Read a KV key.",
        input: v.strictObject({ key: v.string() }),
        kind: "read",
        mcp: { catalog: true },
        name: "kv.get",
        run: ({ key }) => ({ key, value: "hit" }),
        section: "kv",
      })],
      plugin: "@vite-hub/kv/vite",
    }))
    const contentLoad = vi.fn(async () => ({
      operations: [defineOperation({
        description: "List content.",
        input: v.strictObject({}),
        kind: "read",
        mcp: { catalog: true },
        name: "content.list",
        run: () => ({ items: [] }),
        section: "content",
      })],
      plugin: "@vite-hub/content/vite",
    }))
    const envOpLoad = vi.fn(async () => ({
      operations: [defineConsoleOperation({
        description: "Read env.",
        input: v.strictObject({}),
        kind: "read",
        mcp: { catalog: true },
        name: "env.get",
        run: async () => (await import("../src/console/runtime/server/env.ts")).getConsoleEnv(),
        section: "env",
      })],
      plugin: "vite-hub",
    }))
    const envPartLoad = vi.fn(async () => () => {
      installConsoleEnv("/app", { entries: [{ hasDefault: false, path: "env.server.key", required: true, secret: true, source: "env" }] })
    })
    const agentsPartLoad = vi.fn(async () => () => {})
    const documentsPartLoad = vi.fn(async () => () => {})

    const { env: keyEnv } = await consoleTestKey("LAZY")
    for (const [name, value] of Object.entries(keyEnv)) vi.stubEnv(name, value)
    installConsoleSections("/app", ["kv", "env", "content", "agents"])
    installConsoleAccess({ mode: "token" })
    installConsoleRuntime({
      agentHints: { count: 1 },
      operations: {
        entries: [
          { load: kvLoad, namespaces: ["kv"] },
          { load: contentLoad, namespaces: ["content"] },
          { load: envOpLoad, namespaces: ["env"], parts: ["env"] },
        ],
        invoke: true,
        loadInstaller: async () => operationContributions,
      },
      parts: {
        agents: agentsPartLoad,
        documents: documentsPartLoad,
        env: envPartLoad,
      },
    })

    const unauth = await callRpc("kv.get", { key: "a" })
    expect(unauth.status).toBe(401)
    expect(kvLoad).not.toHaveBeenCalled()
    expect(contentLoad).not.toHaveBeenCalled()
    expect(envOpLoad).not.toHaveBeenCalled()
    expect(envPartLoad).not.toHaveBeenCalled()
    expect(agentsPartLoad).not.toHaveBeenCalled()
    expect(documentsPartLoad).not.toHaveBeenCalled()

    installConsoleAccess({ mode: "open" })
    const kv = await callRpc("kv.get", { key: "a" })
    expect(kv.status).toBe(200)
    await expect(operationRpcResponseResult(kv)).resolves.toEqual({ ok: true, value: { key: "a", value: "hit" } })
    expect(kvLoad).toHaveBeenCalledOnce()
    expect(contentLoad).not.toHaveBeenCalled()
    expect(envOpLoad).not.toHaveBeenCalled()
    expect(envPartLoad).not.toHaveBeenCalled()
    expect(agentsPartLoad).not.toHaveBeenCalled()
    expect(documentsPartLoad).not.toHaveBeenCalled()

    const project = await callRpc("project.get", {})
    expect(project.status).toBe(200)
    const projectResult = await operationRpcResponseResult(project)
    expect(projectResult).toMatchObject({
      ok: true,
      value: {
        operations: expect.arrayContaining(["content.list", "env.get", "kv.get", "project.get"]),
      },
    })
    expect(contentLoad).toHaveBeenCalledOnce()
    expect(envOpLoad).toHaveBeenCalledOnce()
    expect(agentsPartLoad).not.toHaveBeenCalled()
    expect(documentsPartLoad).not.toHaveBeenCalled()
  })

  it("deduplicates concurrent cold RPCs and preserves entries across racing namespaces", async () => {
    let releaseKv = () => {}
    let releaseEnv = () => {}
    const kvGate = new Promise<void>((resolve) => { releaseKv = resolve })
    const envGate = new Promise<void>((resolve) => { releaseEnv = resolve })

    const kvLoad = vi.fn(async () => {
      await kvGate
      return {
        operations: [defineOperation({
          description: "Read a KV key.",
          input: v.strictObject({ key: v.string() }),
          kind: "read",
          mcp: { catalog: true },
          name: "kv.get",
          run: ({ key }) => ({ key }),
          section: "kv",
        })],
        plugin: "@vite-hub/kv/vite",
      }
    })
    const envLoad = vi.fn(async () => {
      await envGate
      return {
        operations: [defineOperation({
          description: "Read env.",
          input: v.strictObject({}),
          kind: "read",
          mcp: { catalog: true },
          name: "env.get",
          run: () => ({ entries: [] }),
          section: "env",
        })],
        plugin: "vite-hub",
      }
    })

    installConsoleSections("/app", ["kv", "env"])
    installConsoleAccess({ mode: "open" })
    installConsoleRuntime({
      operations: {
        entries: [
          { load: kvLoad, namespaces: ["kv"] },
          { load: envLoad, namespaces: ["env"] },
        ],
        invoke: true,
        loadInstaller: async () => operationContributions,
      },
    })

    const firstKv = callRpc("kv.get", { key: "one" })
    const secondKv = callRpc("kv.get", { key: "two" })
    const firstEnv = callRpc("env.get", {})

    releaseKv()
    await new Promise(resolve => setTimeout(resolve, 5))
    releaseEnv()

    const [kvOne, kvTwo, envRes] = await Promise.all([firstKv, secondKv, firstEnv])
    expect(kvOne.status).toBe(200)
    expect(kvTwo.status).toBe(200)
    expect(envRes.status).toBe(200)
    await expect(operationRpcResponseResult(kvOne)).resolves.toEqual({ ok: true, value: { key: "one" } })
    await expect(operationRpcResponseResult(kvTwo)).resolves.toEqual({ ok: true, value: { key: "two" } })
    expect(kvLoad).toHaveBeenCalledOnce()
    expect(envLoad).toHaveBeenCalledOnce()
    expect(operationContributions.consoleOperationRegistry().get("kv.get")).toBeDefined()
    expect(operationContributions.consoleOperationRegistry().get("env.get")).toBeDefined()
  })

  it("publishes an imported namespace while the catalog waits for another module", async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const env = defineOperation({
      description: "Read env.",
      input: v.strictObject({}),
      kind: "read",
      mcp: { catalog: true },
      name: "env.get",
      run: () => ({ entries: [] }),
      section: "env",
    })
    installConsoleRuntime({
      operations: {
        entries: [
          { load: async () => ({ operations: [env] }), namespaces: ["env"] },
          {
            load: async () => {
              await gate
              throw new Error("Import failed")
            },
            namespaces: ["kv"],
          },
        ],
        loadInstaller: async () => operationContributions,
      },
    })

    await loadConsoleOperation("sections.viewer")
    const catalog = loadConsoleOperation("project.get")
    await new Promise(resolve => setTimeout(resolve, 0))
    await loadConsoleOperation("env.get")
    const registered = operationContributions.consoleOperationRegistry().get("env.get")
    release()
    await expect(catalog).rejects.toThrow("Import failed")
    expect(registered).toBeDefined()
  })

  it("loads schedules after the catalog registers an unindexed schedule operation", async () => {
    const install = vi.fn(() => {})
    const operation = defineOperation({
      description: "List schedules.",
      input: v.strictObject({}),
      kind: "read",
      mcp: { catalog: true },
      name: "schedule.list",
      run: () => [],
      section: "schedules",
    })
    installConsoleRuntime({
      operations: {
        entries: [{ load: async () => ({ operations: [operation] }), parts: ["schedules"] }],
        loadInstaller: async () => operationContributions,
      },
      parts: { schedules: async () => install },
    })

    await loadConsoleOperation("project.get")
    expect(install).not.toHaveBeenCalled()
    await loadConsoleOperation("schedule.list")
    expect(install).toHaveBeenCalledOnce()
  })

  it("loads lazy Agent Definitions on demand, deduplicates concurrent loads, and triggers VITE_HUB_R0047", async () => {
    installAgentInvocations({ default: "memory" })
    const sharedAgent = defineAgent({ driver: codexDriver(), name: "shared", runtime: false })
    const separateAgent = defineAgent({ driver: codexDriver(), invocations: "memory", name: "separate", runtime: false })
    const loadShared = vi.fn(async () => ({ default: sharedAgent }))
    const loadSeparate = vi.fn(async () => ({ default: separateAgent }))

    const names = installConsoleAgentDefinitions(
      [
        { fallbackName: "shared", load: loadShared },
        { fallbackName: "separate", load: loadSeparate },
      ],
      { projectRoot: "/app" },
    )
    expect(names).toEqual(["separate", "shared"])
    expect(loadShared).not.toHaveBeenCalled()
    expect(loadSeparate).not.toHaveBeenCalled()

    await expect(Promise.all([loadConsoleAgents(), loadConsoleAgents()])).rejects.toThrow("multiple Agent invocation journals")
    expect(loadShared).toHaveBeenCalledOnce()
    expect(loadSeparate).toHaveBeenCalledOnce()

    loadShared.mockClear()
    loadSeparate.mockClear()
    installConsoleAgentDefinitions(
      [
        { fallbackName: "shared", load: loadShared },
        { fallbackName: "separate", load: loadSeparate },
      ],
      { allowSeparateJournals: true, invoke: true, projectRoot: "/app" },
    )
    await Promise.all([loadConsoleAgents(), loadConsoleAgents()])
    expect(loadShared).toHaveBeenCalledOnce()
    expect(loadSeparate).toHaveBeenCalledOnce()
    expect(getConsoleAgents()).toEqual(["separate", "shared"])
    expect(getConsoleAgentDefinition("separate")).toBe(separateAgent)
    expect(() => getConsoleInvocations()).toThrow(expect.objectContaining({ code: "VITE_HUB_R0047" }))
  })

  it("gives installedOperationRegistry() all operations without eagerly loading user agents", async () => {
    const agentPart = vi.fn(async () => () => {})
    const envPart = vi.fn(async () => () => {
      installConsoleEnv("/app", { entries: [{ hasDefault: false, path: "env.server.token", required: true, secret: true, source: "env" }] })
    })
    installConsoleSections("/app", ["env", "agents"])
    installConsoleAccess({ mode: "open" })
    installConsoleRuntime({
      agentHints: { count: 1 },
      operations: {
        entries: [{
          load: async () => ({
            operations: [defineConsoleOperation({
              description: "Read env.",
              input: v.strictObject({}),
              kind: "read",
              mcp: { catalog: true },
              name: "env.get",
              run: async () => (await import("../src/console/runtime/server/env.ts")).getConsoleEnv(),
              section: "env",
            })],
            plugin: "vite-hub",
          }),
          namespaces: ["env"],
          parts: ["env"],
        }],
        invoke: true,
        loadInstaller: async () => operationContributions,
      },
      parts: {
        agents: agentPart,
        env: envPart,
      },
    })

    const registry = await installedOperationRegistry()
    expect(registry?.get("env.get")).toBeDefined()
    expect(agentPart).not.toHaveBeenCalled()
    expect(envPart).not.toHaveBeenCalled()

    const result = await registry!.call("env.get", {}, {
      app: { access: { mode: "agent", sections: "all" }, user: null },
      caller: "agent",
    })
    expect(result.ok).toBe(true)
    expect(envPart).toHaveBeenCalledOnce()
    expect(agentPart).not.toHaveBeenCalled()
  })

  it("hides empty channels and skills in sections.list accurately while skipping agents when hints suffice", async () => {
    const loadAgent = vi.fn(async () => ({ default: defineAgent({ driver: codexDriver(), name: "plain", runtime: false }) }))
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const agentsPart = vi.fn(async () => async () => {
      installConsoleInvocations("/app", invocations)
      installConsoleAgentDefinitions([{ fallbackName: "plain", load: loadAgent }], { invocations })
      await loadConsoleAgents()
    })

    installConsoleSections("/app", ["agents", "skills", "channels"])
    installConsoleAccess({ mode: "open" })
    installConsoleRuntime({
      agentHints: { count: 0 },
      operations: { entries: [], invoke: true, loadInstaller: async () => operationContributions },
      parts: { agents: agentsPart, definitions: async () => () => { installConsoleDefinitions("/app", {}, []) } },
    })

    const zeroAgents = await callRpc("sections.list", {})
    await expect(operationRpcResponseResult(zeroAgents)).resolves.toMatchObject({ ok: true, value: { sections: ["agents"] } })
    expect(agentsPart).not.toHaveBeenCalled()

    installConsoleAccess({ authorize: () => ({ sections: ["agents", "skills"] }), mode: "open" })
    installConsoleRuntime({
      agentHints: { count: 1, hasColocatedSkills: true },
      operations: { entries: [], invoke: true, loadInstaller: async () => operationContributions },
      parts: { agents: agentsPart, definitions: async () => () => { installConsoleDefinitions("/app", {}, []) } },
    })

    const colocated = await callRpc("sections.list", {})
    await expect(operationRpcResponseResult(colocated)).resolves.toMatchObject({ ok: true, value: { sections: ["agents", "skills"] } })
    expect(agentsPart).not.toHaveBeenCalled()

    installConsoleAccess({ mode: "open" })
    installConsoleRuntime({
      agentHints: { count: 1 },
      operations: { entries: [], invoke: true, loadInstaller: async () => operationContributions },
      parts: { agents: agentsPart, definitions: async () => () => { installConsoleDefinitions("/app", {}, []) } },
    })

    const withChannels = await callRpc("sections.list", {})
    await expect(operationRpcResponseResult(withChannels)).resolves.toMatchObject({ ok: true, value: { sections: ["agents"] } })
    expect(agentsPart).toHaveBeenCalledOnce()
    expect(loadAgent).toHaveBeenCalledOnce()
    expect(getConsoleAgents()).toEqual(["plain"])
  })

  it("defers document editor factory and module imports until first document action and retries failures", async () => {
    const root = await tempDir("vitehub-lazy-docs-")
    const plugin = join(root, "app.mjs")
    await writeConsoleAppModule({
      blobStores: [],
      catalog: { agents: [], content: { content: { collections: [], kind: "document-editor" } }, documents: { content: join(root, "server/content.ts") } },
      file: plugin,
      projectRoot: root,
      sections: ["kv"],
    })
    const generated = await readFile(plugin, "utf8")
    const staticImports = [...generated.matchAll(/^import\s+[^\n]+$/gm)].map(match => match[0])
    expect(staticImports).toHaveLength(1)
    expect(staticImports[0]).toContain("setup.")

    let attempts = 0
    const loadActions = vi.fn(async () => {
      attempts++
      if (attempts === 1) throw new Error("transient")
      return (_module: Record<string, unknown>) => ({
        collections: () => [],
        get: () => ({ id: "hello" }),
        mediaAccess: () => ({ manage: true, read: true, write: true }),
      }) as unknown as ConsoleDocumentActions
    })
    const loadModule = vi.fn(async () => ({ default: {} }))
    installConsoleSections(root, ["content"])
    installConsoleDocuments(root, { content: { load: loadModule, loadActions } })
    expect(loadActions).not.toHaveBeenCalled()
    expect(loadModule).not.toHaveBeenCalled()

    vi.spyOn(console, "error").mockImplementation(() => undefined)
    await expect(loadConsoleDocumentActions("content")).rejects.toThrow("document editor is unavailable")
    const actions = await loadConsoleDocumentActions("content")
    expect(actions.get({}, { user: null })).toEqual({ id: "hello" })
    expect(loadActions).toHaveBeenCalledTimes(2)
  })

  it("generates valid lazy loaders for default-exported operation modules", async () => {
    const root = await tempDir("vitehub-lazy-default-export-")
    const plugin = join(root, "app.mjs")
    await writeConsoleAppModule({
      blobStores: [],
      catalog: {
        agents: [],
        content: {},
        operations: [{ export: "default", module: join(root, "server/operations/reports.ts"), path: "reports", plugin: "vite-hub/operations" }],
      },
      file: plugin,
      projectRoot: root,
      sections: [],
    })
    const generated = await readFile(plugin, "utf8")
    expect(generated).not.toContain("({ default })")
    expect(generated).toContain("({ default: vitehubConsoleOperations0 }) => ({ default: vitehubConsoleOperations0 })")
  })

  it("deep-copies operation-view descriptors in installConsoleDefinitions without mutating installed state", () => {
    const source: ConsoleContributedSection = {
      description: "Reports",
      icon: "i-lucide-file",
      id: "reports",
      label: "Reports",
      view: {
        actions: [{ input: { id: "id" }, label: "Retry", operation: "reports.retry", when: { status: ["fail"] } }],
        columns: [
          { format: "status", key: "status", label: "Status", tones: { fail: "error", ok: "success" } },
          { format: "switch", key: "enabled", label: "Enabled", switch: { input: { id: "id" }, operation: "reports.toggle" } },
        ],
        detail: {
          kind: "spec",
          operation: "reports.get",
          spec: {
            elements: {
              item: { props: { label: "ID", nested: { list: [1, 2] }, value: { $state: "/id" } }, repeat: { key: "id", statePath: "/items" }, type: "KeyValue" },
              main: { children: ["item"], props: {}, type: "Stack" },
            },
            root: "main",
          },
          version: 1,
        },
        filters: [{ id: "active", input: { tags: ["prod"] }, label: "Active" }],
        kind: "operation-view",
        link: { label: "Open", template: "/reports/{id}", when: { equals: "ok", path: "status" } },
        notice: "Reports",
        operation: "reports.list",
        pagination: { cursor: { cursor: "next" }, limit: 50 },
      },
    }

    installConsoleDefinitions("/app", {}, [source])

    if (source.view.kind !== "operation-view") throw new Error("Expected operation-view")
    ;(source.view.columns[0]!.tones as Record<string, string>).ok = "warning"
    ;(source.view.columns[1]!.switch!.input as Record<string, string>).id = "mutated"
    ;(source.view.actions![0]!.when!.status as string[]).push("mutated")
    ;(source.view.filters![0]!.input.tags as string[]).push("mutated")
    if (source.view.detail?.kind === "spec") {
      source.view.detail.spec.elements.main!.children!.push("mutated")
      ;(source.view.detail.spec.elements.item!.props.nested as { list: number[] }).list.push(999)
    }
    source.view.link!.when!.equals = "mutated"
    ;(source.view.pagination!.cursor as Record<string, string>).cursor = "mutated"

    const installed = getConsoleDefinitions().sections[0]
    expect(installed?.view).toEqual({
      actions: [{ input: { id: "id" }, label: "Retry", operation: "reports.retry", when: { status: ["fail"] } }],
      columns: [
        { format: "status", key: "status", label: "Status", tones: { fail: "error", ok: "success" } },
        { format: "switch", key: "enabled", label: "Enabled", switch: { input: { id: "id" }, operation: "reports.toggle" } },
      ],
      detail: {
        kind: "spec",
        operation: "reports.get",
        spec: {
          elements: {
            item: { props: { label: "ID", nested: { list: [1, 2] }, value: { $state: "/id" } }, repeat: { key: "id", statePath: "/items" }, type: "KeyValue" },
            main: { children: ["item"], props: {}, type: "Stack" },
          },
          root: "main",
        },
        version: 1,
      },
      filters: [{ id: "active", input: { tags: ["prod"] }, label: "Active" }],
      kind: "operation-view",
      link: { label: "Open", template: "/reports/{id}", when: { equals: "ok", path: "status" } },
      notice: "Reports",
      operation: "reports.list",
      pagination: { cursor: { cursor: "next" }, limit: 50 },
    })
  })
})

import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { Diagnostic } from "nostics"
import { afterEach, describe, expect, it } from "vitest"

import { agentDiagnostics } from "../src/agent-diagnostics.ts"
import { getLoadedPlugins, setLoadedPlugins } from "../src/internal/plugin-state.ts"
import { getLoadedPlugins as getLoadedPluginsFromLoader, setLoadedPlugins as setLoadedPluginsFromLoader } from "../src/internal/plugin-loader.ts"
import { installAgentInvocations as installAgentInvocationsDirect } from "../src/invocations/install.ts"
import { installAgentInvocationsOverride, resolveDefaultAgentInvocations, resolveFallbackAgentInvocations } from "../src/invocations/app.ts"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "../src/invocations.ts"
import { defineDiagnostics, mergeDiagnostics } from "../src/lazy-diagnostics.ts"
import { agentDiagnostics as runtimeDiagnostics } from "../src/runtime-diagnostics.ts"
import { stateDiagnostics } from "../src/state-diagnostics.ts"
import { hubAgent } from "../src/vite.ts"

afterEach(() => {
  installAgentInvocationsDirect({})
  installAgentInvocationsOverride(undefined)
})

describe("lazy diagnostics Proxy parity", () => {
  it("preserves nostics handle identity, guards, reporters, and enumeration semantics", () => {
    const reported: string[] = []
    const registry = defineDiagnostics({
      docsBase: "https://example.com/docs",
      reporters: [(diagnostic: Diagnostic<unknown>) => { reported.push(diagnostic.code) }],
      codes: {
        DEMO_ONE: { why: "First failure.", fix: "Fix one." },
        DEMO_TWO: {
          why: ({ target }: { target: string }) => `Failed on ${target}.`,
          fix: ({ target }: { target: string }) => `Repair ${target}.`,
          docs: false,
          data: ({ target }: { target: string }) => ({ target }),
        },
      },
    })

    expect("is" in registry).toBe(true)
    expect("DEMO_ONE" in registry).toBe(true)
    expect("DEMO_MISSING" in registry).toBe(false)
    expect(Object.hasOwn(registry, "is")).toBe(true)
    expect(Object.hasOwn(registry, "DEMO_ONE")).toBe(true)
    expect(Object.hasOwn(registry, "toString")).toBe(false)
    expect(Object.getOwnPropertyDescriptor(registry, "is")?.enumerable).toBe(false)
    expect(Object.getOwnPropertyDescriptor(registry, "DEMO_ONE")?.enumerable).toBe(true)
    expect(Object.keys(registry)).toEqual(["DEMO_ONE", "DEMO_TWO"])
    expect(Object.keys({ ...registry })).toEqual(["DEMO_ONE", "DEMO_TWO"])
    expect(registry.DEMO_ONE).toBe(registry.DEMO_ONE)

    const first = registry.DEMO_ONE()
    const second = registry.DEMO_TWO({ target: "cache" })
    expect(first).toBeInstanceOf(Diagnostic)
    expect(first.code).toBe("DEMO_ONE")
    expect(first.docs).toBe("https://example.com/docs/demo_one")
    expect(first.fix).toBe("Fix one.")
    expect(second.message).toBe("Failed on cache.")
    expect(second.fix).toBe("Repair cache.")
    expect(second.docs).toBeUndefined()
    expect(second.data).toEqual({ target: "cache" })
    expect(reported).toEqual(["DEMO_ONE", "DEMO_TWO"])

    expect(registry.is(first)).toBe(true)
    expect(registry.is(second)).toBe(true)
    expect(registry.DEMO_ONE.is(first)).toBe(true)
    expect(registry.DEMO_ONE.is(second)).toBe(false)
    expect(registry.is(new Diagnostic({ code: "DEMO_ONE", why: "Forged." }))).toBe(false)
    expect(registry.is(new Error("Plain."))).toBe(false)
  })

  it("merges sub-registries lazily while preserving handle references and guards", () => {
    const left = defineDiagnostics({
      docsBase: "https://example.com/left",
      codes: { LEFT_ONLY: { why: "Left.", fix: "Fix left." } },
    })
    const right = defineDiagnostics({
      docsBase: "https://example.com/right",
      codes: { RIGHT_ONLY: { why: "Right.", fix: "Fix right." } },
    })
    const merged = mergeDiagnostics(left, right)

    expect(Object.keys(merged)).toEqual(["LEFT_ONLY", "RIGHT_ONLY"])
    expect("LEFT_ONLY" in merged).toBe(true)
    expect("RIGHT_ONLY" in merged).toBe(true)
    expect("UNKNOWN" in merged).toBe(false)
    expect(Object.hasOwn(merged, "toString")).toBe(false)
    expect(merged.LEFT_ONLY).toBe(left.LEFT_ONLY)
    expect(merged.RIGHT_ONLY).toBe(right.RIGHT_ONLY)

    const leftErr = left.LEFT_ONLY()
    const rightErr = right.RIGHT_ONLY()
    expect(merged.is(leftErr)).toBe(true)
    expect(merged.is(rightErr)).toBe(true)
    expect(merged.is(new Diagnostic({ code: "LEFT_ONLY", why: "Forged." }))).toBe(false)

    expect(agentDiagnostics.AGENT_INVOCATION_CLAIM_CONFLICT).toBe(runtimeDiagnostics.AGENT_INVOCATION_CLAIM_CONFLICT)
    expect(agentDiagnostics.AGENT_R0582).toBe(stateDiagnostics.AGENT_R0582)
    expect(agentDiagnostics.is(stateDiagnostics.AGENT_R0582({ message: "Bad entry" }))).toBe(true)
  })
})

describe("decoupled installAgentInvocations", () => {
  it("stores options lazily and materializes on first resolution with deduplication", () => {
    installAgentInvocationsDirect({ default: "memory" })
    const first = resolveDefaultAgentInvocations()
    expect(first).toBeDefined()
    expect(resolveDefaultAgentInvocations()).toBe(first)

    installAgentInvocationsDirect({ default: "memory" })
    expect(resolveDefaultAgentInvocations()).toBe(first)

    const overrideJournal = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    installAgentInvocationsOverride(() => overrideJournal)
    expect(resolveFallbackAgentInvocations()).toBe(overrideJournal)

    installAgentInvocationsOverride(undefined)
    expect(resolveFallbackAgentInvocations()).toBe(first)

    installAgentInvocationsDirect({ default: {} })
    expect(() => resolveDefaultAgentInvocations()).toThrow(expect.objectContaining({ code: "AGENT_R1031" }))

    installAgentInvocationsDirect({ default: false })
    expect(resolveDefaultAgentInvocations()).toBeUndefined()
  })
})

describe("empty workspaceEntries generation", () => {
  it("omits setAgentWorkspaceDefinitions and server/workspace import when no Agent declares a workspace", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-agent-empty-ws-"))
    try {
      await mkdir(join(root, "server", "agents", "support"), { recursive: true })
      await writeFile(
        join(root, "server", "agents", "support", "agent.ts"),
        `import { defineAgent } from "@vite-hub/agent"\nexport default defineAgent({ async run() { return "ok" } })\n`,
        "utf8",
      )
      const plugin = hubAgent({ runtime: "deno" })
      const hook = typeof plugin.configResolved === "function" ? plugin.configResolved : plugin.configResolved?.handler
      await hook?.call({} as never, { command: "build", mode: "production", plugins: [], root } as never)

      const generated = await readFile(join(root, ".vitehub/agent/deno-server.ts"), "utf8")
      expect(generated).not.toContain("setAgentWorkspaceDefinitions")
      expect(generated).not.toContain("server/workspace")
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })
})

describe("plugin-state split", () => {
  it("shares the loaded-plugins WeakMap between plugin-state and plugin-loader", () => {
    expect(getLoadedPlugins).toBe(getLoadedPluginsFromLoader)
    expect(setLoadedPlugins).toBe(setLoadedPluginsFromLoader)
    const context = {}
    const sentinel = [{ key: "demo" }] as never
    setLoadedPlugins(context, sentinel)
    expect(getLoadedPlugins(context)).toBe(sentinel)
  })
})

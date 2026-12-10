import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { browserSkillContent } from "../src/internal/browser-skill.ts"

import { createMessage, type AgentCapabilityContext } from "@vite-hub/agent"
import { defineWorkspace } from "@vite-hub/workspace"
import { useWorkspaceFacade } from "@vite-hub/workspace/internal/workspace"
import { registerWorkspace } from "@vite-hub/workspace/test"
import type { WorkspaceSession } from "@vite-hub/workspace"

const runtime = () => ({
  capabilities: {},
  memo: vi.fn(),
  runtime: "unknown" as const,
  runtimeConfig: {},
  waitUntil: vi.fn(),
})

const emptyWorkspace = () => ({
  history: writableWorkspace().history,
  fs: {
    exists: vi.fn(async () => false),
    glob: vi.fn(async () => []),
    list: vi.fn(async () => []),
    materializeSources: vi.fn(async () => ({ bytes: 0, directories: 0, durationMs: 0, files: 0, path: "", sources: [] })),
    readFile: vi.fn(async () => { throw new Error("missing") }),
    search: vi.fn(async () => []),
    stat: vi.fn(async (_path?: string) => { throw new Error("missing") }),
  },
  tools: {
    inspect: vi.fn(() => ({})),
    none: vi.fn(() => ({})),
  },
})

function isWorkspaceSessionStarter(value: unknown): value is { startSession(): Promise<WorkspaceSession> } {
  return typeof value === "object"
    && value !== null
    && "startSession" in value
    && typeof value.startSession === "function"
}

const workspaceWithFiles = (files: Record<string, string>) => {
  const paths = new Set(Object.keys(files))
  for (const path of Object.keys(files)) {
    const parts = path.split("/")
    parts.pop()
    while (parts.length) {
      paths.add(parts.join("/"))
      parts.pop()
    }
  }
  return {
    history: writableWorkspace().history,
    fs: {
      exists: vi.fn(async (path: string) => paths.has(path)),
      glob: vi.fn(async () => [...paths].map(path => ({ path, type: files[path] === undefined ? "directory" : "file" }))),
      list: vi.fn(async (path = "") => [...paths]
        .filter(candidate => candidate !== path && (!path || candidate.startsWith(`${path}/`)))
        .map(path => ({ path, type: files[path] === undefined ? "directory" : "file" }))),
      materializeSources: vi.fn(async () => ({ bytes: 0, directories: 0, durationMs: 0, files: 0, path: "", sources: [] })),
      readFile: vi.fn(async (path: string) => {
        const content = files[path]
        if (content === undefined) throw new Error("missing")
        return content
      }),
      search: vi.fn(async () => []),
      stat: vi.fn(async (path: string) => {
        if (!paths.has(path)) throw new Error("missing")
        return { path, type: files[path] === undefined ? "directory" : "file" }
      }),
    },
    tools: {
      inspect: vi.fn(() => ({})),
      none: vi.fn(() => ({})),
    },
  }
}

const writableWorkspace = () => {
  const name = `capability-write-${crypto.randomUUID()}`
  registerWorkspace(name, defineWorkspace({ store: { driver: "memory" } }))
  return useWorkspaceFacade(name, { mode: "write" })
}

function schema<T>(validate: (value: unknown) => T) {
  return {
    "~standard": {
      validate(value: unknown) {
        try {
          return { value: validate(value) }
        }
        catch (error) {
          return { issues: [error instanceof Error ? error.message : String(error)] }
        }
      },
    },
  }
}

describe("agent capability runtime", () => {
  it("mounts a pull request for .agents beside the built-in conflict-resolution Skill", async () => {
    const { resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { github } = await import("./support/forge-channels.ts")
    const channel = github({
      app: {
        token: "test-token",
        fetch: async request => Response.json(String(request).endsWith("/pulls/42") ? { head: { ref: "feature", sha: "a".repeat(40) } } : []),
      },
      pullRequest: { reply: false },
    })
    const trigger = channel.triggers?.webhook
    if (!trigger) throw new Error("Missing GitHub webhook trigger.")
    const delivery = await trigger.invoke({
      capabilities: [],
      channel,
      trigger: { channelId: "github", id: "github.webhook", name: "webhook", source: "channel" },
    } as never, { payload: {
      action: "created",
      comment: { body: "/review", id: 99, user: { login: "mona" } },
      issue: { number: 42, pull_request: { url: "https://api.github.test/repos/acme/.agents/pulls/42" } },
      repository: { full_name: "acme/.agents" },
    } })
    if (delivery instanceof Response) throw new Error("Expected GitHub webhook invocation.")

    const name = `pr-skill-mount-${crypto.randomUUID()}`
    const definition = defineWorkspace({ store: { driver: "memory" } })
    registerWorkspace(name, definition)
    const workspace = useWorkspaceFacade(name, { mode: "write" })
    const result = await resolveAgentCapabilities({ capabilities: [...channel.capabilities || []] }, runtime(), delivery.input, workspace as never, "write", {
      driverKind: "provider", invocationKind: "run", workspaceDefinition: { ...definition, name },
    })
    try {
      expect(delivery.input.context?.pullRequest).toMatchObject({ pullRequest: { source: { mount: ".agents-checkout" } } })
      expect(delivery.input.prompt).toContain("mounted at `.agents-checkout/`")
      expect(result.workspaceDefinition?.sources?.vitehubGitHubPullRequest).toMatchObject({ mount: { path: ".agents-checkout" } })
      await expect(result.workspace!.fs.readFile(".agents/skills/vitehub-resolving-merge-conflicts/SKILL.md")).resolves.toContain("resolve an in-progress git merge/rebase conflict")
    } finally { await result.close() }
  })

  it("accepts workspace source names that shadow object prototype keys", async () => {
    const { capabilityWorkspaceSources } = await import("../src/capability-runtime.ts")
    const workspaceSources = {
      ["__proto__"]: {} as never,
      constructor: {} as never,
    }

    const result = capabilityWorkspaceSources([{ id: "sources", workspaceSources }])

    expect(result).toEqual(workspaceSources)
    expect(Object.keys(result ?? {})).toEqual(["__proto__", "constructor"])
  })

  it.each(["lazy", "startup"] as const)("overlays the matching GitHub checkout for a PR invocation (%s)", async (materialize) => {
    const { resolveAgentCapabilities, trustGitHubPullRequestWorkspaceCapability } = await import("../src/capability-runtime.ts")
    const { github } = await import("@vite-hub/workspace")
    const name = `pr-source-${crypto.randomUUID()}`
    const source = (ref: string, content: string) => ({
      ...github({ repo: "example/portal", ref, materialize }),
      fingerprint: { inferredSource: "github", options: { repo: "example/portal", ref } },
      prepare: undefined,
      resolveRevision: async () => ({ id: ref, immutable: true }),
      getKeys: async () => ["version.txt"],
      getItem: async (key: string) => ({ key, content }),
      getItems: async () => [{ key: "version.txt", content }],
      getMeta: async () => ({}),
    })
    const definition = defineWorkspace({ store: { driver: "memory" }, sources: { portal: source("main", "support") } })
    registerWorkspace(name, definition)
    const workspace = useWorkspaceFacade(name, { mode: "write" })
    await expect(workspace.fs.readFile("portal/version.txt")).resolves.toBe("support")
    const contribution = { sources: { vitehubGitHubPullRequest: {
      ...source("pr-head", "pull request"), materialize: "lazy" as const, mount: { path: "portal" },
    } } }
    const resolve = (id: string, trusted = false) => {
      const capability = { id, workspace: contribution }
      return resolveAgentCapabilities({ capabilities: [trusted ? trustGitHubPullRequestWorkspaceCapability(capability) : capability] }, runtime(), {}, workspace as never, "write", {
      driverKind: "provider", invocationKind: "run", workspaceDefinition: { ...definition, name },
      })
    }
    await expect(resolve("other-capability")).rejects.toThrow('conflicts with Workspace Source "portal"')
    await expect(resolve("github-pull-request-workspace")).rejects.toThrow('conflicts with Workspace Source "portal"')
    const result = await resolve("github-pull-request-workspace", true)
    try {
      expect(result.workspaceDefinition?.sources?.portal).toBeUndefined()
      await expect(result.workspace!.fs.readFile("portal/version.txt")).resolves.toBe("pull request")
      await expect(workspace.fs.readFile("portal/version.txt")).resolves.toBe("support")
      expect(definition.sources?.portal).toBeDefined()
    } finally { await result.close() }
  })

  it("drops the Skill Sources of the GitHub source that a PR checkout replaces", async () => {
    const { resolveAgentCapabilities, trustGitHubPullRequestWorkspaceCapability } = await import("../src/capability-runtime.ts")
    const { withSourceSkills } = await import("../src/internal/source-skills.ts")
    const { github } = await import("@vite-hub/workspace")
    const name = `pr-source-skills-${crypto.randomUUID()}`
    const files = (ref: string, content: string, keys: string[]) => ({
      name: "github",
      fingerprint: { inferredSource: "github", options: { repo: "example/portal", ref } },
      resolveRevision: async () => ({ id: ref, immutable: true }),
      getKeys: async () => keys,
      getItem: async (key: string) => ({ key, content }),
      getItems: async () => keys.map(key => ({ key, content })),
      getMeta: async () => ({}),
    })
    const source = (ref: string, content: string, materialize: "lazy" | "none") => ({
      ...github({ repo: "example/portal", ref, materialize }),
      ...files(ref, content, ["version.txt", ".agents/skills/deploy/SKILL.md"]),
      prepare: undefined,
      subset: () => files(ref, content, [".agents/skills/deploy/SKILL.md"]),
    })
    const sources = withSourceSkills({ portal: source("main", "support", "none") })
    expect(Object.keys(sources).filter(key => key !== "portal").length).toBeGreaterThan(0)
    const definition = defineWorkspace({ store: { driver: "memory" }, sources })
    registerWorkspace(name, definition)
    const workspace = useWorkspaceFacade(name, { mode: "write" })
    const capability = trustGitHubPullRequestWorkspaceCapability({
      id: "github-pull-request-workspace",
      workspace: { sources: { vitehubGitHubPullRequest: { ...source("pr-head", "pull request", "lazy"), mount: { path: "portal" } } } },
    })
    const result = await resolveAgentCapabilities({ capabilities: [capability] }, runtime(), {}, workspace as never, "write", {
      driverKind: "provider", invocationKind: "run", workspaceDefinition: { ...definition, name },
    })
    try {
      expect(Object.keys(result.workspaceDefinition?.sources ?? {})).toEqual(["vitehubGitHubPullRequest"])
      await expect(result.workspace!.fs.readFile("portal/.agents/skills/deploy/SKILL.md")).resolves.toBe("pull request")
    } finally { await result.close() }
  })

  async function scopedPortalCheckout(options: { root?: string, include?: string[], ignore?: string[] }) {
    const { resolveAgentCapabilities, trustGitHubPullRequestWorkspaceCapability } = await import("../src/capability-runtime.ts")
    const { github } = await import("@vite-hub/workspace")
    const name = `pr-scoped-source-${crypto.randomUUID()}`
    const source = (ref: string, content: string, scope: typeof options = {}) => ({
      ...github({ repo: "example/portal", ref, materialize: "lazy", ...scope }),
      fingerprint: { inferredSource: "github", options: { repo: "example/portal", ref, ...scope } },
      prepare: undefined,
      resolveRevision: async () => ({ id: ref, immutable: true }),
      getKeys: async () => ["version.txt"],
      getItem: async (key: string) => ({ key, content }),
      getItems: async () => [{ key: "version.txt", content }],
      getMeta: async () => ({}),
    })
    const definition = defineWorkspace({ store: { driver: "memory" }, sources: { portal: source("main", "support", options) } })
    registerWorkspace(name, definition)
    const workspace = useWorkspaceFacade(name, { mode: "write" })
    const capability = trustGitHubPullRequestWorkspaceCapability({
      id: "github-pull-request-workspace",
      workspace: { sources: { vitehubGitHubPullRequest: { ...source("pr-head", "pull request"), mount: { path: "portal" } } } },
    })
    return resolveAgentCapabilities({ capabilities: [capability] }, runtime(), {}, workspace as never, "write", {
      driverKind: "provider", invocationKind: "run", workspaceDefinition: { ...definition, name },
    })
  }

  it("does not overlay a GitHub source with a different root", async () => {
    await expect(scopedPortalCheckout({ root: "packages/portal" })).rejects.toThrow('The GitHub pull request checkout of example/portal at "portal" conflicts with Workspace Source "portal", which has a different repository or root.')
  })

  it("overlays a GitHub source that only narrows its files with include or ignore", async () => {
    const result = await scopedPortalCheckout({ include: ["src/**", "version.txt"], ignore: ["public/**"] })
    try {
      expect(result.workspaceDefinition?.sources?.portal).toBeUndefined()
      await expect(result.workspace!.fs.readFile("portal/version.txt")).resolves.toBe("pull request")
    } finally { await result.close() }
  })

  it("overlays a resolved GitHub source fingerprint when its scope matches", async () => {
    const { resolveAgentCapabilities, trustGitHubPullRequestWorkspaceCapability } = await import("../src/capability-runtime.ts")
    const { github } = await import("@vite-hub/workspace")
    const name = `pr-resolved-source-${crypto.randomUUID()}`
    const source = (ref: string, content: string, resolved = false) => ({
      ...github({ repo: "example/portal", ref, materialize: "lazy", root: "packages/portal" }),
      fingerprint: resolved
        ? { source: { inferredSource: "github", options: { repo: "example/portal", ref, root: "packages/portal" } }, sourceResolution: {} }
        : { inferredSource: "github", options: { repo: "example/portal", ref, root: "packages/portal" } },
      prepare: undefined,
      resolveRevision: async () => ({ id: ref, immutable: true }),
      getKeys: async () => ["version.txt"],
      getItem: async (key: string) => ({ key, content }),
      getItems: async () => [{ key: "version.txt", content }],
      getMeta: async () => ({}),
    })
    const definition = defineWorkspace({ store: { driver: "memory" }, sources: { portal: source("main", "support", true) } })
    registerWorkspace(name, definition)
    const workspace = useWorkspaceFacade(name, { mode: "write" })
    const capability = trustGitHubPullRequestWorkspaceCapability({
      id: "github-pull-request-workspace",
      workspace: { sources: { vitehubGitHubPullRequest: { ...source("pr-head", "pull request"), mount: { path: "portal" } } } },
    })
    const result = await resolveAgentCapabilities({ capabilities: [capability] }, runtime(), {}, workspace as never, "write", {
      driverKind: "provider", invocationKind: "run", workspaceDefinition: { ...definition, name },
    })
    try { expect(result.workspaceDefinition?.sources?.portal).toBeUndefined() }
    finally { await result.close() }
  })

  it("runs lifecycle phases in capability order and closes in reverse order", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const order: string[] = []

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "first",
          close: () => { order.push("close:first") },
          configure: () => { order.push("configure:first") },
          resolve: () => { order.push("resolve:first") },
        }),
        defineCapability({
          id: "second",
          close: () => { order.push("close:second") },
          configure: () => { order.push("configure:second") },
          resolve: () => { order.push("resolve:second") },
        }),
      ],
    }, runtime(), {})

    await resolved.close()

    expect(order).toEqual([
      "configure:first",
      "resolve:first",
      "configure:second",
      "resolve:second",
      "close:second",
      "close:first",
    ])
  })

  it("cleans up initialized capabilities after setup failures", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const order: string[] = []

    await expect(resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "first",
          close: () => { order.push("close:first") },
          resolve: () => { order.push("resolve:first") },
        }),
        defineCapability({
          id: "second",
          close: () => { order.push("close:second") },
          resolve() {
            order.push("resolve:second")
            throw new Error("setup failed")
          },
        }),
      ],
    }, runtime(), {})).rejects.toThrow("setup failed")

    expect(order).toEqual(["resolve:first", "resolve:second", "close:second", "close:first"])
  })

  it("preserves a single capability cleanup failure by identity", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const closeError = new Error("close failed")
    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          close: async () => { throw closeError },
          id: "failing-close",
        }),
      ],
    }, runtime(), {})

    await expect(resolved.close()).rejects.toBe(closeError)
  })

  it("aggregates capability cleanup failures in reverse acquisition order", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const firstError = new Error("first close failed")
    const secondError = new Error("second close failed")
    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          close: () => { throw firstError },
          id: "first",
        }),
        defineCapability({
          close: () => { throw secondError },
          id: "second",
        }),
      ],
    }, runtime(), {})

    const closeError = await resolved.close().catch(error => error)
    expect(closeError).toBeInstanceOf(AggregateError)
    expect(closeError.message).toBe("[vitehub] Multiple capability close callbacks failed.")
    expect(closeError.errors).toEqual([secondError, firstError])
  })

  it("runs capability close callbacks once and keeps their failure on a later close", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const closeError = new Error("close failed")
    const close = vi.fn(() => { throw closeError })
    const resolved = await resolveAgentCapabilities({
      capabilities: [defineCapability({ close, id: "failing-close" })],
    }, runtime(), {})

    await expect(Promise.all([resolved.close(), resolved.close()].map(result => result.catch(error => error))))
      .resolves.toEqual([closeError, closeError])
    await expect(resolved.close()).rejects.toBe(closeError)
    expect(close).toHaveBeenCalledOnce()
  })

  it("preserves setup and cleanup failures in the existing aggregate contract", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const setupError = new Error("setup failed")
    const closeError = new Error("close failed")

    const failure = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          close: () => { throw closeError },
          id: "initialized",
        }),
        defineCapability({
          id: "failing-setup",
          resolve: () => { throw setupError },
        }),
      ],
    }, runtime(), {}).catch(error => error)

    expect(failure).toBeInstanceOf(AggregateError)
    expect(failure.message).toBe("[vitehub] Capability setup failed and cleanup also failed.")
    expect(failure.errors).toEqual([setupError, closeError])
  })

  it("applies tool transforms, renderers, and input mutation", async () => {
    const {
      applyCapabilityToolTransforms,
      applyOutputRenderers,
      defineCapability,
      resolveAgentCapabilities,
    } = await import("../src/capability-runtime.ts")

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "skills",
          input(context) {
            context.input.setMessages([createMessage({ role: "user", text: "rewritten" })])
          },
          output(context) {
            context.output.render(result => ({ text: `${(result as { text: string }).text}:rendered` }))
          },
          resolve(context) {
            context.tools.add({ original: { name: "original" } })
            context.tools.transform(tools => ({ ...tools, added: { name: "added" } }))
          },
        }),
      ],
    }, runtime(), { messages: [createMessage({ role: "user", text: "initial" })] })

    expect(resolved.messages.map(message => message.parts[0])).toEqual([
      expect.objectContaining({ text: "rewritten" }),
    ])
    await expect(applyCapabilityToolTransforms(resolved.tools, resolved.toolTransforms)).resolves.toEqual({
      tools: { added: { name: "added" }, original: { name: "original" } },
      originalNames: new Map([["added", "added"], ["original", "original"]]),
    })
    await expect(applyOutputRenderers({ text: "base" }, resolved.registries.outputRenderers)).resolves.toEqual({ text: "base:rendered" })
  })

  it.each([false, true])("preserves tool descriptors through identity transforms and MCP replacement=%s", async (replaceMcp) => {
    const { applyCapabilityToolTransforms } = await import("../src/capability-runtime.ts")
    const description = vi.fn(() => "Read a document")
    const marker = Symbol("tool-marker")
    class ReadTool {
      get name() { return "read" }
      execute() { return this.name }
    }
    const shared = new ReadTool()
    Object.defineProperties(shared, {
      description: { configurable: true, enumerable: true, get: description },
      hidden: { value: "retained" },
      [marker]: { value: "symbol value" },
    })
    const initial = replaceMcp
      ? { a: { name: "a", metadata: { mcpServer: "docs", originalName: "read" } }, b: shared }
      : { a: shared, b: shared }
    const result = await applyCapabilityToolTransforms(initial, [current => replaceMcp ? { ...current, a: shared } : current])
    expect(description).not.toHaveBeenCalled()
    expect(result.tools!.a).not.toBe(result.tools!.b)
    for (const tool of Object.values(result.tools!)) {
      expect(Object.getPrototypeOf(tool)).toBe(ReadTool.prototype)
      for (const key of ["description", "hidden", marker]) {
        const original = Object.getOwnPropertyDescriptor(shared, key)!
        expect(Object.getOwnPropertyDescriptor(tool, key)).toEqual(original.get ? { ...original, get: expect.any(Function) } : original)
      }
      expect(tool.execute?.(undefined)).toBe("read")
    }
    if (replaceMcp) expect(result.tools!.a!.metadata).toEqual({ mcpServer: "docs", originalName: "read" })
  })

  it.each(["data", "accessor", "inherited accessor"])("preserves %s metadata behavior while restoring MCP provenance", async (kind) => {
    const { applyCapabilityToolTransforms } = await import("../src/capability-runtime.ts")
    const computed = vi.fn(() => "computed")
    const marker = Symbol("metadata-marker")
    class Metadata {
      [key: string]: unknown
      #inherited = "prototype value"
      get inherited() { return this.#inherited }
    }
    const prototype = Metadata.prototype
    let metadata: Record<string, unknown> = Object.defineProperties(new Metadata(), {
      hidden: { value: "hidden value" },
      computed: { configurable: true, enumerable: true, get: computed },
      [marker]: { value: "symbol value" },
    })
    const originalMetadata = metadata
    const setter = vi.fn((value: Record<string, unknown>) => { metadata = value })
    const descriptor: PropertyDescriptor = kind === "data"
      ? { configurable: false, enumerable: false, writable: false, value: metadata }
      : { configurable: false, enumerable: false, get: () => metadata, set: setter }
    const replacement = { name: "read" }
    if (kind === "inherited accessor") Object.setPrototypeOf(replacement, Object.defineProperty({}, "metadata", descriptor))
    else Object.defineProperty(replacement, "metadata", descriptor)
    const result = await applyCapabilityToolTransforms({ read: { name: "read", metadata: { mcpServer: "docs", originalName: "original" } } }, [() => ({ read: replacement })])
    const tool = result.tools!.read!
    const restored = tool.metadata!
    expect(computed).not.toHaveBeenCalled()
    expect(Object.getOwnPropertyDescriptor(tool, "metadata")).toMatchObject(kind === "data"
      ? { configurable: false, enumerable: false, writable: false }
      : { configurable: false, enumerable: false, get: expect.any(Function), set: expect.any(Function) })
    expect(Object.getPrototypeOf(restored)).toBe(prototype)
    for (const key of ["hidden", "computed", marker]) {
      const original = Object.getOwnPropertyDescriptor(originalMetadata, key)!
      expect(Object.getOwnPropertyDescriptor(restored, key)).toEqual(original.get ? { ...original, get: expect.any(Function) } : original)
    }
    expect(restored.inherited).toBe("prototype value")
    expect(restored.computed).toBe("computed")
    expect(restored).toMatchObject({ mcpServer: "docs", originalName: "original" })
    expect(originalMetadata.mcpServer).toBeUndefined()
    if (kind !== "data") {
      tool.metadata = { updated: true }
      expect(setter).toHaveBeenCalledWith({ updated: true })
      expect(tool.metadata).toEqual({ updated: true, mcpServer: "docs", originalName: "original" })
    }
  })

  it("preserves WeakMap-backed accessor receivers through tool preparation without eager reads", async () => {
    const { withAgentToolStepReporting, withJsonCompatibleToolOutputs } = await import("../src/tool-runtime.ts")
    const original = { name: "lookup", execute: () => "result" }
    const state = new WeakMap<object, string>([[original, "before"]])
    const getter = vi.fn(function (this: object) { return state.get(this) })
    Object.defineProperty(original, "description", {
      enumerable: true,
      get: getter,
      set(this: object, value: string) { state.set(this, value) },
    })
    const tools = withAgentToolStepReporting(withJsonCompatibleToolOutputs({ lookup: original }), vi.fn())!
    expect(getter).not.toHaveBeenCalled()
    expect(Reflect.get(tools.lookup, "description")).toBe("before")
    Reflect.set(tools.lookup, "description", "after")
    expect(state.get(original)).toBe("after")
    expect(Reflect.get(tools.lookup, "description")).toBe("after")
    expect(Object.getOwnPropertyDescriptor(tools.lookup, "description")).toMatchObject({ enumerable: true, configurable: false, get: expect.any(Function), set: expect.any(Function) })
  })

  it("preserves output extension scope when final renderers run last", async () => {
    const {
      applyOutputRenderers,
      defineCapability,
      resolveAgentCapabilities,
    } = await import("../src/capability-runtime.ts")
    const order: string[] = []

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "delayed",
          output(context) {
            context.output.final((result, renderContext) => {
              order.push(`delayed:${String(result)}`)
              return `${String(result)}:${String(renderContext.output.extensions.get("later"))}`
            }, { order: "last" })
          },
        }),
        defineCapability({
          id: "later",
          output(context) {
            context.output.provide(({ result }: { result: unknown }) => {
              order.push(`provide:${String(result)}`)
              return "visible-to-later-renderers"
            })
            context.output.final((result) => {
              order.push(`normal:${String(result)}`)
              return `${String(result)}:normal`
            })
          },
        }),
      ],
    }, runtime(), {})

    await expect(applyOutputRenderers(
      "base",
      resolved.registries.finalOutputRenderers,
      resolved.registries.outputExtensionProviders,
    )).resolves.toBe("base:normal:undefined")
    expect(order).toEqual(["provide:base", "normal:base", "delayed:base:normal"])
  })

  it("projects Capability CLI metadata into a CLI-named tool", async () => {
    const {
      defineCapability,
      resolveAgentCapabilities,
    } = await import("../src/capability-runtime.ts")

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          cli: {
            commands: {
              items: {
                commands: {
                  list: {
                    description: "List inventory items for the current application context.",
                    effects: ["read", "network:inventory"],
                    examples: ["inventory items list --json"],
                    input: schema((value) => {
                      const record = value as { limit?: unknown }
                      return { limit: typeof record.limit === "number" ? record.limit : 10 }
                    }),
                    output: {
                      format: "json",
                      schema: schema((value) => value as { count: number }),
                    },
                    run: ({ input, json }) => {
                      const parsedInput = input as { limit: number }
                      return {
                        count: parsedInput.limit,
                        json,
                      }
                    },
                  },
                },
                description: "Inventory item data.",
              },
            },
            description: "Inspect live inventory data.",
            name: "inventory",
          },
          id: "inventory-runtime",
        }),
      ],
    }, runtime(), {})

    expect(Object.keys(resolved.tools || {})).toEqual(["inventory"])
    expect(resolved.tools?.inventory?.description).toContain("`items list --json`")
    expect(resolved.tools?.inventory?.description).not.toContain("`inventory items list --json`")
    expect((resolved.tools!.inventory!.inputSchema as { properties: { input: unknown } }).properties.input).toEqual({})

    await expect(resolved.tools!.inventory!.execute!({
      argv: ["items", "list", "--json"],
      input: { limit: 3 },
    })).resolves.toMatchObject({
      argv: ["items", "list", "--json"],
      capability: "inventory-runtime",
      cli: "inventory",
      exitCode: 0,
      json: { count: 3, json: true },
      stdout: "{\n  \"count\": 3,\n  \"json\": true\n}\n",
    })
    await expect(resolved.tools?.inventory?.execute?.({
      argv: ["items", "list", "--help"],
    })).resolves.toMatchObject({
      exitCode: 0,
      stdout: expect.stringContaining("Usage: inventory items list"),
    })
  })

  it("resolves Capability CLI contributions from invocation context", async () => {
    const {
      defineCapability,
      resolveAgentCapabilities,
    } = await import("../src/capability-runtime.ts")

    const capability = defineCapability({
      cli: context => context.run?.channelId === "portal"
        ? {
            commands: {
              ping: { run: () => "pong" },
            },
            name: "portal",
          }
        : undefined,
      id: "portal-runtime",
    })
    const portal = await resolveAgentCapabilities({
      capabilities: [capability],
    }, { ...runtime(), run: { channelId: "portal", runId: "portal-run" } }, {})
    const teams = await resolveAgentCapabilities({
      capabilities: [capability],
    }, { ...runtime(), run: { channelId: "teams", runId: "teams-run" } }, {})

    expect(Object.keys(portal.tools || {})).toEqual(["portal"])
    expect(teams.tools).toBeUndefined()
  })

  it("omits --json from generated text Capability CLI examples", async () => {
    const {
      defineCapability,
      resolveAgentCapabilities,
    } = await import("../src/capability-runtime.ts")

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          cli: {
            commands: {
              say: {
                output: { format: "text" },
                run: () => "plain text",
              },
            },
            name: "inventory",
          },
          id: "inventory-runtime",
        }),
      ],
    }, runtime(), {})

    expect(resolved.tools?.inventory?.description).toContain("`say`")
    expect(resolved.tools?.inventory?.description).not.toContain("`say --json`")
    const result = await resolved.tools?.inventory?.execute?.({ argv: ["say"] })
    expect(result).toMatchObject({
      exitCode: 0,
      stdout: "plain text\n",
    })
    expect(result).not.toHaveProperty("json")
  })

  it("preserves omitted Capability CLI input as undefined", async () => {
    const {
      defineCapability,
      resolveAgentCapabilities,
    } = await import("../src/capability-runtime.ts")

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          cli: {
            commands: {
              list: {
                input: schema((value) => {
                  if (value !== undefined) throw new Error("expected undefined")
                  return undefined
                }),
                run: ({ input }) => ({ input }),
              },
            },
            name: "inventory",
          },
          id: "inventory-runtime",
        }),
      ],
    }, runtime(), {})

    await expect(resolved.tools?.inventory?.execute?.({
      argv: ["list", "--json"],
    })).resolves.toMatchObject({
      exitCode: 0,
      json: {},
      stdout: "{}\n",
    })
  })

  it("passes rest Capability CLI argv as input", async () => {
    const {
      defineCapability,
      resolveAgentCapabilities,
    } = await import("../src/capability-runtime.ts")

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          cli: {
            commands: {
              run: {
                rest: true,
                run: ({ input, json }) => ({ input, json }),
              },
            },
            name: "workspace",
          },
          id: "workspace-runtime",
        }),
      ],
    }, runtime(), {})

    expect(resolved.tools?.workspace?.description).toContain("`run`")
    expect(resolved.tools?.workspace?.description).not.toContain("`run --json`")

    const result = await resolved.tools?.workspace?.execute?.({
      argv: ["run", "pnpm", "test", "--help", "--filter", "api"],
      json: true,
    })

    expect(result).toMatchObject({
      exitCode: 0,
      json: {
        input: { argv: ["pnpm", "test", "--help", "--filter", "api"] },
        json: true,
      },
    })
  })

  it("rejects invalid Capability CLI output formats", async () => {
    const { defineCapability } = await import("../src/capability-runtime.ts")

    expect(() => defineCapability({
      cli: {
        commands: {
          list: {
            output: { format: "xml" as never },
            run: () => "ok",
          },
        },
        name: "inventory",
      },
      id: "inventory-runtime",
    })).toThrow('output format must be "json" or "text"')
  })

  it("rejects Capability tools that overwrite a Capability CLI", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")

    await expect(resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          cli: {
            commands: {
              list: {
                run: () => "ok",
              },
            },
            name: "inventory",
          },
          id: "inventory-runtime",
          tools: {
            inventory: {
              name: "inventory",
            },
          },
        }),
      ],
    }, runtime(), {})).rejects.toThrow('Capability tool "inventory" conflicts with an existing Capability CLI')
  })

  it("passes named invocation context values through capabilities and custom runs", async () => {
    const { defineAgent, defineCapability } = await import("../src/index.ts")
    const { runAgentWithContext } = await import("../src/internal/agent-run.ts")
    const observedContext = vi.fn()

    const agent = defineAgent({
      capabilities: [
        defineCapability({
          id: "mode",
          configure(context) {
            const values = context as typeof context & {
              "agent.secret"?: unknown
              channel?: unknown
              "channel.delivery.supportsTitle"?: unknown
              chat?: unknown
              "chat.secret"?: unknown
              "workspace.secret"?: unknown
            }
            observedContext({
              agentSecret: values["agent.secret"],
              channel: values.channel,
              channelDelivery: values["channel.delivery.supportsTitle"],
              chat: values.chat,
              chatSecret: values["chat.secret"],
              workspaceSecret: values["workspace.secret"],
            })
            context.context.set("mode", { choice: "support" })
          },
        }),
      ],
      driver: { run(context) {
          return {
            chat: context.context.get("chat"),
            mode: context.context.get("mode"),
          }
        } },
    })

    await expect(runAgentWithContext(agent, runtime(), {
      context: {
        "agent.secret": "internal",
        channel: { user: { email: "user@example.com" } },
        "channel.delivery.supportsTitle": true,
        chat: { user: { id: "legacy-user" } },
        "chat.secret": "legacy",
        "workspace.secret": "internal",
      },
    })).resolves.toEqual({
      chat: { user: { id: "legacy-user" } },
      mode: { choice: "support" },
    })
    expect(observedContext).toHaveBeenCalledWith({
      agentSecret: undefined,
      channel: { user: { email: "user@example.com" } },
      channelDelivery: undefined,
      chat: undefined,
      chatSecret: undefined,
      workspaceSecret: undefined,
    })
  })

  it("preserves prototype invocation context methods when filtering source context", async () => {
    const { agentInvocationSourceContext } = await import("../src/invocation-context.ts")

    class PrototypeContextStore {
      private readonly values = new Map<string, unknown>([
        ["channel", { user: { email: "user@example.com" } }],
        ["chat", { user: { id: "legacy-user" } }],
      ])

      entries() {
        return this.values.entries()
      }

      get(id: string): unknown {
        return this.values.get(id)
      }

      has(id: string): boolean {
        return this.values.has(id)
      }

      set(id: string, value: unknown): void {
        this.values.set(id, value)
      }

      toJSON(): Record<string, unknown> {
        return Object.fromEntries(this.values)
      }
    }

    const sourceContext = agentInvocationSourceContext(new PrototypeContextStore())

    expect(Object.fromEntries(sourceContext.entries())).toEqual({
      channel: { user: { email: "user@example.com" } },
    })
    expect(sourceContext.get("chat")).toEqual({ user: { id: "legacy-user" } })
    expect(sourceContext.has("channel")).toBe(true)
    sourceContext.set("customer", "acme")
    expect(sourceContext.toJSON()).toMatchObject({ customer: "acme" })
  })

  it("records Channel Delivery Effect Intents from capabilities", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "feedback",
          prepare(context) {
            context.delivery.effect({ intent: "started", kind: "reaction" })
          },
        }),
      ],
    }, runtime(), {})

    expect(resolved.registries.deliveryEffectIntents).toEqual([{ intent: "started", kind: "reaction" }])
    expect(resolved.input.context).toBeUndefined()
  })

  it("does not expose the Workspace override to capabilities through a global symbol", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const seen: unknown[] = []

    await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "custom",
          prepare(context) {
            seen.push((context as unknown as Record<symbol, unknown>)[Symbol.for("vitehub.agent.workspaceOverride")])
          },
        }),
      ],
    }, runtime(), {})

    expect(seen).toEqual([undefined])
  })

  it("applies capability workspace contributions before runtime surfaces resolve", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "review",
          workspace: {
            rules: {
              "artifacts/review/**": { write: true },
            },
            sources: {
              pullRequest: {
                mount: "pull-request",
                async getKeys() {
                  return ["summary.md"]
                },
                async getItem(key: string) {
                  return {
                    content: "review context",
                    key,
                    mediaType: "text/markdown",
                  }
                },
              },
            },
          },
          tools: async (context: AgentCapabilityContext) => ({
            reviewContext: {
              name: await context.workspace!.fs.readFile("pull-request/summary.md"),
            },
          }),
        }),
      ],
    }, runtime(), {}, emptyWorkspace() as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })

    await expect(resolved.workspace?.fs.readFile("pull-request/summary.md")).resolves.toBe("review context")
    expect(resolved.tools).toEqual({
      reviewContext: { name: "review context" },
    })
    expect(resolved.workspaceDefinition?.sources?.pullRequest).toMatchObject({ materialize: "lazy" })
    expect(resolved.workspaceDefinition?.sources).toHaveProperty("pullRequest")
    expect(resolved.workspaceDefinition?.rules).toHaveProperty("artifacts/review/**")
    expect(resolved.registries.workspaceContributions).toEqual([
      {
        capabilityId: "review",
        rules: ["artifacts/review/**"],
        sources: ["pullRequest"],
      },
    ])
  })

  it.each([
    { command: "ssh", args: ["host"] },
    () => ({ command: "custom-provider" }),
  ])("uses an external browser runtime for launchers unless managed is explicit: %j", async (launch) => {
    const { resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { browser } = await import("../src/capabilities.ts")
    const browserRuntime = await import("../src/internal/browser-runtime.ts")
    const prepare = vi.spyOn(browserRuntime, "prepareBrowserRuntime").mockRejectedValue(new Error("unexpected browser installation"))
    const workspaceName = `launcher-browser-${crypto.randomUUID()}`
    registerWorkspace(workspaceName, defineWorkspace({ store: { driver: "memory" } }))
    const workspace = useWorkspaceFacade(workspaceName, { mode: "write" })
    const write = vi.spyOn(workspace.fs, "writeFile")
    try {
      await expect(resolveAgentCapabilities({ capabilities: [browser({ runtime: "managed" })] }, runtime(), {}, workspace as never, "write", {
        driver: { kind: "provider", provider: "codex", launch },
        driverKind: "provider",
        invocationKind: "run",
        workspaceDefinition: { name: workspaceName, sources: {} },
      })).rejects.toThrow('browser({ runtime: "managed" }) cannot be used with driver.launch')
      expect(prepare).not.toHaveBeenCalled()
      expect(write).not.toHaveBeenCalled()
      await expect(workspace.fs.exists(".agents/skills/agent-browser/SKILL.md")).resolves.toBe(false)
      const driver = { kind: "provider", provider: "codex", launch }
      for (const agentDriver of [driver, { driver }]) {
        for (const capability of [browser(), browser({ runtime: "external" })]) {
          const external = await resolveAgentCapabilities({ capabilities: [capability] }, runtime(), {}, workspace as never, "write", {
            driver: agentDriver,
            driverKind: "provider",
            invocationKind: "run",
            workspaceDefinition: { name: workspaceName, sources: {} },
          })
          expect(prepare).not.toHaveBeenCalled()
          await expect(workspace.fs.exists(".agents/skills/agent-browser/SKILL.md")).resolves.toBe(true)
          await external.close()
        }
      }
    }
    finally {
      prepare.mockRestore()
      write.mockRestore()
    }
  })

  it.each([
    { provider: "memory", path: undefined },
    { provider: "local", path: "skills/review" },
  ] as const)("retains directory-backed Skills through Workspace Sources: %j", async ({ provider, path }) => {
    const { resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { browser, skills } = await import("../src/capabilities.ts")
    const workspaceName = `retained-directory-${crypto.randomUUID()}`
    const root = await mkdtemp(join(tmpdir(), "vitehub-retained-directory-"))
    const files: Record<string, string> = { "SKILL.md": "# Review", "references/guide.md": "Review guide" }
    const skillDirectory = path ?? "skills"
    const capability = skills({ path, source: {
      materialize: "lazy",
      async getKeys() { return Object.keys(files) },
      async getItem(key: string) { return { key, content: files[key], mediaType: "text/markdown" } },
    } })
    const definition = defineWorkspace({ store: provider === "local" ? { driver: provider, root } : { driver: provider }, sources: capability.workspaceSources })
    registerWorkspace(workspaceName, definition)
    const workspace = useWorkspaceFacade(workspaceName, { mode: "write" })
    const resolve = () => resolveAgentCapabilities({
      capabilities: [capability, browser({ runtime: "external", skillContent: "# Browser" })],
    }, runtime(), {}, workspace as never, "write", {
      driverKind: "provider",
      workspaceDefinition: { ...definition, name: workspaceName },
    })
    try {
      await resolve()
      for (const [key, content] of Object.entries(files)) {
        await expect(workspace.fs.readFile(`${skillDirectory}/${key}`)).resolves.toBe(content)
        expect((await workspace.fs.stat(`${skillDirectory}/${key}`)).digest).toEqual(expect.any(String))
      }
      await resolve()
      await expect(workspace.fs.readFile(`${skillDirectory}/references/guide.md`)).resolves.toBe("Review guide")
      await expect(workspace.fs.writeFile(`${skillDirectory}/references/guide.md`, "User guide")).rejects.toMatchObject({ code: "WORKSPACE_SOURCE_READ_ONLY", message: expect.stringContaining("Source paths are read-only") })
      await expect(workspace.fs.readFile(`${skillDirectory}/references/guide.md`)).resolves.toBe("Review guide")
    }
    finally {
      await rm(root, { recursive: true, force: true })
      await rm(`${root}.meta.json`, { force: true })
    }
  })

  it.each([
    ".agents/skills/agent-browser/SKILL.md",
    ".codex/skills/agent-browser/SKILL.md",
    ".claude/skills/custom-browser/SKILL.md",
    "custom/browser-guide.md",
  ].flatMap(skillPath => [
    { existingSkill: false, directEdit: false },
    { existingSkill: true, directEdit: false },
    { existingSkill: true, directEdit: true },
  ].map(scenario => ({ ...scenario, skillPath }))))("applies browser workspace source contributions: %j", async ({ existingSkill, directEdit, skillPath }) => {
    const { resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { browser } = await import("../src/capabilities.ts")
    const workspaceName = `retained-browser-${crypto.randomUUID()}`
    const workspaceRoot = await mkdtemp(join(tmpdir(), "vitehub-retained-browser-"))
    onTestFinished(() => Promise.all([
      rm(workspaceRoot, { force: true, recursive: true }),
      rm(`${workspaceRoot}.meta.json`, { force: true }),
    ]).then(() => undefined))
    registerWorkspace(workspaceName, defineWorkspace({ store: { driver: "local", root: workspaceRoot } }))
    const workspace = useWorkspaceFacade(workspaceName, { mode: "write" })
    await workspace.fs.writeFile(".agents/skills/coding/SKILL.md", "# Coding\n")
    if (existingSkill) await workspace.fs.writeFile(skillPath, browserSkillContent("# Browser\nUse bash.\n", skillPath))

    const resolved = await resolveAgentCapabilities({
      capabilities: [browser({ skillPath, runtime: "external", skillContent: "# Browser\nUse bash.\n" })],
    }, runtime(), {}, workspace as never, "write", {
      driverKind: "provider",
      invocationKind: "run",
      workspaceDefinition: {
        name: workspaceName,
        sources: {},
      },
    })

    expect(resolved.workspaceDefinition?.sources?.["skill.browser"]).toMatchObject({
      materialize: "lazy",
      mediaType: "text/markdown",
      workspacePath: skillPath,
    })
    expect(resolved.tools).toBeUndefined()
    expect(resolved.registries.workspaceContributions).toEqual([
      {
        capabilityId: "browser",
        rules: ["screenshots/**"],
        sources: ["skill.browser"],
      },
    ])
    expect(resolved.workspaceDefinition?.rules?.["screenshots/**"]).toEqual({ commit: true, write: true })
    await expect(workspace.fs.readFile(skillPath)).resolves.toBe(browserSkillContent("# Browser\nUse bash.\n", skillPath))
    await expect(workspace.fs.readFile(".agents/skills/coding/SKILL.md")).resolves.toBe("# Coding\n")
    expect((await workspace.fs.stat(skillPath)).metadata?.capabilityWorkspaceContribution).toMatchObject({ capabilityId: "browser" })
    await resolveAgentCapabilities({
      capabilities: [browser({ skillPath, runtime: "external", skillContent: "# Browser\nUpdated guidance.\n" })],
    }, runtime(), {}, workspace as never, "write", {
      driverKind: "provider",
      invocationKind: "run",
      workspaceDefinition: { name: workspaceName, sources: {} },
    })
    await expect(workspace.fs.readFile(skillPath)).resolves.toBe(browserSkillContent("# Browser\nUpdated guidance.\n", skillPath))
    await expect(workspace.fs.readFile(".agents/skills/coding/SKILL.md")).resolves.toBe("# Coding\n")
    if (directEdit) await writeFile(join(workspaceRoot, skillPath), "# Custom browser skill\n")
    else await workspace.fs.writeFile(skillPath, "# Custom browser skill\n")
    await expect(resolveAgentCapabilities({
      capabilities: [browser({ skillPath, runtime: "external", skillContent: "# Browser\nUpdated guidance.\n" })],
    }, runtime(), {}, workspace as never, "write", {
      driverKind: "provider",
      invocationKind: "run",
      workspaceDefinition: { name: workspaceName, sources: {} },
    })).rejects.toThrow("conflicts with an existing Workspace path")
    await expect(workspace.fs.readFile(skillPath)).resolves.toBe("# Custom browser skill\n")
  })

  it("installs the merge conflict Skill for github() pull request runs and keeps it across runs", async () => {
    const { resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { github } = await import("./support/forge-channels.ts")
    const { mergeConflictSkillContent } = await import("../src/internal/merge-conflict-skill.ts")
    const skillPath = ".agents/skills/vitehub-resolving-merge-conflicts/SKILL.md"
    const capability = github({ pullRequest: true }).capabilities?.find(item => item.id === "github-pull-request-skills")
    if (!capability) throw new Error("Missing github() pull request Skill capability.")
    expect(github({ pullRequest: { workspace: false } }).capabilities?.some(item => item.id === "github-pull-request-skills")).toBe(false)
    const workspaceName = `github-pull-request-skills-${crypto.randomUUID()}`
    const workspaceRoot = await mkdtemp(join(tmpdir(), "vitehub-github-pull-request-skills-"))
    onTestFinished(() => Promise.all([
      rm(workspaceRoot, { force: true, recursive: true }),
      rm(`${workspaceRoot}.meta.json`, { force: true }),
    ]).then(() => undefined))
    registerWorkspace(workspaceName, defineWorkspace({ store: { driver: "local", root: workspaceRoot } }))
    const workspace = useWorkspaceFacade(workspaceName, { mode: "write" })
    for (let run = 0; run < 2; run++) {
      const resolved = await resolveAgentCapabilities({ capabilities: [capability] }, runtime(), {}, workspace as never, "write", {
        driverKind: "provider",
        invocationKind: "run",
        workspaceDefinition: { name: workspaceName, sources: {} },
      })
      await expect(resolved.workspace?.fs.readFile(skillPath)).resolves.toBe(mergeConflictSkillContent)
      await resolved.close()
    }
    expect(mergeConflictSkillContent).toMatch(/^---\nname: vitehub-resolving-merge-conflicts\ndescription: /)
  })

  it("keeps the Browser Skill invocation-local when the Store lacks conditional writes", async () => {
    const { resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { browser } = await import("../src/capabilities.ts")
    const workspaceName = `nonconditional-browser-${crypto.randomUUID()}`
    registerWorkspace(workspaceName, defineWorkspace({ store: { driver: "memory" } }))
    const workspace = useWorkspaceFacade(workspaceName, { mode: "write" })
    const capabilities = await workspace.capabilities()
    workspace.capabilities = async () => ({ ...capabilities, conditionalWrites: false })
    const write = vi.spyOn(workspace.fs, "writeFile").mockRejectedValue(new Error("conditional writes unavailable"))
    const skillPath = ".agents/skills/agent-browser/SKILL.md"

    for (const skillContent of ["# Browser\nUse bash.\n", "# Browser\nUpdated guidance.\n"]) {
      const resolved = await resolveAgentCapabilities({
        capabilities: [browser({ runtime: "external", skillContent })],
      }, runtime(), {}, workspace as never, "write", {
        driverKind: "provider",
        invocationKind: "run",
        workspaceDefinition: { name: workspaceName, sources: {} },
      })
      await expect(resolved.workspace!.fs.readFile(skillPath)).resolves.toBe(browserSkillContent(skillContent, skillPath, false))
      await expect(workspace.fs.exists(skillPath)).resolves.toBe(false)
      await resolved.close()
    }
    expect(write).not.toHaveBeenCalled()
  })

  it("preserves a Skill created during Capability resolution", async () => {
    const { resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { browser } = await import("../src/capabilities.ts")
    const workspaceName = `concurrent-browser-${crypto.randomUUID()}`
    const workspaceRoot = await mkdtemp(join(tmpdir(), "vitehub-concurrent-browser-"))
    registerWorkspace(workspaceName, defineWorkspace({ store: { driver: "local", root: workspaceRoot } }))
    const workspace = useWorkspaceFacade(workspaceName, { mode: "write" })
    const write = workspace.fs.writeFile.bind(workspace.fs)
    const spy = vi.spyOn(workspace.fs, "writeFile").mockImplementationOnce(async (path, content, options) => {
      await write(path, "# Concurrent developer edit\n")
      return await write(path, content, options)
    })
    try {
      await expect(resolveAgentCapabilities({
        capabilities: [browser({ runtime: "external", skillContent: "# Generated browser skill\n" })],
      }, runtime(), {}, workspace as never, "write", {
        driverKind: "provider",
        invocationKind: "run",
        workspaceDefinition: { name: workspaceName, sources: {} },
      })).rejects.toThrow("changed before the conditional write")
      await expect(workspace.fs.readFile(".agents/skills/agent-browser/SKILL.md")).resolves.toBe("# Concurrent developer edit\n")
    }
    finally {
      spy.mockRestore()
      await rm(workspaceRoot, { force: true, recursive: true })
      await rm(`${workspaceRoot}.meta.json`, { force: true })
    }
  })

  it.each([
    { phases: ["prepare" as const], resolveTools: false },
    { phases: ["prepare" as const], invocationKind: "run" as const },
  ])("keeps managed browser inspection read-only: %j", async (inspectionOptions) => {
    const { resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { browser } = await import("../src/capabilities.ts")
    const browserRuntime = await import("../src/internal/browser-runtime.ts")
    const prepare = vi.spyOn(browserRuntime, "prepareBrowserRuntime").mockRejectedValue(new Error("inspection provisioned a browser"))
    const workspaceName = `inspection-browser-${crypto.randomUUID()}`
    registerWorkspace(workspaceName, defineWorkspace({ store: { driver: "memory" } }))
    const workspace = useWorkspaceFacade(workspaceName, { mode: "write" })
    const write = vi.spyOn(workspace.fs, "writeFile")
    try {
      const resolved = await resolveAgentCapabilities({ capabilities: [browser()] }, runtime(), {}, workspace as never, "write", {
        ...inspectionOptions,
        driverKind: "provider",
        workspaceDefinition: { name: workspaceName, sources: {} },
      })
      expect(prepare).not.toHaveBeenCalled()
      expect(write).not.toHaveBeenCalled()
      await expect(workspace.fs.exists(".agents/skills/agent-browser/SKILL.md")).resolves.toBe(false)
      await resolved.close()
    }
    finally {
      prepare.mockRestore()
      write.mockRestore()
    }
  })

  it.each([
    { resolveTools: false },
    { phases: ["prepare" as const], invocationKind: "run" as const },
  ])("recognizes retained skills during read-only inspection: %j", async (inspectionOptions) => {
    const { resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { browser } = await import("../src/capabilities.ts")
    const workspaceName = `inspection-retained-${crypto.randomUUID()}`
    registerWorkspace(workspaceName, defineWorkspace({ store: { driver: "memory" } }))
    const workspace = useWorkspaceFacade(workspaceName, { mode: "write" })
    const options = {
      driverKind: "provider" as const,
      invocationKind: "run" as const,
      workspaceDefinition: { name: workspaceName, sources: {} },
    }
    const capability = browser({ runtime: "external", skillContent: "# Original guidance\n" })
    const invocation = await resolveAgentCapabilities({ capabilities: [capability] }, runtime(), {}, workspace as never, "write", options)
    await invocation.close()
    const path = ".agents/skills/agent-browser/SKILL.md"
    const retained = await workspace.fs.readFile(path)
    const write = vi.spyOn(workspace.fs, "writeFile")
    try {
      const inspected = await resolveAgentCapabilities({
        capabilities: [browser({ runtime: "external", skillContent: "# Updated guidance\n" })],
      }, runtime(), {}, workspace as never, "write", { ...options, ...inspectionOptions })
      await inspected.close()
      expect(write).not.toHaveBeenCalled()
      await expect(workspace.fs.readFile(path)).resolves.toBe(retained)
    }
    finally {
      write.mockRestore()
    }
  })

  it("does not mention Blob tools in the default browser skill", async () => {
    const { resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { browser } = await import("../src/capabilities.ts")

    const resolved = await resolveAgentCapabilities({
      capabilities: [browser({ runtime: "external" })],
    }, runtime(), {}, emptyWorkspace() as never, "write", {
      driverKind: "provider",
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })

    const source = resolved.workspaceDefinition?.sources?.["skill.browser"]
    expect(typeof source).toBe("object")
    expect(source).not.toBeNull()
    if (!source || typeof source !== "object") throw new Error("Expected browser skill source object.")
    const content = (source as { content?: unknown }).content
    expect(content).toContain("save screenshots inside that workspace directory")
    expect(content).toContain('name: "agent-browser"')
    expect(content).toContain("![Description](screenshots/name.png)")
    expect(content).not.toContain("blob_edit")
    expect(content).not.toContain("Blob")
  })

  it.each(["manage", "", null, false, 0, {}])("rejects unsupported browser runtime %j before capability preparation", async runtimeMode => {
    const { browser } = await import("../src/capabilities/browser.ts")
    expect(() => browser({ runtime: runtimeMode as never })).toThrow("runtime must be managed or external")
  })

  it("exposes the effective browser runtime in inspection metadata", async () => {
    const { browser } = await import("../src/capabilities.ts")
    expect(browser().metadata).toMatchObject({ runtime: "auto" })
    expect(browser({ command: "agent-browser" }).metadata).toMatchObject({ runtime: "auto" })
    expect(browser({ command: "agent-browser", runtime: "managed" }).metadata).toMatchObject({ runtime: "managed" })
    expect(browser({ command: "agent-browser", runtime: "external" }).metadata).toMatchObject({ runtime: "external" })
    expect(browser({ runtime: "external" }).metadata).toMatchObject({ runtime: "external" })
    expect(browser({ command: "custom-browser" }).metadata).toMatchObject({ runtime: "external" })
    expect(() => browser({ command: "" })).toThrow("must be a single executable name")
    expect(() => browser({ command: "", runtime: "managed" })).toThrow("must be a single executable name")
    expect(() => browser({ command: "", runtime: "external" })).toThrow("must be a single executable name")
  })

  it("keeps default Skill identity independent of a custom command", async () => {
    const { resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { browser } = await import("../src/capabilities.ts")
    const resolved = await resolveAgentCapabilities({
      capabilities: [browser({ command: "custom-browser" })],
    }, runtime(), {}, emptyWorkspace() as never, "write", {
      driverKind: "provider",
      workspaceDefinition: { name: "review", sources: {} },
    })
    const source = resolved.workspaceDefinition?.sources?.["skill.browser"] as { content?: string }
    expect(source.content).toContain('name: "agent-browser"\n')
    expect(source.content).toContain("`custom-browser --help`")
  })

  it.each([undefined, "---\nname: caller-browser\ndescription: Caller guidance\n---\nCustom instructions."])("preserves custom Skill identity during managed preparation: %s", async (skillContent) => {
    const { resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { browser } = await import("../src/capabilities.ts")
    const browserRuntime = await import("../src/internal/browser-runtime.ts")
    const prepare = vi.spyOn(browserRuntime, "prepareBrowserRuntime").mockResolvedValue({
      command: "agent-browser",
      environment: {},
      skillContent: "---\nname: agent-browser\ndescription: Official guidance\n---\nRun agent-browser.",
    })
    try {
      const resolved = await resolveAgentCapabilities({
        capabilities: [browser({ skillPath: ".codex/skills/custom-browser/SKILL.md", skillContent })],
      }, runtime(), {}, emptyWorkspace() as never, "write", {
        driverKind: "provider",
        workspaceDefinition: { name: "review", sources: {} },
      })
      expect(prepare).toHaveBeenCalledOnce()
      expect(resolved.workspaceDefinition?.sources?.["skill.browser"]).toMatchObject({
        workspacePath: ".codex/skills/custom-browser/SKILL.md",
        content: expect.stringContaining(skillContent ? "name: caller-browser" : 'name: "custom-browser"'),
      })
      await resolved.close()
    }
    finally {
      prepare.mockRestore()
    }
  })

  it.each([undefined, "custom-browser"])("activates retained custom browser guidance only with the capability: %s", async (command) => {
    const { resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { browser } = await import("../src/capabilities.ts")
    const { browserRuntimeEnvironment } = await import("../src/internal/browser-runtime.ts")
    const { createAgentInvocationContextStore } = await import("../src/invocation-context.ts")
    const context = createAgentInvocationContextStore()
    const resolved = await resolveAgentCapabilities({
      capabilities: [browser({ command, runtime: "external", skillContent: "Run custom-browser." })],
    }, runtime(), {}, emptyWorkspace() as never, "write", {
      context,
      driverKind: "provider",
      workspaceDefinition: { name: "review", sources: {} },
    })
    expect(browserRuntimeEnvironment(context)).toEqual({ VITEHUB_BROWSER_ACTIVE: "1" })
    expect(resolved.workspaceDefinition?.sources?.["skill.browser"]).toMatchObject({
      content: expect.stringContaining("check that `VITEHUB_BROWSER_ACTIVE` is `1`"),
    })
    await expect(resolved.close()).resolves.toBeUndefined()
    const nextContext = createAgentInvocationContextStore()
    await resolveAgentCapabilities({ capabilities: [] }, runtime(), {}, emptyWorkspace() as never, "write", {
      context: nextContext,
      driverKind: "provider",
    })
    expect(browserRuntimeEnvironment(nextContext)).toBeUndefined()
  })

  it("rejects a custom command for the managed browser runtime", async () => {
    const { browser } = await import("../src/capabilities.ts")
    expect(() => browser({ command: "custom-browser", runtime: "managed" })).toThrow('runtime: "external"')
  })

  it("attaches changed browser screenshots referenced by Provider final replies", async () => {
    const { applyOutputRenderers, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { browser } = await import("../src/capabilities.ts")
    const { setAgentWorkspaceDiff } = await import("../src/agent-workspace-runtime.ts")
    const { createAgentInvocationContextStore } = await import("../src/invocation-context.ts")
    const invocationContext = createAgentInvocationContextStore()
    setAgentWorkspaceDiff(invocationContext, {
      entries: [
        { after: { type: "file" }, path: "screenshots/login.png", type: "added" },
        { after: { type: "file" }, path: "screenshots/detail.webp", type: "modified" },
        { after: { type: "file" }, path: "screenshots/notes.txt", type: "added" },
      ],
      to: "next",
    })
    const resolved = await resolveAgentCapabilities({
      capabilities: [browser({ runtime: "external" })],
    }, {
      ...runtime(),
      driver: { kind: "provider" },
    } as never, {}, emptyWorkspace() as never, "write", {
      context: invocationContext,
      driverKind: "provider",
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })

    await expect(applyOutputRenderers({
      artifacts: [{ path: "report.md", placement: "link" }],
      text: [
        "Done.",
        "",
        "![Login](screenshots/login.png)",
        "![Detail](/workspace/session-1/screenshots/detail.webp)",
        "![Unchanged](screenshots/old.png)",
        "![Unsupported](screenshots/notes.txt)",
        "![Unsafe](screenshots/../secret.png)",
      ].join("\n"),
    }, resolved.registries.finalOutputRenderers)).resolves.toEqual({
      artifacts: [
        {
          alt: "Login",
          mediaType: "image/png",
          path: "screenshots/login.png",
          placement: "attachment",
        },
        {
          alt: "Detail",
          mediaType: "image/webp",
          path: "screenshots/detail.webp",
          placement: "attachment",
        },
        { path: "report.md", placement: "link" },
      ],
      text: [
        "Done.",
        "",
        "![Unchanged](screenshots/old.png)",
        "![Unsupported](screenshots/notes.txt)",
        "![Unsafe](screenshots/../secret.png)",
      ].join("\n"),
    })

    await expect(applyOutputRenderers(
      "![Login](screenshots/login.png)",
      resolved.registries.finalOutputRenderers,
    )).resolves.toEqual({
      artifacts: [{
        alt: "Login",
        mediaType: "image/png",
        path: "screenshots/login.png",
        placement: "attachment",
      }],
      raw: "![Login](screenshots/login.png)",
      text: "",
    })
  })

  it("leaves browser screenshot references unchanged outside Provider runs", async () => {
    const { applyOutputRenderers, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { browser } = await import("../src/capabilities.ts")
    const resolved = await resolveAgentCapabilities({
      capabilities: [browser({ runtime: "external" })],
    }, runtime(), {}, emptyWorkspace() as never, "write", {
      driverKind: "provider",
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })
    const result = { text: "![Login](screenshots/login.png)" }

    await expect(applyOutputRenderers(result, resolved.registries.finalOutputRenderers)).resolves.toBe(result)
  })

  it("applies Access Source grants to capability workspace contribution sources", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { access } = await import("../src/capabilities.ts")
    const { createAgentInvocationContextStore } = await import("../src/invocation-context.ts")
    const invocationContext = createAgentInvocationContextStore()

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        access({
          workspace: {
            defaultScope: "review",
            scopes: {
              review: { sources: ["pullRequest"] },
            },
          },
        }),
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              pullRequest: {
                mount: "pull-request",
                async getKeys() {
                  return ["summary.md"]
                },
                async getItem(key: string) {
                  return { content: "review context", key }
                },
              },
            },
          },
        }),
      ],
    }, runtime(), {}, emptyWorkspace() as never, "read", {
      context: invocationContext,
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })

    await expect(resolved.workspace?.fs.readFile("pull-request/summary.md")).resolves.toBe("review context")
    expect(invocationContext.get("access")?.workspaceScope).toMatchObject({
      paths: ["pull-request", ".vitehub/sources/pullRequest.json"],
      sources: ["pullRequest"],
    })
  })

  it("rejects unsafe Access selectors before querying capability workspace sources", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { access } = await import("../src/capabilities.ts")
    let sourceQueries = 0
    const baseWorkspace = {
      ...emptyWorkspace(),
      startSession: vi.fn(async () => ({
        glob: vi.fn(async () => []),
      })),
    }
    baseWorkspace.fs.search.mockRejectedValue(new Error("base search unavailable"))

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        access({ workspace: { resolve: { role: "admin", scope: "all" }, scopes: { all: { all: true } } } }),
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              pullRequest: {
                mount: "pull-request",
                async getKeys() {
                  sourceQueries++
                  return ["summary.md"]
                },
                async getItem(key: string) {
                  return { content: "review context", key }
                },
              },
            },
          },
        }),
      ],
    }, runtime(), {}, baseWorkspace as never, "read", {
      workspaceDefinition: { name: "review", sources: {} },
    })

    const expansivePattern = "{a,b}".repeat(11)
    await expect(resolved.workspace?.fs.glob(expansivePattern)).rejects.toThrow(
      "[vitehub] Workspace glob pattern complexity exceeds the model-facing limit of 1024 expansions.",
    )
    await expect(resolved.workspace?.fs.search({ paths: [`pull-request/${expansivePattern}`], pattern: "review" })).rejects.toThrow(
      "[vitehub] Workspace glob pattern complexity exceeds the model-facing limit of 1024 expansions.",
    )
    if (!isWorkspaceSessionStarter(resolved.workspace)) throw new Error("Expected a session-capable Workspace facade.")
    const session = await resolved.workspace.startSession()
    await expect(session.glob(expansivePattern)).rejects.toThrow(
      "[vitehub] Workspace glob pattern complexity exceeds the model-facing limit of 1024 expansions.",
    )
    expect(sourceQueries).toBe(0)

    await expect(resolved.workspace?.fs.search({ paths: ["pull-request"], pattern: "review" })).resolves.toEqual([
      expect.objectContaining({ path: "pull-request/summary.md" }),
    ])
    expect(baseWorkspace.fs.search).not.toHaveBeenCalled()
    expect(sourceQueries).toBe(1)
  })

  it("rejects authorized capability workspace sources that shadow base paths", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { access } = await import("../src/capabilities.ts")

    await expect(resolveAgentCapabilities({
      capabilities: [
        access({
          workspace: {
            defaultScope: "review",
            scopes: {
              review: { paths: ["pull-request"] },
            },
          },
        }),
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              pullRequest: {
                mount: "pull-request",
                async getKeys() {
                  return ["summary.md"]
                },
                async getItem(key: string) {
                  return { content: "review context", key }
                },
              },
            },
          },
        }),
      ],
    }, runtime(), {}, workspaceWithFiles({ "pull-request/summary.md": "existing summary" }) as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })).rejects.toThrow('workspace contribution source "pullRequest" conflicts with an existing Workspace path at mount "pull-request"')
  })

  it("rejects capability workspace source conflicts", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")

    await expect(resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              docs: {
                async getKeys() {
                  return ["duplicate.md"]
                },
                async getItem(key: string) {
                  return { content: "duplicate", key }
                },
              },
            },
          },
        }),
      ],
    }, runtime(), {}, emptyWorkspace() as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {
          docs: {
            async getKeys() {
              return ["docs.md"]
            },
            async getItem(key: string) {
              return { content: "docs", key }
            },
          },
        },
      },
    })).rejects.toThrow('workspace contribution source "docs" conflicts')
  })

  it("rejects capability workspace source conflicts inside one contribution", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")

    await expect(resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              files: {
                mount: "review/files",
                async getKeys() {
                  return []
                },
                async getItem(key: string) {
                  return { content: "", key }
                },
              },
              review: {
                mount: "review",
                async getKeys() {
                  return []
                },
                async getItem(key: string) {
                  return { content: "", key }
                },
              },
            },
          },
        }),
      ],
    }, runtime(), {}, emptyWorkspace() as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })).rejects.toThrow('workspace contribution source "review" conflicts with contributed Workspace Source "files"')
  })

  it("allows capability workspace sources with disjoint probe paths at the same mount", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              instructions: "AGENTS.md",
              docs: "docs/README.md",
            },
          },
        }),
      ],
    }, runtime(), {}, emptyWorkspace() as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })

    expect(resolved.workspaceDefinition?.sources).toHaveProperty("instructions")
    expect(resolved.workspaceDefinition?.sources).toHaveProperty("docs")
  })

  it("rejects capability workspace sources with overlapping probe paths at the same mount", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")

    await expect(resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              instructions: "AGENTS.md",
              docs: "AGENTS.md",
            },
          },
        }),
      ],
    }, runtime(), {}, emptyWorkspace() as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })).rejects.toThrow('workspace contribution source "docs" conflicts with contributed Workspace Source "instructions"')
  })

  it("rejects overlapping capability workspace rules", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")

    await expect(resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "review",
          workspace: {
            rules: {
              "artifacts/review/**": { write: true },
            },
          },
        }),
      ],
    }, runtime(), {}, emptyWorkspace() as never, "read", {
      workspaceDefinition: {
        name: "review",
        rules: {
          "artifacts/**": { write: true },
        },
      },
    })).rejects.toThrow('workspace contribution rule "artifacts/review/**" conflicts with existing Workspace Rule "artifacts/**"')
  })

  it("rejects a capability workspace read rule in a read-only Workspace", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")

    await expect(resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "secrets",
          workspace: {
            rules: {
              "secrets/**": { read: false } as never,
            },
          },
        }),
      ],
    }, runtime(), {}, emptyWorkspace() as never, "read", {
      workspaceDefinition: { name: "review" },
    })).rejects.toMatchObject({ code: "WORKSPACE_R0075" })
  })

  it("rejects capability workspace rules that overlap plugin rules", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")

    await expect(resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "review",
          workspace: {
            rules: {
              "artifacts/review/**": { write: true },
            },
          },
        }),
      ],
    }, runtime(), {}, emptyWorkspace() as never, "read", {
      workspaceDefinition: {
        name: "review",
        plugins: [
          {
            id: "limits",
            rules: {
              "artifacts/**": { write: true },
            },
          },
        ],
      },
    })).rejects.toThrow('workspace contribution rule "artifacts/review/**" conflicts with existing Workspace Rule "artifacts/**"')
  })

  it("rechecks capability workspace source mounts after Source Resolution", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")

    await expect(resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              pullRequest: {
                mount: "pull-request",
                async resolve() {
                  return {
                    mount: "docs",
                    async getKeys() {
                      return ["summary.md"]
                    },
                    async getItem(key: string) {
                      return { content: "review", key }
                    },
                  }
                },
                async getKeys() {
                  return []
                },
                async getItem(key: string) {
                  return { content: "", key }
                },
              },
            },
          },
        }),
      ],
    }, runtime(), {}, emptyWorkspace() as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {
          docs: {
            mount: "docs",
            async getKeys() {
              return ["README.md"]
            },
            async getItem(key: string) {
              return { content: "docs", key }
            },
          },
        },
      },
    })).rejects.toThrow('workspace contribution source "pullRequest" conflicts with Workspace Source "docs"')
  })

  it("rejects capability workspace sources that shadow existing Workspace paths", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const workspace = writableWorkspace()
    await workspace.fs.writeFile("pull-request", "existing")

    await expect(resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              pullRequest: {
                materialize: "lazy",
                mount: "pull-request",
                async getKeys() {
                  return ["summary.md"]
                },
                async getItem(key: string) {
                  return { content: "review", key }
                },
              },
            },
          },
        }),
      ],
    }, runtime(), {}, workspace as never, "write", {
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })).rejects.toThrow('workspace contribution source "pullRequest" conflicts with an existing Workspace path at mount "pull-request"')
  })

  it("rejects root-mounted capability workspace sources that shadow existing Workspace paths", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const workspace = emptyWorkspace()
    workspace.fs.list.mockResolvedValue([{ path: "README.md", type: "file" }] as never)

    await expect(resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              repository: {
                mount: "",
                async getKeys() {
                  return ["README.md"]
                },
                async getItem(key: string) {
                  return { content: "review", key }
                },
              },
            },
          },
        }),
      ],
    }, runtime(), {}, workspace as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })).rejects.toThrow('workspace contribution source "repository" conflicts with an existing Workspace path at mount ""')
  })

  it("rejects root-mounted capability workspace sources whose parent is an existing Workspace file", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const workspace = emptyWorkspace()
    workspace.fs.stat.mockImplementation(async (path?: string) => {
      if (path === "docs") return { path, type: "file" } as never
      throw new Error("missing")
    })

    await expect(resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              repository: {
                mount: "",
                async getKeys() {
                  return ["docs/README.md"]
                },
                async getItem(key: string) {
                  return { content: "review", key }
                },
              },
            },
          },
        }),
      ],
    }, runtime(), {}, workspace as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })).rejects.toThrow('workspace contribution source "repository" conflicts with an existing Workspace path at mount ""')
  })

  it("allows request-only capability workspace sources in non-empty Workspaces", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { url: urlSource } = await import("@vite-hub/workspace")
    const workspace = emptyWorkspace()
    workspace.fs.list.mockResolvedValue([{ path: "README.md", type: "file" }] as never)

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              inventory: urlSource({ url: "https://portal.example.com/runtime/inventory-health" }),
            },
          },
        }),
      ],
    }, runtime(), {}, workspace as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {
          docs: {
            mount: "docs",
            async getKeys() {
              return ["README.md"]
            },
            async getItem(key: string) {
              return { content: "docs", key }
            },
          },
        },
      },
    })

    expect(resolved.workspaceDefinition?.sources).toHaveProperty("inventory")
  })

  it("allows root-mounted finite capability sources beside unrelated root entries", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { url: urlSource } = await import("@vite-hub/workspace")
    const workspace = emptyWorkspace()
    workspace.fs.list.mockImplementation(async (path = "") => path
      ? []
      : [{ path: "README.md", type: "file" }] as never)

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              pullRequest: urlSource({
                url: "https://api.github.com/repos/vite-hub/vitehub/pulls/366",
                workspacePath: "pull-request.json",
              }),
            },
          },
        }),
      ],
    }, runtime(), {}, workspace as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })

    expect(resolved.workspaceDefinition?.sources).toHaveProperty("pullRequest")
  })

  it("allows root-mounted finite capability sources selected by concrete path", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { access } = await import("../src/capabilities.ts")
    const { url: urlSource } = await import("@vite-hub/workspace")

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        access({
          workspace: {
            defaultScope: "review",
            scopes: {
              review: { paths: ["pull-request.json"] },
            },
          },
        }),
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              pullRequest: urlSource({
                url: "https://api.github.com/repos/vite-hub/vitehub/pulls/366",
                workspacePath: "pull-request.json",
              }),
            },
          },
        }),
      ],
    }, runtime(), {}, emptyWorkspace() as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })

    expect(resolved.workspaceDefinition?.sources).toHaveProperty("pullRequest")
    await expect(resolved.workspace?.fs.exists("pull-request.json")).resolves.toBe(true)
  })

  it("allows request-only capability workspace sources selected by descriptor path", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { access } = await import("../src/capabilities.ts")
    const { url: urlSource } = await import("@vite-hub/workspace")

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        access({
          workspace: {
            defaultScope: "api",
            scopes: {
              api: { paths: [".vitehub/sources/inventory.json"] },
            },
          },
        }),
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              inventory: urlSource({ url: "https://portal.example.com/runtime/inventory-health" }),
            },
          },
        }),
      ],
    }, runtime(), {}, emptyWorkspace() as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })

    expect(resolved.workspaceDefinition?.sources).toHaveProperty("inventory")
    await expect(resolved.workspace?.fs.exists(".vitehub/sources/inventory.json")).resolves.toBe(true)
  })

  it("resolves capability workspace sources after access selects Workspace Scope", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { access } = await import("../src/capabilities.ts")
    const { createAgentInvocationContextStore } = await import("../src/invocation-context.ts")
    const invocationContext = createAgentInvocationContextStore()
    const resolveSource = vi.fn(({ selectedWorkspaceScope }) => {
      if (!selectedWorkspaceScope?.name) return false
      return {
        materialize: "lazy" as const,
        mount: `ingestion/${selectedWorkspaceScope.name}`,
        async getKeys() {
          return ["orders.sql"]
        },
        async getItem(key: string) {
          return { content: `select * from ${selectedWorkspaceScope.name}_orders\n`, key }
        },
      }
    })

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        access({
          workspace: {
            defaultScope: "acme",
            scopes: {
              acme: { sources: ["pullRequest"] },
            },
          },
        }),
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              pullRequest: {
                async resolve(context) {
                  return resolveSource(context)
                },
                async getKeys() {
                  return []
                },
                async getItem(key: string) {
                  return { content: "", key }
                },
              },
            },
          },
        }),
      ],
    }, runtime(), {}, emptyWorkspace() as never, "read", {
      context: invocationContext,
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })

    expect(resolveSource).toHaveBeenCalledWith(expect.objectContaining({
      selectedWorkspaceScope: expect.objectContaining({ name: "acme", sources: ["pullRequest"] }),
    }))
    await expect(resolved.workspace?.fs.readFile("ingestion/acme/orders.sql")).resolves.toBe("select * from acme_orders\n")
    expect(invocationContext.get("access")?.workspaceScope).toMatchObject({
      paths: ["ingestion/acme", ".vitehub/sources/pullRequest.json"],
      sources: ["pullRequest"],
    })
  })

  it("rejects static capability workspace sources outside the selected Workspace Scope", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const { access } = await import("../src/capabilities.ts")

    await expect(resolveAgentCapabilities({
      capabilities: [
        access({
          workspace: {
            defaultScope: "acme",
            scopes: {
              acme: { paths: ["customers/acme"] },
            },
          },
        }),
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              pullRequest: {
                mount: "pull-request",
                async getKeys() {
                  return ["summary.md"]
                },
                async getItem(key: string) {
                  return { content: "review", key }
                },
              },
            },
          },
        }),
      ],
    }, runtime(), {}, emptyWorkspace() as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })).rejects.toThrow('workspace contribution source "pullRequest" is outside the selected Workspace Scope')
  })

  it("ignores caller-supplied Workspace Scope context while applying workspace contributions", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              pullRequest: {
                mount: "pull-request",
                async getKeys() {
                  return ["summary.md"]
                },
                async getItem(key: string) {
                  return { content: "review", key }
                },
              },
            },
          },
        }),
      ],
    }, runtime(), {
      context: {
        access: {
          workspaceScope: {
            all: false,
            paths: ["customers/acme"],
            role: "viewer",
            scope: "acme",
            sources: [],
          },
        },
      },
    }, emptyWorkspace() as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })

    expect(resolved.workspaceDefinition?.sources).toHaveProperty("pullRequest")
  })

  it("validates workspace requirements before running capability workspace resolvers", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const resolveWorkspace = vi.fn(() => {
      throw new Error("resolver should not run")
    })

    await expect(resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "review",
          requires: [{ workspace: { mode: "write", required: true } }],
          workspace: resolveWorkspace,
        }),
      ],
    }, runtime(), {}, emptyWorkspace() as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })).rejects.toThrow('review() requires workspace.mode: "write"')
    expect(resolveWorkspace).not.toHaveBeenCalled()
  })

  it("runs workspace contribution resolvers after earlier lifecycle phases", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const seen = vi.fn()

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "setup",
          configure(context) {
            context.context.set("configured", true)
          },
          prepare(context) {
            context.context.set("prepared", true)
          },
          input(context) {
            context.context.set("input-ready", true)
          },
        }),
        defineCapability({
          id: "review",
          workspace(context) {
            seen({
              configured: context.context.get("configured"),
              inputReady: context.context.get("input-ready"),
              prepared: context.context.get("prepared"),
            })
            return {
              sources: {
                pullRequest: {
                  mount: "pull-request",
                  async getKeys() {
                    return ["summary.md"]
                  },
                  async getItem(key: string) {
                    return { content: "review", key }
                  },
                },
              },
            }
          },
        }),
      ],
    }, runtime(), {}, emptyWorkspace() as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })

    expect(seen).toHaveBeenCalledWith({
      configured: true,
      inputReady: true,
      prepared: true,
    })
    expect(resolved.workspaceDefinition?.sources).toHaveProperty("pullRequest")
  })

  it("preserves writable workspace methods when applying workspace contributions", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const workspace = writableWorkspace()

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "review",
          workspace: {
            sources: {
              pullRequest: {
                materialize: "lazy",
                mount: "pull-request",
                async getKeys() {
                  return ["summary.md"]
                },
                async getItem(key: string) {
                  return { content: "review context", key }
                },
              },
            },
          },
        }),
      ],
    }, runtime(), {}, workspace as never, "write", {
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })

    await expect(resolved.workspace?.fs.readFile("pull-request/summary.md")).resolves.toBe("review context")
    const resolvedWorkspace = resolved.workspace
    if (!resolvedWorkspace || !("writeFile" in resolvedWorkspace.fs) || typeof resolvedWorkspace.fs.writeFile !== "function") {
      throw new Error("Expected a writable Workspace facade.")
    }
    await resolvedWorkspace.fs.writeFile("artifacts/review.md", "ok")
    await expect(workspace.fs.readFile("artifacts/review.md")).resolves.toBe("ok")
    expect(resolvedWorkspace.tools).toHaveProperty("write", expect.any(Function))
  })

  it("rejects duplicate invocation context values", async () => {
    const { defineAgent, defineCapability } = await import("../src/index.ts")
    const { runAgentWithContext } = await import("../src/internal/agent-run.ts")

    const agent = defineAgent({
      capabilities: [
        defineCapability({
          id: "mode",
          configure(context) {
            context.context.set("mode", "support")
          },
        }),
      ],
      driver: { run: () => "ok" },
    })

    await expect(runAgentWithContext(agent, runtime(), {
      context: { mode: "technical" },
    })).rejects.toThrow('Invocation context value "mode" is already set')
  })

  it("ignores caller-supplied source-resolution definitions while applying workspace contributions", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")

    const resolved = await resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "review",
          workspace: {
            rules: {
              "artifacts/**": { write: true },
            },
          },
        }),
      ],
    }, runtime(), {
      context: {
        "workspace.sourceResolution.definition": {
          name: "review",
          sources: {
            injected: {
              mount: "injected",
              async getKeys() {
                return ["secret.md"]
              },
              async getItem(key: string) {
                return { content: "secret", key }
              },
            },
          },
        },
      },
    }, emptyWorkspace() as never, "read", {
      workspaceDefinition: {
        name: "review",
        sources: {},
      },
    })

    expect(resolved.workspaceDefinition?.sources).toEqual({})
    expect(resolved.workspaceDefinition?.rules).toHaveProperty("artifacts/**")
  })

  it("closes streamed and Response outputs after consumption", async () => {
    const { defineAgent } = await import("../src/index.ts")
    const { runAgentWithContext, streamAgentInline } = await import("../src/internal/agent-run.ts")
    const order: string[] = []
    const capability = {
      close: () => { order.push("close") },
      id: "cleanup",
    }

    const stream = await streamAgentInline(defineAgent({
      capabilities: [capability],
      driver: { run: () => (async function* () {
          yield "hello"
          order.push("stream:done")
        })() },
    }), runtime(), {})

    for await (const _event of stream as AsyncIterable<unknown>) {}
    expect(order).toEqual(["stream:done", "close"])

    order.length = 0
    const response = await runAgentWithContext(defineAgent({
      capabilities: [capability],
      driver: { run: () => new Response("ok") },
    }), runtime(), {})
    await expect((response as Response).text()).resolves.toBe("ok")
    expect(order).toEqual(["close"])
  })

  it("returns the source iterator when streamed output consumption stops early", async () => {
    const { withCapabilityCleanup } = await import("../src/capability-runtime.ts")
    const close = vi.fn(async () => {})
    const iterator = {
      next: vi.fn(async () => ({ done: false as const, value: "hello" })),
      return: vi.fn(async () => ({ done: true as const, value: undefined })),
    }
    const stream = {
      [Symbol.asyncIterator]: () => iterator,
    }

    for await (const _chunk of withCapabilityCleanup(stream, close)) break

    expect(iterator.return).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledWith({ completed: false, failed: false })
  })

  it("does not advance streamed output after its invocation is already aborted", async () => {
    const { withCapabilityCleanup } = await import("../src/capability-runtime.ts")
    const reason = new Error("invocation cancelled")
    const controller = new AbortController()
    const close = vi.fn(async () => {})
    const iterator = {
      next: vi.fn(async () => ({ done: false as const, value: "unexpected work" })),
      return: vi.fn(async () => ({ done: true as const, value: undefined })),
    }
    const stream = withCapabilityCleanup({ [Symbol.asyncIterator]: () => iterator }, close, {
      abortSignal: controller.signal,
    })

    controller.abort(reason)
    await expect(stream[Symbol.asyncIterator]().next()).rejects.toBe(reason)

    expect(iterator.next).not.toHaveBeenCalled()
    expect(iterator.return).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledExactlyOnceWith({ error: reason, failed: true })
  })

  it("closes a fatal error event as a failed stream without pulling later output", async () => {
    const { withCapabilityCleanup } = await import("../src/capability-runtime.ts")
    const close = vi.fn(async () => {})
    let continued = false
    const source = (async function* () {
      yield { type: "error", error: "Budget exhausted" }
      continued = true
      yield { type: "text-delta", text: "Must not emit" }
    })()
    const events: unknown[] = []
    for await (const event of withCapabilityCleanup(source, close)) events.push(event)

    expect(events).toEqual([{ type: "error", error: "Budget exhausted" }])
    expect(continued).toBe(false)
    expect(close).toHaveBeenCalledExactlyOnceWith({ error: expect.objectContaining({ message: "Budget exhausted" }), failed: true })
  })

  it("continues recoverable error events and completes normal stream cleanup", async () => {
    const { withCapabilityCleanup } = await import("../src/capability-runtime.ts")
    const close = vi.fn(async () => {})
    const events = [{ type: "error", error: "retrying", recoverable: true }, { type: "text-delta", text: "Recovered" }, { type: "finish" }]
    const source = (async function* () { yield* events })()
    const received: unknown[] = []
    for await (const event of withCapabilityCleanup(source, close)) received.push(event)

    expect(received).toEqual(events)
    expect(close).toHaveBeenCalledExactlyOnceWith({ completed: true, failed: false })
  })

  it("finishes stream cleanup when provider cancellation throws synchronously", async () => {
    const { withCapabilityCleanup } = await import("../src/capability-runtime.ts")
    const close = vi.fn(async () => {})
    const iterator = {
      next: vi.fn(async () => ({ done: false as const, value: "partial" })),
      return: vi.fn(async () => ({ done: true as const, value: undefined })),
    }
    const cancelOnAbort = vi.fn(() => { throw new Error("provider cancellation failed") })
    const stream = withCapabilityCleanup({ [Symbol.asyncIterator]: () => iterator }, close, { cancelOnAbort })

    for await (const _chunk of stream) break

    expect(cancelOnAbort).toHaveBeenCalledOnce()
    expect(iterator.return).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledExactlyOnceWith({ completed: false, failed: false })
  })

  it("runs stream cleanup once when provider cancellation aborts the invocation", async () => {
    const { withCapabilityCleanup } = await import("../src/capability-runtime.ts")
    const controller = new AbortController()
    const close = vi.fn(async () => {})
    const iterator = {
      next: vi.fn(async () => ({ done: false as const, value: "partial" })),
      return: vi.fn(async () => ({ done: true as const, value: undefined })),
    }
    const cancelOnAbort = vi.fn(async () => { controller.abort() })
    const stream = withCapabilityCleanup({ [Symbol.asyncIterator]: () => iterator }, close, {
      abortSignal: controller.signal,
      cancelOnAbort,
    })

    for await (const _chunk of stream) break

    expect(cancelOnAbort).toHaveBeenCalledOnce()
    expect(iterator.return).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledExactlyOnceWith({ completed: false, failed: false })
  })

  it("closes streamed output as failed when source iterator return rejects", async () => {
    const { withCapabilityCleanup } = await import("../src/capability-runtime.ts")
    const returnError = new Error("return failed")
    const close = vi.fn(async () => {})
    const iterator = {
      next: vi.fn(async () => ({ done: false as const, value: "hello" })),
      return: vi.fn(async () => { throw returnError }),
    }
    const stream = {
      [Symbol.asyncIterator]: () => iterator,
    }

    const consume = async () => {
      for await (const _chunk of withCapabilityCleanup(stream, close)) break
    }

    await expect(consume()).rejects.toThrow("return failed")
    expect(close).toHaveBeenCalledWith({ error: returnError, failed: true })
  })

  it("closes streamed output as failed when source iterator return throws synchronously", async () => {
    const { withCapabilityCleanup } = await import("../src/capability-runtime.ts")
    const returnError = new Error("return failed")
    const close = vi.fn(async () => {})
    const iterator = {
      next: vi.fn(async () => ({ done: false as const, value: "hello" })),
      return: vi.fn(() => { throw returnError }),
    }
    const stream = {
      [Symbol.asyncIterator]: () => iterator,
    }

    const consume = async () => {
      for await (const _chunk of withCapabilityCleanup(stream, close)) break
    }

    await expect(consume()).rejects.toThrow("return failed")
    expect(close).toHaveBeenCalledWith({ error: returnError, failed: true })
  })

  it("preserves read-only Response metadata while wrapping body cleanup", async () => {
    const { withResponseCleanup } = await import("../src/capability-runtime.ts")
    const source = await fetch("data:text/plain,ok")
    const response = await withResponseCleanup(source, async () => {}) as Response

    expect(response.url).toBe(source.url)
    expect(response.redirected).toBe(source.redirected)
    expect(response.type).toBe(source.type)
    await expect(response.text()).resolves.toBe("ok")
  })

  it("closes Response outputs when the body is canceled", async () => {
    const { withResponseCleanup } = await import("../src/capability-runtime.ts")
    const order: string[] = []

    const response = await withResponseCleanup(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("partial"))
      },
    })), async () => { order.push("close") }) as Response

    await response.body?.cancel()
    expect(order).toEqual(["close"])
  })

  it("passes Response cancel reasons into cleanup", async () => {
    const { withResponseCleanup } = await import("../src/capability-runtime.ts")
    const cleanupErrors: unknown[] = []
    const responseBody = new ReadableStream()
    vi.spyOn(responseBody, "getReader").mockReturnValue({
      cancel: vi.fn(async () => {}),
      read: vi.fn(() => new Promise(() => {})),
      releaseLock: vi.fn(),
      closed: Promise.resolve(undefined),
    } as never)
    const response = await withResponseCleanup(new Response(responseBody), async outcome => { cleanupErrors.push(outcome) }) as Response

    await response.body?.cancel("client disconnected")

    expect(cleanupErrors).toEqual([{ error: "client disconnected", failed: true }])
  })

  it("passes Response cancel errors into cleanup", async () => {
    const { withResponseCleanup } = await import("../src/capability-runtime.ts")
    const cancelError = new Error("cancel failed")
    const cleanupErrors: unknown[] = []
    const responseBody = new ReadableStream()
    vi.spyOn(responseBody, "getReader").mockReturnValue({
      cancel: vi.fn(async () => { throw cancelError }),
      read: vi.fn(() => new Promise(() => {})),
      releaseLock: vi.fn(),
      closed: Promise.resolve(undefined),
    } as never)

    const response = await withResponseCleanup(new Response(responseBody), async outcome => { cleanupErrors.push(outcome) }) as Response

    await expect(response.body?.cancel()).rejects.toThrow("cancel failed")
    expect(cleanupErrors).toEqual([{ error: cancelError, failed: true }])
  })

  it("rejects write workspace requirements when the run workspace is read-only", async () => {
    const { defineCapability, resolveAgentCapabilities } = await import("../src/capability-runtime.ts")
    const workspace = {
      fs: {
        exists: vi.fn(async () => true),
      },
    }

    await expect(resolveAgentCapabilities({
      capabilities: [
        defineCapability({
          id: "writer",
          requires: [{ workspace: { mode: "write", required: true } }],
        }),
      ],
    }, runtime(), {}, workspace as never, "read")).rejects.toThrow("requires workspace.mode: \"write\"")
  })

  it("runs model-backed capability lifecycle once per agent run", async () => {
    vi.doMock("ai", () => ({
      jsonSchema: vi.fn(schema => schema),
      wrapLanguageModel: ({ model }: { model: unknown }) => model,
      ToolLoopAgent: class {
        async generate() {
          return { text: "ok" }
        }
      },
      isStepCount: () => () => false,
    }))

    try {
      const { defineAgent } = await import("../src/index.ts")
      const { runAgentWithContext } = await import("../src/internal/agent-run.ts")
      const order: string[] = []
      const agent = defineAgent({
        capabilities: [{
          close: () => { order.push("close") },
          configure: () => { order.push("configure") },
          id: "tracked",
        }],
        driver: { model: {} as never },
      })

      await expect(runAgentWithContext(agent, runtime(), {})).resolves.toMatchObject({ text: "ok" })
      expect(order).toEqual(["configure", "close"])
    }
    finally {
      vi.doUnmock("ai")
    }
  })

  it("does not close model-backed capability contexts twice when cleanup fails", async () => {
    vi.doMock("ai", () => ({
      jsonSchema: vi.fn(schema => schema),
      wrapLanguageModel: ({ model }: { model: unknown }) => model,
      ToolLoopAgent: class {
        async generate() {
          return { text: "ok" }
        }
      },
      isStepCount: () => () => false,
    }))

    try {
      const { defineAgent } = await import("../src/index.ts")
      const { runAgentWithContext } = await import("../src/internal/agent-run.ts")
      const close = vi.fn(() => {
        throw new Error("cleanup failed")
      })
      const agent = defineAgent({
        capabilities: [{
          close,
          id: "tracked",
        }],
        driver: { model: {} as never },
      })

      await expect(runAgentWithContext(agent, runtime(), {})).rejects.toThrow("cleanup failed")
      expect(close).toHaveBeenCalledTimes(1)
    }
    finally {
      vi.doUnmock("ai")
    }
  })

  it("does not run invocation-scoped capability phases during agent resolution", async () => {
    vi.doMock("ai", () => ({
      jsonSchema: vi.fn(schema => schema),
      wrapLanguageModel: ({ model }: { model: unknown }) => model,
      ToolLoopAgent: class {
        async generate() {
          return { text: "ok" }
        }
      },
      isStepCount: () => () => false,
    }))

    try {
      const { defineAgent } = await import("../src/index.ts")
      const { runAgentWithContext } = await import("../src/internal/agent-run.ts")
      const order: string[] = []
      const agent = defineAgent({
        capabilities: [{
          id: "tracked",
          input: () => { order.push("input") },
          resolve: () => { order.push("resolve") },
        }],
        driver: { model: {} as never },
      })

      await agent.resolve(runtime() as never)
      expect(order).toEqual([])

      await runAgentWithContext(agent, runtime(), { messages: [createMessage({ role: "user", text: "hello" })] })
      expect(order).toEqual(["input", "resolve"])
    }
    finally {
      vi.doUnmock("ai")
    }
  })

  it("round-trips Capability CLI exposure through resolved Agent Definitions", async () => {
    const { defineAgent, defineCapability } = await import("../src/index.ts")
    const { runAgentInline } = await import("../src/internal/agent-run.ts")
    const inventory = defineCapability({
      cli: {
        commands: {
          list: {
            run: () => [{ id: "item_1" }],
          },
        },
        name: "inventory",
      },
      id: "inventory-runtime",
    })
    const exposed = defineAgent({
      capabilities: [inventory],
      name: "chat",
      driver: { run: context => Object.keys(context.tools || {}) },
    })
    const hidden = defineAgent({
      capabilities: [inventory],
      cli: { capabilities: false },
      name: "chat",
      driver: { run: context => Object.keys(context.tools || {}) },
    })

    await expect(runAgentInline(exposed, runtime(), {}, { output: "raw" })).resolves.toEqual(["inventory"])
    await expect(runAgentInline(hidden, runtime(), {}, { output: "raw" })).resolves.toEqual([])
  })
})

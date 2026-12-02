import { ViteHubError } from "@vite-hub/runtime"
import { describe, expect, it, vi } from "vitest"

import type { MemoryRecord, MemoryStoreAdapter } from "../src/capabilities/memory.ts"

const runtime = () => ({
  memo: vi.fn(),
  runtime: "unknown" as const,
  waitUntil: vi.fn(),
})

function memoryRecord(record: Partial<MemoryRecord> & Pick<MemoryRecord, "content" | "id" | "kind">): MemoryRecord {
  return {
    content: record.content,
    createdAt: record.createdAt || "2026-05-18T00:00:00.000Z",
    digest: record.digest || `sha256:${record.id}`,
    id: record.id,
    kind: record.kind,
    scope: record.scope || { agent: "support" },
    status: record.status || "active",
    store: record.store || "agent",
    updatedAt: record.updatedAt || "2026-05-18T00:00:00.000Z",
    version: record.version || 1,
    ...(record.confidence === undefined ? {} : { confidence: record.confidence }),
    ...(record.metadata === undefined ? {} : { metadata: record.metadata }),
    ...(record.pinned === undefined ? {} : { pinned: record.pinned }),
    ...(record.provenance === undefined ? {} : { provenance: record.provenance }),
    ...(record.supersedes === undefined ? {} : { supersedes: record.supersedes }),
    ...(record.tags === undefined ? {} : { tags: record.tags }),
    ...(record.title === undefined ? {} : { title: record.title }),
  }
}

describe("agent memory capability", () => {
  it("adds record-oriented memory tools", async () => {
    const records = [memoryRecord({
      content: "Use gh CLI for GitHub operations.",
      id: "mem_1",
      kind: "procedural",
      pinned: true,
      title: "GitHub workflow",
    })]
    const adapter: MemoryStoreAdapter = {
      append: vi.fn(async request => ({ action: "created" as const, item: memoryRecord({ ...request, id: "mem_2" }) })),
      delete: vi.fn(async request => ({ deletedId: request.id, ok: true as const, tombstoneId: "mem_del_1" })),
      export: vi.fn(async () => ({ items: records })),
      read: vi.fn(async request => ({ item: records.find(record => record.id === request.id) || null })),
      search: vi.fn(async () => ({ items: [{ createdAt: records[0]!.createdAt, id: "mem_1", kind: "procedural", snippet: records[0]!.content, title: records[0]!.title, updatedAt: records[0]!.updatedAt }] })),
    }
    const { defineAgent } = await import("../src/index.ts")
    const { runAgentWithContext } = await import("../src/internal/agent-run.ts")
    const { memory } = await import("../src/capabilities.ts")
    let capturedTools: Record<string, { execute: (input: unknown) => Promise<unknown> | unknown, policy?: unknown }> = {}
    const agent = defineAgent({
      driver: { async run(context) {
          capturedTools = context.tools as typeof capturedTools
          return { text: Object.keys(context.tools || {}).sort().join(",") }
        } },
      capabilities: [
        memory({
          stores: {
            agent: {
              adapter,
              allowKinds: ["procedural", "semantic"],
              scope: { agent: "support" },
              write: { mode: "tool" },
            },
          },
        }),
      ],
    })

    await expect(runAgentWithContext(agent, runtime(), {})).resolves.toMatchObject({
      text: "memory_delete,memory_read,memory_remember,memory_search",
    })
    await expect(capturedTools.memory_search!.execute({ query: "github" })).resolves.toMatchObject({ items: [{ id: "mem_1" }] })
    await expect(capturedTools.memory_read!.execute({ id: "mem_1" })).resolves.toMatchObject({ item: { id: "mem_1" } })
    await expect(capturedTools.memory_remember!.execute({ content: "Prefer workspace JSONL.", kind: "semantic" })).resolves.toMatchObject({ item: { id: "mem_2" } })
    await expect(capturedTools.memory_delete!.execute({ id: "mem_1", reason: "obsolete" })).resolves.toMatchObject({ ok: true })
    expect(capturedTools.memory_remember!.policy).toBeUndefined()
  })

  it("enforces memory write mode for the selected store", async () => {
    const writable: MemoryStoreAdapter = {
      append: vi.fn(async request => ({ action: "created" as const, item: memoryRecord({ ...request, id: "mem_1" }) })),
      delete: vi.fn(async request => ({ deletedId: request.id, ok: true as const, tombstoneId: "mem_del_1" })),
      export: vi.fn(async () => ({ items: [] })),
      read: vi.fn(),
      search: vi.fn(),
    }
    const readonly: MemoryStoreAdapter = {
      append: vi.fn(),
      delete: vi.fn(),
      export: vi.fn(async () => ({ items: [] })),
      read: vi.fn(),
      search: vi.fn(),
    }
    const { defineAgent } = await import("../src/index.ts")
    const { runAgentWithContext } = await import("../src/internal/agent-run.ts")
    const { memory } = await import("../src/capabilities.ts")
    let capturedTools: Record<string, { execute: (input: unknown) => Promise<unknown> | unknown, policy?: (context: { input?: unknown }) => unknown }> = {}
    const agent = defineAgent({
      driver: { async run(context) {
          capturedTools = context.tools as typeof capturedTools
          return { text: "ok" }
        } },
      capabilities: [
        memory({
          stores: {
            agent: {
              adapter: writable,
              scope: { agent: "support" },
              write: { mode: "tool" },
            },
            guarded: {
              adapter: writable,
              scope: { agent: "support" },
              write: { mode: "tool", policy: "deny" },
            },
            readonly: {
              adapter: readonly,
              scope: { agent: "support" },
            },
          },
        }),
      ],
    })

    await runAgentWithContext(agent, runtime(), {})
    expect(await capturedTools.memory_remember!.policy!({ input: { store: "agent" } })).toBe("allow")
    expect(await capturedTools.memory_remember!.policy!({ input: { store: "guarded" } })).toBe("deny")
    await expect(Promise.resolve().then(() => capturedTools.memory_remember!.execute({ content: "Keep this.", kind: "semantic", store: "readonly" }))).rejects.toThrow("does not allow writes")
    await expect(Promise.resolve().then(() => capturedTools.memory_delete!.execute({ id: "mem_1", store: "readonly" }))).rejects.toThrow("does not allow writes")
    expect(readonly.append).not.toHaveBeenCalled()
    expect(readonly.delete).not.toHaveBeenCalled()
  })

  it("enforces per-store read permissions for selected stores", async () => {
    const readable: MemoryStoreAdapter = {
      append: vi.fn(),
      delete: vi.fn(),
      export: vi.fn(async () => ({ items: [] })),
      read: vi.fn(async () => ({ item: null })),
      search: vi.fn(async () => ({ items: [] })),
    }
    const hidden: MemoryStoreAdapter = {
      append: vi.fn(),
      delete: vi.fn(),
      export: vi.fn(async () => ({ items: [] })),
      read: vi.fn(),
      search: vi.fn(),
    }
    const { defineAgent } = await import("../src/index.ts")
    const { runAgentWithContext } = await import("../src/internal/agent-run.ts")
    const { memory } = await import("../src/capabilities.ts")
    let capturedTools: Record<string, { execute: (input: unknown) => Promise<unknown> | unknown }> = {}
    const agent = defineAgent({
      driver: { async run(context) {
          capturedTools = context.tools as typeof capturedTools
          return { text: Object.keys(context.tools || {}).sort().join(",") }
        } },
      capabilities: [
        memory({
          stores: {
            agent: {
              adapter: readable,
              scope: { agent: "support" },
            },
            hidden: {
              adapter: hidden,
              read: { tools: { read: false, search: false } },
              scope: { agent: "support" },
            },
          },
        }),
      ],
    })

    await expect(runAgentWithContext(agent, runtime(), {})).resolves.toMatchObject({
      text: "memory_read,memory_search",
    })
    await expect(Promise.resolve().then(() => capturedTools.memory_search!.execute({ query: "anything", store: "hidden" }))).rejects.toThrow("does not allow search")
    await expect(Promise.resolve().then(() => capturedTools.memory_read!.execute({ id: "mem_1", store: "hidden" }))).rejects.toThrow("does not allow read")
    expect(hidden.search).not.toHaveBeenCalled()
    expect(hidden.read).not.toHaveBeenCalled()
  })

  it("uses the sole configured memory store as the default when no agent store exists", async () => {
    const adapter: MemoryStoreAdapter = {
      append: vi.fn(async request => ({ action: "created" as const, item: memoryRecord({ ...request, id: "mem_1" }) })),
      delete: vi.fn(async request => ({ deletedId: request.id, ok: true as const, tombstoneId: "mem_del_1" })),
      export: vi.fn(async () => ({ items: [] })),
      read: vi.fn(),
      search: vi.fn(async () => ({ items: [] })),
    }
    const { defineAgent } = await import("../src/index.ts")
    const { runAgentWithContext } = await import("../src/internal/agent-run.ts")
    const { memory } = await import("../src/capabilities.ts")
    let capturedTools: Record<string, { execute: (input: unknown) => Promise<unknown> | unknown }> = {}
    const agent = defineAgent({
      driver: { async run(context) {
          capturedTools = context.tools as typeof capturedTools
          return { text: "ok" }
        } },
      capabilities: [
        memory({
          stores: {
            project: {
              adapter,
              scope: { project: "vitehub" },
              write: { mode: "tool" },
            },
          },
        }),
      ],
    })

    await runAgentWithContext(agent, runtime(), {})
    await capturedTools.memory_search!.execute({ query: "anything" })
    await capturedTools.memory_remember!.execute({ content: "Remember this.", kind: "semantic" })
    expect(adapter.search).toHaveBeenCalledWith(expect.objectContaining({ store: "project" }))
    expect(adapter.append).toHaveBeenCalledWith(expect.objectContaining({ store: "project" }))
  })

  it("requires an explicit store when multiple stores are configured without an agent default", async () => {
    const adapter: MemoryStoreAdapter = {
      append: vi.fn(),
      delete: vi.fn(),
      export: vi.fn(async () => ({ items: [] })),
      read: vi.fn(),
      search: vi.fn(),
    }
    const { defineAgent } = await import("../src/index.ts")
    const { runAgentWithContext } = await import("../src/internal/agent-run.ts")
    const { memory } = await import("../src/capabilities.ts")
    let capturedTools: Record<string, { execute: (input: unknown) => Promise<unknown> | unknown }> = {}
    const agent = defineAgent({
      driver: { async run(context) {
          capturedTools = context.tools as typeof capturedTools
          return { text: "ok" }
        } },
      capabilities: [
        memory({
          stores: {
            project: { adapter, scope: { project: "vitehub" } },
            user: { adapter, scope: { user: "u_1" } },
          },
        }),
      ],
    })

    await runAgentWithContext(agent, runtime(), {})
    await expect(Promise.resolve().then(() => capturedTools.memory_search!.execute({ query: "anything" }))).rejects.toThrow("pass `store` explicitly")
  })

  it("adds input schemas to memory tools", async () => {
    const adapter: MemoryStoreAdapter = {
      append: vi.fn(),
      delete: vi.fn(),
      export: vi.fn(async () => ({ items: [] })),
      read: vi.fn(),
      search: vi.fn(),
    }
    const { defineAgent } = await import("../src/index.ts")
    const { runAgentWithContext } = await import("../src/internal/agent-run.ts")
    const { memory } = await import("../src/capabilities.ts")
    let capturedTools: Record<string, { inputSchema?: unknown }> = {}
    const agent = defineAgent({
      driver: { async run(context) {
          capturedTools = context.tools as typeof capturedTools
          return { text: "ok" }
        } },
      capabilities: [
        memory({
          stores: {
            agent: {
              adapter,
              scope: { agent: "support" },
              write: { mode: "tool" },
            },
          },
        }),
      ],
    })

    await runAgentWithContext(agent, runtime(), {})
    expect(capturedTools.memory_search?.inputSchema).toMatchObject({ required: ["query"], type: "object" })
    expect(capturedTools.memory_read?.inputSchema).toMatchObject({ required: ["id"], type: "object" })
    expect(capturedTools.memory_remember?.inputSchema).toMatchObject({ required: ["content", "kind"], type: "object" })
    expect(capturedTools.memory_delete?.inputSchema).toMatchObject({ required: ["id"], type: "object" })
  })

  it("does not expose memory write tools unless at least one store opts in", async () => {
    const adapter: MemoryStoreAdapter = {
      append: vi.fn(),
      delete: vi.fn(),
      export: vi.fn(async () => ({ items: [] })),
      read: vi.fn(),
      search: vi.fn(),
    }
    const { defineAgent } = await import("../src/index.ts")
    const { runAgentWithContext } = await import("../src/internal/agent-run.ts")
    const { memory } = await import("../src/capabilities.ts")
    const agent = defineAgent({
      driver: { async run(context) {
          return { text: Object.keys(context.tools || {}).sort().join(",") }
        } },
      capabilities: [
        memory({
          stores: {
            agent: {
              adapter,
              scope: { agent: "support" },
            },
          },
        }),
      ],
    })

    await expect(runAgentWithContext(agent, runtime(), {})).resolves.toMatchObject({
      text: "memory_read,memory_search",
    })
  })

  it("persists workspace JSONL memory as append-only events", async () => {
    const files = new Map<string, string>()
    const { workspaceJsonlMemoryStore } = await import("../src/capabilities.ts")
    const adapter = await workspaceJsonlMemoryStore({ path: ".vitehub/memory/test.jsonl" }).create({
      workspace: {
        fs: {
          appendFile: async (path: string, content: string) => files.set(path, `${files.get(path) || ""}${content}`),
          mkdir: vi.fn(),
          readFile: async (path: string) => files.get(path) || "",
          writeFile: vi.fn(),
        },
      },
    } as never)

    const created = await adapter.append({
      content: "Memory is scoped durable context.",
      kind: "semantic",
      scope: { agent: "support" },
      store: "agent",
      title: "Memory definition",
    })
    await expect(adapter.search({ query: "scoped", scope: { agent: "support" }, store: "agent" })).resolves.toMatchObject({
      items: [{ id: created.item.id }],
    })
    await adapter.delete({ id: created.item.id, scope: { agent: "support" }, store: "agent" })
    await expect(adapter.read({ id: created.item.id, scope: { agent: "support" }, store: "agent" })).resolves.toEqual({ item: null })
    expect(files.get(".vitehub/memory/test.jsonl")?.trim().split("\n")).toHaveLength(2)
  })

  it.each(["memory", "local"] as const)("keeps every memory of 5 parallel saves on a %s Workspace", async (driver) => {
    const { mkdtemp, rm } = await import("node:fs/promises")
    const { tmpdir } = await import("node:os")
    const { join } = await import("node:path")
    const { useWorkspace } = await import("@vite-hub/workspace")
    const { registerWorkspace } = await import("@vite-hub/workspace/test")
    const { workspaceJsonlMemoryStore } = await import("../src/capabilities.ts")
    const root = await mkdtemp(join(tmpdir(), "vitehub-agent-memory-"))
    try {
      const name = `agent-memory-${driver}`
      registerWorkspace(name, { store: driver === "local" ? { driver, root, locks: "process" } : { driver } })
      const workspace = useWorkspace(name, { mode: "write" })
      const adapter = await workspaceJsonlMemoryStore().create({ workspace } as never)
      const facts = ["one", "two", "three", "four", "five"].map(fact => `Fact ${fact}.`)

      const saved = await Promise.all(facts.map(async content => await adapter.append({ content, kind: "semantic", scope: { agent: "support" }, store: "agent" })))

      expect(saved.map(result => result.action)).toEqual(facts.map(() => "created"))
      const found = await adapter.search({ limit: 10, query: "Fact", scope: { agent: "support" }, store: "agent" })
      expect(found.items.map(item => item.snippet).sort()).toEqual([...facts].sort())
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("reads a missing JSONL file as empty memory and fails on other read errors", async () => {
    const { workspaceJsonlMemoryStore } = await import("../src/capabilities.ts")
    const store = (error: Error) => workspaceJsonlMemoryStore().create({
      workspace: {
        fs: {
          appendFile: vi.fn(),
          mkdir: vi.fn(),
          readFile: async () => { throw error },
          writeFile: vi.fn(),
        },
      },
    } as never)
    const request = { query: "anything", scope: { agent: "support" }, store: "agent" }

    const missing = await store(Object.assign(new Error("ENOENT: memory/memory.jsonl"), { code: "ENOENT" }))
    await expect(missing.search(request)).resolves.toEqual({ items: [] })
    const notFound = await store(new ViteHubError("WORKSPACE_NOT_FOUND", "[vitehub] Workspace file does not exist: memory/memory.jsonl."))
    await expect(notFound.search(request)).resolves.toEqual({ items: [] })
    const denied = await store(Object.assign(new Error("EACCES: memory/memory.jsonl"), { code: "EACCES" }))
    await expect(denied.search(request)).rejects.toThrow("EACCES")
  })

  it("throws AGENT_MEMORY_EVENT_INVALID for a JSONL line that is not a memory event, and skips a torn last line", async () => {
    const { workspaceJsonlMemoryStore } = await import("../src/capabilities.ts")
    const valid = { op: "delete", deletedAt: "2026-11-01T00:00:00.000Z", digest: "d", id: "mem_1", scope: { agent: "support" }, store: "agent", tombstoneId: "mem_del_1", version: 1 }
    const store = (contents: string) => workspaceJsonlMemoryStore({ path: "memory/memory.jsonl" }).create({
      workspace: { fs: { appendFile: vi.fn(), mkdir: vi.fn(), readFile: async () => contents, writeFile: vi.fn() } },
    } as never)
    const request = { query: "", scope: { agent: "support" }, store: "agent" }

    const torn = await store(`${JSON.stringify(valid)}\n{"op":"upse`)
    await expect(torn.search(request)).resolves.toEqual({ items: [] })
    for (const line of [{ op: "upsert", store: "agent" }, { ...valid, scope: "support" }, { ...valid, op: "rename" }]) {
      const broken = await store(`${JSON.stringify(valid)}\n${JSON.stringify(line)}\n`)
      await expect(broken.search(request)).rejects.toMatchObject({ code: "AGENT_MEMORY_EVENT_INVALID", why: expect.stringContaining("memory/memory.jsonl:2") })
    }
  })

  it("rejects store retention, which memory() does not apply", async () => {
    const { memory } = await import("../src/capabilities.ts")
    const adapter = { create: vi.fn(), kind: "test" }
    // Untyped JS config can still pass the removed option.
    const stores = { agent: { adapter, retention: { hardDelete: true }, scope: { agent: "support" } } } as never
    expect(() => memory({ stores })).toThrow(/Memory store "agent" sets retention/)
  })

  it("uses a workspace-level JSONL path by default", async () => {
    const files = new Map<string, string>()
    const { workspaceJsonlMemoryStore } = await import("../src/capabilities.ts")
    const adapter = await workspaceJsonlMemoryStore().create({
      workspace: {
        fs: {
          appendFile: async (path: string, content: string) => files.set(path, `${files.get(path) || ""}${content}`),
          mkdir: vi.fn(),
          readFile: async (path: string) => files.get(path) || "",
          writeFile: vi.fn(),
        },
      },
    } as never)

    await adapter.append({
      content: "Default memory file.",
      kind: "semantic",
      scope: { agent: "support" },
      store: "agent",
    })

    expect(files.has("memory/memory.jsonl")).toBe(true)
  })

  it("writes root-level workspace JSONL memory without creating the current directory", async () => {
    const files = new Map<string, string>()
    const mkdir = vi.fn()
    const { workspaceJsonlMemoryStore } = await import("../src/capabilities.ts")
    const adapter = await workspaceJsonlMemoryStore({ path: "memory.jsonl" }).create({
      workspace: {
        fs: {
          appendFile: async (path: string, content: string) => files.set(path, `${files.get(path) || ""}${content}`),
          mkdir,
          readFile: async (path: string) => files.get(path) || "",
          writeFile: vi.fn(),
        },
      },
    } as never)

    await adapter.append({
      content: "Root memory file.",
      kind: "semantic",
      scope: { agent: "support" },
      store: "agent",
    })

    expect(mkdir).not.toHaveBeenCalled()
    expect(files.has("memory.jsonl")).toBe(true)
  })

  it("does not add thread scope unless configured", async () => {
    const adapter: MemoryStoreAdapter = {
      append: vi.fn(async request => ({ action: "created" as const, item: memoryRecord({ ...request, id: "mem_1" }) })),
      delete: vi.fn(),
      export: vi.fn(async () => ({ items: [] })),
      read: vi.fn(),
      search: vi.fn(),
    }
    const { defineAgent } = await import("../src/index.ts")
    const { runAgentWithContext } = await import("../src/internal/agent-run.ts")
    const { memory } = await import("../src/capabilities.ts")
    let capturedTools: Record<string, { execute: (input: unknown) => Promise<unknown> | unknown }> = {}
    const agent = defineAgent({
      driver: { async run(context) {
          capturedTools = context.tools as typeof capturedTools
          return { text: "ok" }
        } },
      capabilities: [
        memory({
          stores: {
            agent: {
              adapter,
              scope: { agent: "support" },
              write: { mode: "tool" },
            },
          },
        }),
      ],
    })

    await runAgentWithContext(agent, { ...runtime(), run: { runId: "run_1", threadId: "thread_1" } }, {})
    await capturedTools.memory_remember!.execute({ content: "Remember this.", kind: "semantic" })
    expect(adapter.append).toHaveBeenCalledWith(expect.objectContaining({
      provenance: expect.objectContaining({ threadId: "thread_1" }),
      scope: { agent: "support" },
    }))
  })

  it("supports explicit dynamic thread scoping", async () => {
    const adapter: MemoryStoreAdapter = {
      append: vi.fn(async request => ({ action: "created" as const, item: memoryRecord({ ...request, id: "mem_1" }) })),
      delete: vi.fn(),
      export: vi.fn(async () => ({ items: [] })),
      read: vi.fn(),
      search: vi.fn(),
    }
    const { defineAgent } = await import("../src/index.ts")
    const { runAgentWithContext } = await import("../src/internal/agent-run.ts")
    const { memory } = await import("../src/capabilities.ts")
    let capturedTools: Record<string, { execute: (input: unknown) => Promise<unknown> | unknown }> = {}
    const agent = defineAgent({
      driver: { async run(context) {
          capturedTools = context.tools as typeof capturedTools
          return { text: "ok" }
        } },
      capabilities: [
        memory({
          stores: {
            agent: {
              adapter,
              scope: context => ({ agent: "support", thread: context.run?.threadId }),
              write: { mode: "tool" },
            },
          },
        }),
      ],
    })

    await runAgentWithContext(agent, { ...runtime(), run: { runId: "run_1", threadId: "thread_1" } }, {})
    await capturedTools.memory_remember!.execute({ content: "Remember this.", kind: "semantic" })
    expect(adapter.append).toHaveBeenCalledWith(expect.objectContaining({
      scope: { agent: "support", thread: "thread_1" },
    }))
  })

  it("supersedes old workspace JSONL memory records", async () => {
    const files = new Map<string, string>()
    const { workspaceJsonlMemoryStore } = await import("../src/capabilities.ts")
    const adapter = await workspaceJsonlMemoryStore({ path: ".vitehub/memory/test.jsonl" }).create({
      workspace: {
        fs: {
          appendFile: async (path: string, content: string) => files.set(path, `${files.get(path) || ""}${content}`),
          mkdir: vi.fn(),
          readFile: async (path: string) => files.get(path) || "",
          writeFile: vi.fn(),
        },
      },
    } as never)

    const first = await adapter.append({
      content: "Old workflow.",
      kind: "procedural",
      scope: { agent: "support" },
      store: "agent",
    })
    const second = await adapter.append({
      content: "New workflow.",
      kind: "procedural",
      scope: { agent: "support" },
      store: "agent",
      supersedes: [first.item.id],
    })

    await expect(adapter.search({ query: "workflow", scope: { agent: "support" }, store: "agent" })).resolves.toMatchObject({
      items: [{ id: second.item.id }],
    })
    await expect(adapter.read({ id: first.item.id, scope: { agent: "support" }, store: "agent" })).resolves.toEqual({ item: null })
    const lines = files.get(".vitehub/memory/test.jsonl")?.trim().split("\n").map(line => JSON.parse(line)) || []
    expect(lines).toHaveLength(3)
    expect(lines.map(line => line.op)).toEqual(["upsert", "upsert", "supersede"])
  })
})

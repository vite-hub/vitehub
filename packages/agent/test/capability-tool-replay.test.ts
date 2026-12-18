import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { documents } from "../../content/src/collections.ts"
import { defineContent } from "../../content/src/index.ts"
import { historyWorkspace } from "../../content/test/history-workspace.ts"
import { resolveAgentCapabilities } from "../src/capability-runtime.ts"
import { blob, content, db, email, fetch, forge, gmail, i18n, kv, memory, page, papercuts, sandbox, webSearch } from "../src/capabilities.ts"

import type { AgentCapabilityDefinition, AgentToolSet } from "../src/types.ts"

type Replay = Record<string, "safe" | undefined>

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function resolved(capability: AgentCapabilityDefinition, handles: Record<string, unknown> = {}): Promise<AgentToolSet> {
  const runtime = { capabilities: handles, memo: vi.fn(), runtime: "unknown" as const, runtimeConfig: {}, waitUntil: vi.fn() }
  return (await resolveAgentCapabilities({ capabilities: [capability] }, runtime, { context: {} })).tools!
}

async function built(capability: AgentCapabilityDefinition, context: Record<string, unknown>): Promise<AgentToolSet> {
  if (!(capability.tools instanceof Function)) throw new Error(`${capability.id} must resolve its tools from the Invocation context`)
  return await capability.tools({ context: new Map(), ...context } as never) as AgentToolSet
}

async function contentRuntime() {
  const runtime = defineContent({
    workspace: await historyWorkspace(cleanup),
    collections: {
      docs: documents({ path: "docs/{locale}/*.md", locales: ["en", "es"], fields: { title: z.string() } }),
    },
    logger: false,
  })
  cleanup.push(() => runtime.dispose())
  return runtime
}

const memoryAdapter = { append: vi.fn(), delete: vi.fn(), export: vi.fn(), read: vi.fn(), search: vi.fn() }

const cases: Array<{ capability: string, tools: () => Promise<AgentToolSet>, replay: Replay }> = [
  {
    capability: "blob",
    tools: () => resolved(blob({ mode: "write" }), { blob: {} }),
    replay: { blob_edit: undefined, blob_read: "safe" },
  },
  {
    capability: "content",
    tools: async () => built(content({ operations: ["read", "write", "publish"] }), { capabilities: { content: await contentRuntime() } }),
    replay: {
      content_get_document: "safe",
      content_list_collections: "safe",
      content_list_documents: "safe",
      content_list_schedules: "safe",
      content_list_translations: "safe",
      content_publish: undefined,
      content_save_draft: undefined,
      content_schedule: undefined,
      content_status: "safe",
      content_unschedule: undefined,
    },
  },
  {
    capability: "db",
    tools: () => resolved(db({ mode: "write" }), { db: {} }),
    replay: { db_exec: undefined, db_query: undefined, db_schema: "safe" },
  },
  {
    capability: "email",
    tools: () => resolved(email({ from: "agent@example.com" }), { email: { send: vi.fn() } }),
    replay: { email_send: undefined },
  },
  {
    capability: "fetch",
    tools: () => resolved(fetch({ tools: { health: { request: { url: "https://status.example.com/health" }, responseType: "text" } } })),
    replay: { health: undefined },
  },
  {
    capability: "forge",
    tools: () => built(forge({
      forge: "github",
      mode: "write",
      operations: ["read_thread", "list_threads", "list_comments", "list_reviews", "list_files", "list_checks", "read_file", "list_ci_runs", "read_ci_log", "comment", "label", "review", "report_check", "rerun_check", "open_thread", "close", "merge"],
      repositories: ["acme/app"],
    }), {}),
    replay: {
      forge_close: undefined,
      forge_comment: undefined,
      forge_label: undefined,
      forge_list_checks: "safe",
      forge_list_ci_runs: "safe",
      forge_list_comments: "safe",
      forge_list_files: "safe",
      forge_list_reviews: "safe",
      forge_list_threads: "safe",
      forge_merge: undefined,
      forge_open_thread: undefined,
      forge_read_ci_log: "safe",
      forge_read_file: "safe",
      forge_read_thread: "safe",
      forge_report_check: undefined,
      forge_rerun_check: undefined,
      forge_review: undefined,
    },
  },
  {
    capability: "gmail",
    tools: () => built(gmail({ operations: ["search", "read", "draft"] }), {
      capabilities: { connections: { runtime: () => ({ call: vi.fn(), client: () => ({ call: vi.fn(), fetch: vi.fn() }) }) } },
    }),
    replay: { gmail_draft: undefined, gmail_read: "safe", gmail_search: "safe" },
  },
  {
    capability: "i18n",
    tools: () => built(i18n({ operations: ["read", "write", "publish"] }), {
      capabilities: { i18n: { missing: vi.fn(), publish: vi.fn(), save: vi.fn(), status: vi.fn() } },
    }),
    replay: { i18n_list_missing: "safe", i18n_publish: undefined, i18n_save_translation: undefined, i18n_status: "safe" },
  },
  {
    capability: "kv",
    tools: () => resolved(kv({ mode: "write" }), { kv: {} }),
    replay: { kv_edit: undefined, kv_read: "safe" },
  },
  {
    capability: "memory",
    tools: () => resolved(memory({ stores: { agent: { adapter: memoryAdapter, scope: { agent: "support" }, write: { mode: "tool" } } } })),
    replay: { memory_delete: undefined, memory_read: "safe", memory_remember: undefined, memory_search: "safe" },
  },
  {
    capability: "page",
    tools: () => built(page(), {
      capabilities: { realtime: { available: () => true, useRealtime: vi.fn() } },
      invocation: { input: { get: () => ({}) } },
      invoker: { id: "invoker-1", kind: "user", meta: { authUserId: "user-1" } },
      runtimeContext: { request: new Request("https://app.example.com/_vitehub/agents/settings/chat", { headers: { "x-vitehub-page": "4f1c2a0e-1b2c-4d5e-8f90-a1b2c3d4e5f6" } }) },
    }),
    replay: { page_act: undefined, page_query: "safe", page_snapshot: "safe" },
  },
  {
    capability: "papercuts",
    tools: () => resolved(papercuts({ report: vi.fn() })),
    replay: { report_papercut: undefined },
  },
  {
    capability: "sandbox",
    tools: () => built(sandbox({ commands: ["node"] }), { capabilities: { sandbox: { kind: "sandbox", value: { exec: vi.fn() } } }, workspace: {} }),
    replay: { sandbox_exec: undefined },
  },
  {
    capability: "webSearch",
    tools: () => resolved(webSearch({ mode: "tool", provider: "exa" })),
    replay: { web_read: "safe", web_search: "safe" },
  },
]

describe("replay of built-in Capability tools", () => {
  it.each(cases)("$capability sets replay only on its read tools", async ({ tools, replay }) => {
    const actual = Object.fromEntries(Object.entries(await tools()).map(([name, tool]) => [name, tool.replay]))

    expect(actual).toStrictEqual(replay)
  })
})

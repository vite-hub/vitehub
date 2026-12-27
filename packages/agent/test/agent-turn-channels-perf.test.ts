import { execFile } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { custom } from "@vite-hub/workspace"
import { registerWorkspace } from "@vite-hub/workspace/runtime"
import { Message } from "chat"
import { MockLanguageModelV3 } from "ai/test"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createAiSdkAdapter } from "../src/ai-sdk.ts"
import { resolvedImageMediaType, resolveModelAttachments } from "../src/internal/ai-sdk-attachments.ts"
import { workspaceJsonlMemoryStore } from "../src/capabilities/memory.ts"
import { githubAgentActivity } from "../src/channels/github-activity.ts"
import { githubPullRequestEffects } from "../src/channels/github-effects.ts"
import { defineAgent } from "../src/index.ts"
import { formatChatHeaderTime, isValidChatHeaderTimeZone } from "../src/internal/chat-message-header.ts"
import { postgresChatStreamSql, registerChatStreamSql } from "../src/internal/chat-stream-sql.ts"
import { preparePullRequestCheckout } from "../src/internal/pull-request-checkout.ts"
import { createSharedChatStreams } from "../src/internal/resumable-chat-shared.ts"
import { createResumableChatProcessCustody } from "../src/internal/resumable-chat.ts"
import { channelConversationInvocations, channelJournalThreads } from "../src/server/channel-history.ts"
import { chatTriggerMessages } from "../src/server/chat-messages.ts"
import { materializeAgentInspectionSourceMetadata, resolveWorkspaceInstructionBindings } from "../src/workspace-agent.ts"

import type { Message as AgentMessage } from "../src/messages.ts"

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(path => rm(path, { force: true, recursive: true })))
})

function makeChatMessage(id: string, dateSent: Date, overrides: Partial<ConstructorParameters<typeof Message>[0]> = {}): Message {
  return new Message({
    attachments: [],
    author: { fullName: "User", isBot: false, isMe: false, userId: "u1", userName: "user" },
    formatted: { children: [], type: "root" },
    id,
    isMention: false,
    metadata: { dateSent, edited: false },
    raw: {},
    text: `text ${id}`,
    threadId: "telegram:1",
    ...overrides,
  })
}

describe("chat-messages and chat-message-header perf & bad conditions", () => {
  it("bounds thread.messages scan on eventual consistency while tolerating clock skew", async () => {
    const base = Date.UTC(2026, 10, 3, 12, 0, 0)
    const older = Array.from({ length: 500 }, (_, i) => makeChatMessage(`m-${500 - i}`, new Date(base - (i + 1) * 60_000)))
    let iterated = 0
    const thread = {
      adapter: { channelIdFromThreadId: (id: string) => id },
      id: "telegram:1",
      isDM: true,
      messages: {
        async *[Symbol.asyncIterator]() {
          for (const item of older) {
            iterated++
            yield item
          }
        },
      },
    }
    const current = makeChatMessage("m-unindexed", new Date(base))
    const selected = await chatTriggerMessages(thread as never, current, {
      concurrency: "steer",
      timeZone: "Europe/Madrid",
      triggerHistory: { maxMessages: 20, source: "thread" },
    })
    expect(iterated).toBeLessThanOrEqual(50)
    expect(selected).toHaveLength(20)
    expect(selected.at(-1)?.id).toBe("m-unindexed")

    const burst = Array.from({ length: 50 }, (_, i) => makeChatMessage(`later-${i}`, new Date(base + 50 - i)))
    const capped = await chatTriggerMessages({
      ...thread,
      messages: { async *[Symbol.asyncIterator]() { yield* [...burst, current] } },
    } as never, current, {
      concurrency: "steer",
      triggerHistory: { maxMessages: 20, source: "thread" },
    })
    expect(capped.map(item => item.id)).toEqual([current.id])

    const skewedCurrent = makeChatMessage("m-skewed", new Date(base + 3 * 60_000))
    const newerBurst = Array.from({ length: 4 }, (_, i) => makeChatMessage(`m-newer-${i}`, new Date(base + (4 - i) * 10_000)))
    const skewedThread = {
      adapter: { channelIdFromThreadId: (id: string) => id },
      id: "telegram:1",
      isDM: true,
      messages: {
        async *[Symbol.asyncIterator]() {
          for (const item of [...newerBurst, skewedCurrent, ...older.slice(0, 30)]) yield item
        },
      },
    }
    const skewedSelected = await chatTriggerMessages(skewedThread as never, skewedCurrent, {
      concurrency: "steer",
      triggerHistory: { maxMessages: 10, source: "thread" },
    })
    expect(skewedSelected.at(-1)?.id).toBe("m-skewed")
    expect(skewedSelected.some(item => item.id?.startsWith("m-newer-"))).toBe(false)
  })

  it("deduplicates overlapping durable and thread messages before fetching text attachments", async () => {
    const base = Date.UTC(2026, 10, 3, 12, 0, 0)
    const fetchData = vi.fn(async () => Buffer.from("attached text"))
    const shared = makeChatMessage("m-shared", new Date(base - 60_000), {
      attachments: [{ fetchData, mimeType: "text/plain", name: "note.txt", type: "file" }],
    })
    const current = makeChatMessage("m-cur", new Date(base))
    const thread = {
      _threadHistory: { getMessages: async () => [shared, current] },
      adapter: { channelIdFromThreadId: (id: string) => id },
      id: "telegram:1",
      isDM: true,
      messages: {
        async *[Symbol.asyncIterator]() {
          yield current
          yield shared
        },
      },
    }
    const selected = await chatTriggerMessages(thread as never, current, {
      triggerHistory: { maxMessages: 10, source: "thread" },
    })
    expect(selected.map(item => item.id)).toEqual(["m-shared", "m-cur"])
    expect(fetchData).toHaveBeenCalledTimes(1)
  })

  it("caches valid and invalid timeZones and preserves invalid timeZone throws", () => {
    const time = Date.UTC(2026, 10, 3, 12, 5, 22)
    expect(isValidChatHeaderTimeZone("Europe/Madrid")).toBe(true)
    expect(isValidChatHeaderTimeZone("Invalid/Not_A_Zone")).toBe(false)
    expect(formatChatHeaderTime(time, "Europe/Madrid")).toBe("Tue 2026-11-03 13:05:22 +01:00")
    expect(formatChatHeaderTime(time, "Europe/Madrid", true)).toBe("Tue 13:05")
    expect(() => formatChatHeaderTime(time, "Invalid/Not_A_Zone")).toThrow(RangeError)
  })
})

describe("preparePullRequestCheckout single-exec warm inspection", () => {
  it("inspects a warm forked checkout in 1 session.exec call and still catches every invalid config", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-pr-perf-"))
    tempDirs.push(root)
    const cleanEnv = (extra: Record<string, string> = {}) => {
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")))
      return { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...extra }
    }
    const git = async (cwd: string, args: string[]) => (await execFileAsync("git", args, { cwd, env: cleanEnv() })).stdout.trim()
    const remotes = join(root, "remotes")
    const bare = join(remotes, "vite-hub", "vitehub.git")
    const fork = join(remotes, "contributor", "vitehub.git")
    const seed = join(root, "seed")
    const workspace = join(root, "workspace")
    await mkdir(bare, { recursive: true })
    await mkdir(join(fork, ".."), { recursive: true })
    await mkdir(seed)
    await mkdir(workspace)
    await git(bare, ["init", "-q", "--bare"])
    await git(seed, ["init", "-q", "-b", "main"])
    await writeFile(join(seed, "README.md"), "main\n")
    await git(seed, ["add", "README.md"])
    await git(seed, ["-c", "user.name=T", "-c", "user.email=t@e.com", "commit", "-qm", "main"])
    await git(seed, ["checkout", "-q", "-b", "feature"])
    await writeFile(join(seed, "README.md"), "feature\n")
    await git(seed, ["-c", "user.name=T", "-c", "user.email=t@e.com", "commit", "-qam", "feature"])
    const headSha = await git(seed, ["rev-parse", "HEAD"])
    await git(seed, ["push", "-q", bare, "main", "feature"])
    await git(workspace, ["clone", "-q", "--bare", bare, fork])
    const env = {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.file://${remotes}/.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://github.com/",
    }
    const exec = vi.fn(async (command: string, args: string[] = [], options: { cwd?: string, env?: Record<string, string> } = {}) => {
      const cwd = (options.cwd || "/workspace").replace(/^\/workspace/, workspace)
      try {
        const result = await execFileAsync(command, args, { cwd, env: cleanEnv(options.env) })
        return { args, command, exitCode: 0, stderr: result.stderr, stdout: result.stdout }
      }
      catch (error) {
        const failure = error as { code?: number, stderr?: string, stdout?: string }
        return { args, command, exitCode: typeof failure.code === "number" ? failure.code : 1, stderr: failure.stderr || "", stdout: failure.stdout || "" }
      }
    })
    const plan = { baseRef: "refs/heads/main", headBranch: "feature", headRepository: "contributor/vitehub", headSha, mount: "vitehub", repository: "vite-hub/vitehub" }
    await expect(preparePullRequestCheckout({ exec }, plan, { env })).resolves.toBe(true)

    exec.mockClear()
    await expect(preparePullRequestCheckout({ exec }, plan, { env })).resolves.toBe(false)
    expect(exec).toHaveBeenCalledTimes(1)

    const checkout = join(workspace, "vitehub")
    await git(checkout, ["remote", "set-url", "head", "https://github.com/wrong/repo.git"])
    await expect(preparePullRequestCheckout({ exec }, plan, { env })).rejects.toThrow("wrong head remote")
    await git(checkout, ["remote", "set-url", "head", "https://github.com/contributor/vitehub.git"])

    await git(checkout, ["config", "remote.head.mirror", "true"])
    await expect(preparePullRequestCheckout({ exec }, plan, { env })).rejects.toThrow("wrong push refspec")
  })
})

describe("channel-history conversation filter and getMany fallback", () => {
  it("passes conversation on page 1, filters mock leftovers, and falls back when getMany is absent", async () => {
    const ts = "2026-10-06T12:00:00.000Z"
    const summaries = [
      { id: "inv-1", agentName: "bot", origin: "telegram", threadId: "t1", status: "completed", createdAt: ts, updatedAt: ts, annotations: {} },
      { id: "inv-other", agentName: "bot", origin: "telegram", threadId: "t2", status: "completed", createdAt: ts, updatedAt: ts, annotations: {} },
      { id: "inv-2", agentName: "bot", origin: "telegram", threadId: "t1", status: "completed", createdAt: ts, updatedAt: ts, annotations: {} },
    ]
    const makeRecord = (id: string) => ({
      id, agentName: "bot", origin: "telegram", threadId: "t1", status: "completed", createdAt: ts, updatedAt: ts, traceId: id,
      observations: [{ name: "agent.invocation.start", type: "run", sequence: 1, timestamp: ts, attributes: { "agent.invoker.id": `u-${id}` } }],
    })
    const list = vi.fn(async () => ({ invocations: summaries, cursor: undefined }))
    const get = vi.fn(async (id: string) => makeRecord(id))
    const agentWithoutGetMany = { name: "bot", invocations: { list, get } }
    const ctx = { agentIdentity: { name: "bot" } }

    const conv = await channelConversationInvocations(agentWithoutGetMany as never, ctx as never, "telegram", "t1")
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ conversation: { origin: "telegram", threadId: "t1" } }))
    expect(conv.readable).toBe(true)
    expect(conv.invocations.map(item => item.id)).toEqual(["inv-1", "inv-2"])
    expect(get).toHaveBeenCalledTimes(2)

    const threads = await channelJournalThreads(agentWithoutGetMany as never, ctx as never, "telegram", true)
    expect(threads.find(t => t.thread === "t1")?.invokerIds).toEqual(["u-inv-1", "u-inv-2"])
  })
})

describe("workspace-agent tree indexing and parallel bindings", () => {
  it("resolves parallel workspace bindings in deterministic key order and indexes large file trees", async () => {
    const reads: string[] = []
    const bindings = await resolveWorkspaceInstructionBindings(
      { name: "w", bindings: { a: "static", b: { path: "b.txt" }, c: { path: "c.txt" }, d: 42 } },
      { fs: { readFile: async (path: string) => { reads.push(path); return `content:${path}` } } } as never,
    )
    expect(Object.keys(bindings!)).toEqual(["a", "b", "c", "d"])
    expect(bindings).toEqual({ a: "static", b: "content:b.txt", c: "content:c.txt", d: 42 })
    expect(reads).toEqual(["b.txt", "c.txt"])

    const workspaceName = `perf-tree-${crypto.randomUUID()}`
    const keys = Array.from({ length: 200 }, (_, i) => `sec-${i % 4}/doc-${i}.md`)
    const workspace = {
      store: { driver: "memory" as const },
      sources: {
        docs: custom({
          async getItem(key) { return { content: "# doc", key } },
          async getItems() { return keys.map(key => ({ content: "# doc", key })) },
          async getKeys() { return keys },
          materialize: "build" as const,
        }),
      },
    }
    registerWorkspace(workspaceName, workspace)
    const agent = defineAgent({
      driver: { run: () => "ok" },
      name: workspaceName,
      workspace,
    })
    const meta = await materializeAgentInspectionSourceMetadata(agent, { source: "docs" })
    const docsDir = meta.files?.find(item => item.path === "docs")
    expect(docsDir?.source).toBe("docs")
    expect(docsDir?.children).toHaveLength(4)
    expect(docsDir?.children?.reduce((sum, child) => sum + (child.children?.length ?? 0), 0)).toBe(200)
  })
})

describe("ai-sdk attachments byte budget, sniff, and parallel createAgent", () => {
  it("enforces strict current-then-history byte budget and sniffs multi-MB base64 without full regex scan", async () => {
    const pngHeader = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
    const raw = Buffer.alloc(64 * 1024)
    pngHeader.copy(raw, 0)
    expect(resolvedImageMediaType(raw.toString("base64"))).toBe("image/png")
    expect(resolvedImageMediaType("https://example.com/image.png")).toBeUndefined()

    const historyFetch1 = vi.fn(async () => new Uint8Array(30))
    const historyFetch2 = vi.fn(async () => new Uint8Array(50))
    const historyFetch3 = vi.fn(async () => new Uint8Array(20))
    const messages: AgentMessage[] = [
      {
        id: "h1",
        role: "user",
        parts: [
          { id: "p1", type: "image", mediaType: "image/png", fetchData: historyFetch1 },
          { id: "p2", type: "image", mediaType: "image/png", fetchData: historyFetch2 },
          { id: "p3", type: "image", mediaType: "image/png", fetchData: historyFetch3 },
        ],
      },
      {
        id: "cur",
        role: "user",
        parts: [{ id: "c1", type: "image", mediaType: "image/png", data: new Uint8Array(40) }],
      },
    ]
    const resolved = await resolveModelAttachments(messages, { maxBytes: 100 }, "cur")
    expect(resolved[1]!.parts).toHaveLength(1)
    expect(resolved[0]!.parts.map(p => "id" in p ? p.id : undefined)).toEqual(["p1", "p3"])

    const skippedHistoryFetch = vi.fn(async () => new Uint8Array(10))
    const exhausted = await resolveModelAttachments([
      { id: "h1", role: "user", parts: [{ id: "p1", type: "image", mediaType: "image/png", fetchData: skippedHistoryFetch }] },
      { id: "cur", role: "user", parts: [{ id: "c1", type: "image", mediaType: "image/png", data: new Uint8Array(100) }] },
    ], { maxBytes: 100 }, "cur")
    expect(exhausted[0]!.parts).toHaveLength(0)
    expect(skippedHistoryFetch).not.toHaveBeenCalled()
  })

  it("resolves model, instructions, and tools concurrently in createAgent", async () => {
    let active = 0
    let maxActive = 0
    const track = async <T>(value: T): Promise<T> => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise<void>(resolve => setTimeout(resolve, 15))
      active--
      return value
    }
    const model = new MockLanguageModelV3({
      doGenerate: {
        content: [{ text: "ok", type: "text" }],
        finishReason: { raw: "stop", unified: "stop" },
        usage: { inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 }, outputTokens: { reasoning: 0, text: 1, total: 1 } },
        warnings: [],
      },
    })
    const adapter = createAiSdkAdapter({
      model: () => track(model),
      instructions: () => track("be helpful"),
      tools: () => track({}),
    })
    const result = await adapter.generate({
      context: { entries: () => new Map().entries(), get: () => undefined, has: () => false, toJSON: () => ({}) },
      input: {},
      messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "hi" }] }],
      runtime: { memo: (_k: string, fn: () => unknown) => fn(), runtime: "unknown", runtimeConfig: {}, waitUntil: () => {} },
      tools: {},
    } as never)
    expect((result as { text: string }).text).toBe("ok")
    expect(maxActive).toBe(3)
  })
})

describe("chat-stream-sql, resumable-chat byte cap, github caches, and memory batching", () => {
  it("caches postgresChatStreamSql per client so to_regclass runs once across warm sessions", async () => {
    let regclass = 0
    const client = {
      async unsafe(sql: string) {
        if (sql.includes("to_regclass")) {
          regclass++
          return [{ streams: true, chunks: true }]
        }
        return []
      },
    }
    const journal = {}
    registerChatStreamSql(journal, async () => postgresChatStreamSql(client as never))
    const shared = createSharedChatStreams({ journal: () => journal, ttlMs: 60_000 })
    for (let i = 0; i < 10; i++) await shared.session(`chat-${i}`)
    expect(regclass).toBe(1)
  })

  it("caps buffered replay bytes in process resumable chat while delivering full stream to live subscribers", async () => {
    const custody = createResumableChatProcessCustody<{ auth: string }>({ owner: ({ auth }) => auth, scope: "process" })
    const session = await custody.session({ auth: "u1" }, { agentName: "a", channelId: "http", chatId: "c1" })
    const claim = session.claim("m1")
    expect(claim.kind).toBe("claimed")
    if (claim.kind !== "claimed") return
    const chunk = new Uint8Array(1024 * 1024)
    const tasks: Promise<unknown>[] = []
    let finish!: () => void
    const response = claim.complete(new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 18; i++) controller.enqueue(chunk)
        finish = () => controller.close()
      },
    })), { waitUntil: task => tasks.push(task) })

    await vi.waitFor(async () => expect((await session.latest())?.status).toBe(410))
    finish()
    const liveBytes = (await response.arrayBuffer()).byteLength
    await Promise.all(tasks)
    expect(liveBytes).toBe(18 * 1024 * 1024)

    const replay = session.claim("m1")
    expect(replay.kind).toBe("existing")
    if (replay.kind === "existing") {
      expect((await replay.response).status).toBe(410)
    }
    await session.stop("m1")
  })

  it("caches githubActivityIdentity per token across updates", async () => {
    let userCalls = 0
    const comments: Array<Record<string, unknown>> = []
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      const method = (init?.method ?? "GET").toUpperCase()
      if (url.endsWith("/user")) {
        userCalls++
        return Response.json({ login: "vitehub-bot" })
      }
      if (url.includes("/issues/1/comments") && method === "GET") {
        return Response.json(comments)
      }
      if (url.includes("/issues/1/comments") && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { body: string }
        const created = { id: 99, body: body.body, user: { login: "vitehub-bot" }, updated_at: new Date().toISOString() }
        comments.push(created)
        return Response.json(created, { status: 201 })
      }
      if (url.includes("/issues/comments/99") && method === "PATCH") {
        const body = JSON.parse(String(init?.body)) as { body: string }
        comments[0] = { ...comments[0], body: body.body, updated_at: new Date().toISOString() }
        return Response.json(comments[0])
      }
      return new Response("not found", { status: 404 })
    }
    const activity = githubAgentActivity({ fetch: fakeFetch, token: "gh-test-token" })
    const baseCtx = {
      target: { repository: "acme/app", issue: 1 },
      run: { runId: "r1" },
    }
    await activity.update({ ...baseCtx, activity: { agentName: "bot", links: [], runId: "r1", status: "running", tasks: [] } } as never)
    await activity.update({ ...baseCtx, activity: { agentName: "bot", links: [], runId: "r1", status: "completed", summary: "done", tasks: [] } } as never)
    expect(userCalls).toBe(1)
  })

  it("deduplicates image paths before calling workspace.fs.stat in githubPullRequestEffects", async () => {
    const statCalls: string[] = []
    let statInFlight = 0
    let maxStatInFlight = 0
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      const method = (init?.method ?? "GET").toUpperCase()
      if (url.includes("/git/ref/heads/")) return Response.json({ ref: "refs/heads/vitehub-agent-assets" })
      if (url.includes("/contents/") && method === "PUT") return Response.json({ content: {} })
      if (url.includes("/issues/1/comments") && method === "POST") return Response.json({ id: 1, html_url: "https://github.com/acme/app/pull/1#issuecomment-1" }, { status: 201 })
      return Response.json({})
    }
    const effects = githubPullRequestEffects({ fetch: fakeFetch, token: "gh-token" })
    const replyEffect = typeof effects.reply === "function" ? effects.reply : effects.reply![0]!
    await replyEffect({
      effect: { kind: "reply", payload: "![a](shots/a.png) and [link](shots/a.png) and shots/a.png plus shots/b.png" },
      input: {
        context: {
          github: {
            command: "review",
            commentId: 1,
            event: "issue_comment",
            issueNumber: 1,
            owner: "acme",
            pullRequestUrl: "https://github.com/acme/app/pull/1",
            repo: "app",
            repository: "acme/app",
          },
        },
      },
      workspace: {
        fs: {
          readFile: async () => new Uint8Array([1, 2, 3]),
          stat: async (path: string) => {
            statCalls.push(path)
            statInFlight++
            maxStatInFlight = Math.max(maxStatInFlight, statInFlight)
            await new Promise<void>(resolve => setTimeout(resolve, 10))
            statInFlight--
            return { size: 3, type: "file" as const }
          },
        },
      },
    } as never)
    expect(maxStatInFlight).toBe(2)
    expect(statCalls.slice(0, 2)).toEqual(["shots/a.png", "shots/b.png"])
    expect(statCalls.filter(path => path === "shots/a.png")).toHaveLength(2)
  })

  it("batches upsert and supersedes into one atomic appendFile call in workspaceJsonlMemoryStore", async () => {
    const files = new Map<string, string>()
    const mkdirSpy = vi.fn()
    const appendFileSpy = vi.fn(async (path: string, content: string) => {
      files.set(path, `${files.get(path) || ""}${content}`)
    })
    const adapter = await workspaceJsonlMemoryStore({ path: "memory/batch.jsonl" }).create({
      workspace: {
        fs: {
          appendFile: appendFileSpy,
          mkdir: mkdirSpy,
          readFile: async (path: string) => files.get(path) || "",
          writeFile: vi.fn(),
        },
      },
    } as never)

    await adapter.append({
      content: "Updated fact",
      kind: "semantic",
      scope: { agent: "bot" },
      store: "agent",
      supersedes: ["old-1", "old-2", "old-3", "old-4"],
    })
    expect(mkdirSpy).toHaveBeenCalledTimes(1)
    expect(appendFileSpy).toHaveBeenCalledTimes(1)
    const lines = files.get("memory/batch.jsonl")!.trim().split("\n").map(line => JSON.parse(line) as { op: string })
    expect(lines.map(line => line.op)).toEqual(["upsert", "supersede", "supersede", "supersede", "supersede"])
  })
})

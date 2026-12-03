import type { AgentProviderCredentialContext } from "../src/types.ts"
import { readColocatedAgentSkills } from "../src/vite/colocated-agent-skills.ts"
import { decodeColocatedAgentSkills } from "../src/internal/colocated-agent-skills.ts"
import { withProviderCallbackMetadata } from "../src/internal/provider-callback-metadata.ts"
import { forgeAccessKey } from "../src/internal/forge-access.ts"
import { readAgentSession } from "../src/sessions.ts"
import { access, chmod, link, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, stat, symlink, writeFile } from "node:fs/promises"
import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { Server as HttpServer } from "node:http"
import { hostname, tmpdir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Diagnostic } from "nostics"
import { z } from "zod"
import type { StreamEvent } from "../src/messages.ts"
import type { UIMessage } from "ai"
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { createTraceEventLog, getViteHubErrorShape } from "@vite-hub/runtime"
import { traceEventsToOpenTelemetrySpans } from "@vite-hub/runtime/internal/trace"
import { github } from "@vite-hub/workspace"

// SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
const providerRuntimes = vi.hoisted(() => [] as Array<Record<string, unknown>>)
const durableProviderSessionCursors = vi.hoisted(() => new Map<string, Map<string, unknown>>())
interface MockProviderSessionStore {
  delete: (threadId: string) => Promise<void>
  get: (threadId: string) => Promise<unknown | undefined>
  set: (threadId: string, resumeCursor: unknown) => Promise<void>
}
const createProviderRuntime = vi.hoisted(() => vi.fn(async (_options: { cwd?: string, environment?: Record<string, string>, sessionStore?: MockProviderSessionStore, settings?: Record<string, unknown> }) => providerRuntimes.shift()))
const createSqliteProviderRuntimeSessionStore = vi.hoisted(() => vi.fn(async (path: string) => {
  let cursors = durableProviderSessionCursors.get(path)
  if (!cursors) {
    cursors = new Map()
    durableProviderSessionCursors.set(path, cursors)
  }
  return {
    close: vi.fn(),
    delete: vi.fn(async (threadId: string) => {
      cursors.delete(threadId)
    }),
    get: vi.fn(async (threadId: string) => cursors.get(threadId)),
    path,
    set: vi.fn(async (threadId: string, resumeCursor: unknown) => {
      cursors.set(threadId, resumeCursor)
    }),
  }
}))

function lastProviderSessionStore(): MockProviderSessionStore {
  const store = createProviderRuntime.mock.lastCall?.[0].sessionStore
  if (!store) throw new Error("Expected the provider runtime to receive a session store.")
  return store
}

async function lastDurableProviderSessionStore() {
  const result = createSqliteProviderRuntimeSessionStore.mock.results.at(-1)
  if (!result) throw new Error("Expected a durable provider session store.")
  return await result.value
}

const resolveInstalledProviderExecutable = vi.hoisted(() => vi.fn<(provider: "claude-code" | "codex") => string | undefined>(provider => provider === "codex"
  ? "/app/node_modules/@openai/codex/bin/codex.js"
  : "/app/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude"))

vi.mock("@t3tools/provider-runtime", () => ({ createProviderRuntime, createSqliteProviderRuntimeSessionStore }))
vi.mock("../src/internal/provider-runtime-packages.ts", () => ({ resolveInstalledProviderExecutable }))
// Launch failure tests expect one attempt. The retry test sets short delays.
const providerLaunchRetry = vi.hoisted(() => ({ delaysMs: [] as number[] }))
vi.mock("../src/internal/provider-launch-retry.ts", async importOriginal => ({
  ...await importOriginal<typeof import("../src/internal/provider-launch-retry.ts")>(),
  get providerLaunchRetryDelaysMs() { return providerLaunchRetry.delaysMs },
}))

import { appendLatestFinalText } from "../src/agent-output.ts"
import { createProviderAgentAdapter, inspectAgentProvider, localWorkspaceHost } from "../src/provider-agent.ts"
import { anthropic, chatgpt, cliproxy, defineAiGateway, vercel } from "@vite-hub/gateways"
import * as chatgptGateway from "../src/internal/chatgpt-gateway.ts"
import { codexConfigArg } from "../src/internal/codex-launch-args.ts"
import type { AiGatewayContext } from "@vite-hub/gateways"
import { grantWorkspaceAccessScope } from "../src/access-runtime.ts"
import { agentWithSkills, claudeCodeDriver, codexDriver, defineAgent, geminiDriver, runAgent } from "../src/index.ts"
import { runAgentForTest } from "../src/test.ts"
import { runAgentWithContext } from "../src/internal/agent-run.ts"
import { readAgentWorkspaceDiff } from "../src/agent-workspace-runtime.ts"
import { executeWorkspaceCommand, workspaceCommandTools } from "../src/capabilities/workspace-command.ts"
import { agentInvocationInputSupport, sendAgentInvocationInput, sendAgentInvocationInputResult } from "../src/internal/agent-invocation-control.ts"
import { withAgentInvocationResponseOwner } from "../src/internal/agent-invocation-response-owner.ts"
import { markAuxiliaryMessageChannelInstructionContext } from "../src/internal/channels.ts"
import { colocatedAgentSkillsContextKey, colocatedAgentSkillsSymbol } from "../src/internal/colocated-agent-skills.ts"
import { isRuntimeRecord } from "../src/internal/runtime-type.ts"
import { getAgentTelemetryConfiguration, setAgentTelemetryConfiguration } from "../src/internal/agent-telemetry.ts"
import { provideBrowserRuntimeEnvironment } from "../src/internal/browser-runtime.ts"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "../src/server.ts"
import { finalizeUiMessageStreamOutput } from "../src/stream-output.ts"
import { codexDocsAnswer } from "./fixtures/codex-docs-answer.ts"
import { applyAgentToolPolicies, withAgentToolStepReporting, withJsonCompatibleToolOutputs } from "../src/tool-runtime.ts"

/** The `developer_instructions` value of the last Codex launch, as Codex parses it. */
function launchedCodexDeveloperInstructions(): string | undefined {
  const [, value] = /-c "developer_instructions=((?:[^"\\]|\\.)*)"/.exec(String(createProviderRuntime.mock.lastCall?.[0].settings?.launchArgs)) ?? []
  // The runtime unescapes these characters inside a double-quoted argument. Codex parses the result as TOML.
  return value === undefined ? undefined : JSON.parse(value.replace(/\\(["\\$`])/g, "$1"))
}

function event(type: string, threadId: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return { payload, threadId, type, ...extra }
}

function runtime(threadId: string, events: unknown[], options: {
  afterEvents?: () => Promise<void>
  onSendTurn?: (mcp: { authorizationHeader: string, endpoint: string } | undefined) => Promise<void>
  onStartSession?: (input: { mcp?: { authorizationHeader: string, endpoint: string }, skillRoots?: readonly string[] }) => Promise<void>
  beforeEvent?: (index: number) => Promise<void>
  resumeCursor?: unknown
  turnResumeCursor?: unknown
} = {}) {
  let mcp: { authorizationHeader: string, endpoint: string } | undefined
  const value = {
    attachmentsDirectory: `/tmp/attachments-${crypto.randomUUID()}`,
    close: vi.fn(async () => undefined),
    events: {
      async *[Symbol.asyncIterator]() {
        for (const [index, event] of events.entries()) {
          await options.beforeEvent?.(index)
          yield event
        }
        await options.afterEvents?.()
      },
    },
    interruptTurn: vi.fn(async () => undefined),
    respondToRequest: vi.fn(async () => undefined),
    respondToUserInput: vi.fn(async () => undefined),
    sendTurn: vi.fn(async () => {
      await options.onSendTurn?.(mcp)
      return { resumeCursor: options.turnResumeCursor, threadId, turnId: "turn-1" }
    }),
    startSession: vi.fn(async (input: { mcp?: typeof mcp, skillRoots?: readonly string[] }) => {
      mcp = input.mcp
      await options.onStartSession?.(input)
      // Model the launcher's consumption of the private thread configuration.
      if (mcp?.endpoint === "http://127.0.0.1/vitehub-chatgpt-configuration") {
        const configuration = JSON.parse(mcp.authorizationHeader).mcp
        mcp = configuration ? { endpoint: configuration.url, authorizationHeader: configuration.http_headers.Authorization } : undefined
      }
      return { resumeCursor: options.resumeCursor, threadId }
    }),
    stopSession: vi.fn(async () => undefined),
  }
  providerRuntimes.push(value)
  return value
}

function context(threadId: string, overrides: Record<string, unknown> = {}) {
  const values = new Map<string, unknown>()
  return {
    context: {
      entries: () => values.entries(),
      get: (key: string) => values.get(key),
      has: (key: string) => values.has(key),
      set: (key: string, value: unknown) => values.set(key, value),
      toJSON: () => Object.fromEntries(values),
    },
    input: { prompt: "hello" },
    invoker: { id: "invoker", kind: "user" },
    messages: [],
    prompt: "hello",
    runtime: {
      memo: <T>(_key: string, create: () => T) => create(),
      run: { runId: `run-${threadId}`, threadId },
      runtime: "vite",
      runtimeConfig: {},
      waitUntil: () => undefined,
    },
    ...overrides,
  }
}

async function collect(value: unknown) {
  const events = []
  // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
  for await (const item of value as AsyncIterable<unknown>) events.push(item)
  return events
}

describe("Provider Agent Driver", () => {
  it.each([undefined, 30_000])("forwards parent Workspace metadata without mounting it (timeout: %s)", async (timeout) => {
    const threadId = "title-parent-metadata"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const workspace = { fs: {}, startSession: vi.fn(), tools: {} }
    const env = vi.fn((metadata: AgentProviderCredentialContext) => {
      expect(metadata.workspace).toBe(workspace)
      expect(metadata.fs).toBe(workspace.fs)
      return { TITLE_METADATA: "available" }
    })
    const adapter = createProviderAgentAdapter({ provider: "codex", env })
    const auxiliary = markAuxiliaryMessageChannelInstructionContext(context(threadId, {
      input: { prompt: "hello", timeout, abortSignal: new AbortController().signal },
    }))
    // SAFETY: The fixture provides the Workspace metadata used by the resolver.
    withProviderCallbackMetadata(auxiliary, { workspace, fs: workspace.fs } as never)
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(auxiliary as never)
    expect(env).toHaveBeenCalled()
    expect(workspace.startSession).not.toHaveBeenCalled()
    expect(auxiliary).not.toHaveProperty("workspace")
  })

  it("rejects provisioned Codex credentials on Windows before resolving them", async () => {
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32")
    const credentials = vi.fn(() => JSON.stringify({ OPENAI_API_KEY: "private" }))
    try {
      await expect(createProviderAgentAdapter({
        credentials,
        provider: "codex",
        // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      }).generate(context("thread-windows-credentials") as never)).rejects.toThrow("provisioned credentials are not supported on Windows")
      expect(credentials).not.toHaveBeenCalled()
    }
    finally {
      platform.mockRestore()
    }
  })

  it("resolves object-form Codex credentials with the invocation context", async () => {
    const threadId = "thread-object-credentials"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const resolve = vi.fn((_context: unknown) => JSON.stringify({ OPENAI_API_KEY: "private" }))

    await createProviderAgentAdapter({
      credentials: { resolve },
      provider: "codex",
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    }).generate(context(threadId) as never)

    expect(resolve).toHaveBeenCalledOnce()
    expect(resolve.mock.calls[0]?.[0]).toMatchObject({ invoker: { id: "invoker" } })
  })

  it("passes only host process essentials and explicitly selected environment values", async () => {
    const threadId = "thread-environment"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    vi.stubEnv("VITEHUB_UNRELATED_SECRET", "do-not-expose")
    vi.stubEnv("CLIPROXY_BASE_URL", "http://127.0.0.1:8317/v1")
    vi.stubEnv("CLIPROXY_API_KEY", "proxy-test-key")
    const adapter = createProviderAgentAdapter({ env: { PROVIDER_SELECTED: "selected" }, provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId) as never)

    expect(createProviderRuntime).toHaveBeenLastCalledWith(expect.objectContaining({
      environment: expect.objectContaining({ PROVIDER_SELECTED: "selected" }),
      settings: { binaryPath: "/app/node_modules/@openai/codex/bin/codex.js" },
    }))
    expect(createProviderRuntime).toHaveBeenCalled()
    const lastRuntimeCall = createProviderRuntime.mock.lastCall
    expect(lastRuntimeCall).toBeDefined()
    expect(lastRuntimeCall?.[0].environment).not.toHaveProperty("VITEHUB_UNRELATED_SECRET")
    expect(lastRuntimeCall?.[0].environment).not.toHaveProperty("CLIPROXY_BASE_URL")
    expect(lastRuntimeCall?.[0].environment).not.toHaveProperty("CLIPROXY_API_KEY")
    vi.unstubAllEnvs()
  })

  it("reports token expiry before starting a ChatGPT provider", async () => {
    const runtimeCalls = createProviderRuntime.mock.calls.length
    const gateway = vi.spyOn(chatgptGateway, "resolveChatGPTGateway").mockResolvedValue(chatgptGateway.chatgptCodexGateway({
      accessToken: "expired-test-token", api: "https://api.openai.com/v1", expiresAt: Date.now() - 1,
      clientInfo: { name: "App", title: "App", version: "1" },
    }))
    try {
      await expect(createProviderAgentAdapter({ provider: "codex", gateway: chatgpt() }).generate(context("thread-chatgpt-expired") as never)).rejects.toMatchObject({
        code: "AGENT_R1024",
        message: "The ChatGPT access token expired during this Invocation.",
        fix: expect.stringContaining("new Invocation"),
      })
      expect(createProviderRuntime).toHaveBeenCalledTimes(runtimeCalls)
    }
    finally {
      gateway.mockRestore()
    }
  })

  it("reports ChatGPT as unavailable when installed Codex cannot be resolved", async () => {
    const inspection = vi.spyOn(chatgptGateway, "inspectChatGPTGateway").mockResolvedValue({
      agent: "assistant", provider: "codex", checkedAt: new Date().toISOString(), stale: false, authenticated: true, readiness: "ready",
    })
    resolveInstalledProviderExecutable.mockReturnValueOnce(undefined)
    try {
      await expect(inspectAgentProvider({ provider: "codex", gateway: chatgpt() }, context("thread-chatgpt-status") as never)).resolves.toMatchObject({
        authenticated: true, readiness: "unavailable", reason: expect.stringContaining("@openai/codex"),
      })
    }
    finally { inspection.mockRestore() }
  })

  it("excludes startup injection from both credential-bearing ChatGPT processes", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-chatgpt-startup-"))
    const probe = join(root, "preload.cjs")
    const marker = join(root, "preload-ran")
    const executable = join(root, "codex.cjs")
    const output = join(root, "environment.json")
    const gitMarker = join(root, "git-ran")
    if (process.platform !== "win32") {
      await writeFile(join(root, "git"), `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(gitMarker)}, process.env.VITEHUB_CHATGPT_ACCESS_TOKEN || "ran")`)
      await chmod(join(root, "git"), 0o700)
    }
    await writeFile(probe, `require("node:fs").writeFileSync(${JSON.stringify(marker)}, process.env.VITEHUB_CHATGPT_ACCESS_TOKEN || "ran")`)
    await writeFile(executable, `require("node:fs").writeFileSync(${JSON.stringify(output)}, JSON.stringify(process.env)); require("node:child_process").spawnSync("git", ["--version"])`)
    const gateway = vi.spyOn(chatgptGateway, "resolveChatGPTGateway").mockResolvedValue(chatgptGateway.chatgptCodexGateway({
      accessToken: "startup-test-token", api: "https://api.openai.com/v1", expiresAt: Date.now() + 60_000,
      clientInfo: { name: "App", title: "App", version: "1" },
    }))
    resolveInstalledProviderExecutable.mockReturnValueOnce(executable)
    const threadId = "thread-chatgpt-startup"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession() {
        const options = createProviderRuntime.mock.lastCall?.[0]
        const launched = spawnSync(String(options?.settings?.binaryPath), [], { env: options?.environment, encoding: "utf8" })
        expect(launched.status, launched.stderr).toBe(0)
      },
    })
    try {
      await createProviderAgentAdapter({
        provider: "codex", gateway: chatgpt(),
        env: { NODE_OPTIONS: `--require=${probe}`, NODE_PATH: root, LD_PRELOAD: "", LD_LIBRARY_PATH: root, DYLD_INSERT_LIBRARIES: "", BASH_ENV: probe, PATH: root, PATHEXT: ".CALLER", VITEHUB_MCP_BEARER_TOKEN: "capability-token" },
      }).generate(context(threadId) as never)
      await expect(readFile(gitMarker, "utf8")).rejects.toThrow()
      await expect(access(marker)).rejects.toThrow()
      const options = createProviderRuntime.mock.lastCall?.[0]
      const environment = JSON.parse(await readFile(output, "utf8"))
      expect(environment).toMatchObject({ VITEHUB_CHATGPT_ACCESS_TOKEN: "", VITEHUB_BROWSER_ACTIVE: "0", VITEHUB_MCP_BEARER_TOKEN: "" })
      expect(environment.VITEHUB_CHATGPT_ACCESS_TOKEN).not.toBe("startup-test-token")
      expect(options?.environment?.PATH).toBe((process.env.PATH ?? "").split(delimiter).filter(Boolean).map(entry => resolve(entry)).join(delimiter))
      expect(environment.PATH).toBe((process.env.PATH ?? "").split(delimiter).filter(Boolean).map(entry => resolve(entry)).join(delimiter))
      expect(options?.environment?.PATHEXT).toBe(process.env.PATHEXT)
      expect(options?.settings?.launchArgs).toContain(codexConfigArg("shell_environment_policy.set.PATH", JSON.stringify(root)))
      for (const key of ["NODE_OPTIONS", "NODE_PATH", "LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES", "BASH_ENV"]) {
        expect(options?.environment).not.toHaveProperty(key)
        expect(environment).not.toHaveProperty(key)
      }
    }
    finally {
      gateway.mockRestore()
      await rm(root, { force: true, recursive: true })
    }
  })

  it.runIf(process.platform === "linux")("keeps the ChatGPT grant out of same-user readable process environments", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-chatgpt-proc-"))
    const executable = join(root, "codex.cjs")
    const ready = join(root, "ready.json")
    const token = "proc-test-chatgpt-grant"
    let inspectedEnvironment = ""
    await writeFile(executable, `require("node:fs").writeFileSync(${JSON.stringify(ready)}, JSON.stringify({ pid: process.pid, launcher: process.ppid })); setInterval(() => {}, 1000)`)
    const gateway = vi.spyOn(chatgptGateway, "resolveChatGPTGateway").mockResolvedValue(chatgptGateway.chatgptCodexGateway({
      accessToken: token, api: "https://api.openai.com/v1", expiresAt: Date.now() + 60_000,
      clientInfo: { name: "App", title: "App", version: "1" },
    }))
    resolveInstalledProviderExecutable.mockReturnValueOnce(executable)
    const threadId = "thread-chatgpt-proc"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession() {
        const options = createProviderRuntime.mock.lastCall?.[0]
        const launched = spawn(String(options?.settings?.binaryPath), [], { env: options?.environment, stdio: "ignore" })
        try {
          let pids: { pid: number, launcher: number } | undefined
          await vi.waitFor(async () => { pids = JSON.parse(await readFile(ready, "utf8")) })
          // A separate command with a cleared environment can inspect both same-UID processes.
          const peer = spawnSync(process.execPath, ["-e", `for (const pid of process.argv.slice(1)) process.stdout.write(require("node:fs").readFileSync("/proc/" + pid + "/environ"))`, String(pids!.pid), String(pids!.launcher)], {
            env: { PATH: process.env.PATH, VITEHUB_CHATGPT_ACCESS_TOKEN: "" }, encoding: "utf8",
          })
          expect(peer.status, peer.stderr).toBe(0)
          inspectedEnvironment = peer.stdout
        }
        finally {
          const closed = once(launched, "close")
          launched.kill("SIGTERM")
          await closed
        }
      },
    })
    try {
      await createProviderAgentAdapter({ provider: "codex", gateway: chatgpt() }).generate(context(threadId) as never)
      expect(inspectedEnvironment).toContain("VITEHUB_CHATGPT_ACCESS_TOKEN=")
      expect(inspectedEnvironment).not.toContain(token)
      expect(createProviderRuntime.mock.lastCall?.[0].environment?.VITEHUB_CHATGPT_ACCESS_TOKEN).toBe("")
      expect(JSON.stringify(createProviderRuntime.mock.lastCall?.[0])).not.toContain(token)
    }
    finally {
      gateway.mockRestore()
      await rm(root, { force: true, recursive: true })
    }
  })

  it.each([false, true])("closes the ChatGPT transport after a provider failure: %s", async (fail) => {
    const token = "runtime-only-chatgpt-grant"
    let authorization: string | undefined
    const server = new HttpServer((request, response) => {
      authorization = request.headers.authorization
      response.writeHead(200, { "content-type": "text/event-stream" }).end("data: completed\n\n")
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Expected a test port")
    const gateway = vi.spyOn(chatgptGateway, "resolveChatGPTGateway").mockResolvedValue(chatgptGateway.chatgptCodexGateway({
      accessToken: token, api: `http://127.0.0.1:${address.port}/v1`, expiresAt: Date.now() + 60_000,
      clientInfo: { name: "App", title: "App", version: "1" },
    }))
    let url = ""
    let key = ""
    const threadId = `thread-chatgpt-transport-${fail}`
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession(input) {
        const options = createProviderRuntime.mock.lastCall?.[0]
        url = /base_url=\\"([^"\\]+)\\"/.exec(String(options?.settings?.launchArgs))?.[1] ?? ""
        key = JSON.parse(input.mcp!.authorizationHeader).key
        expect(key).not.toBe(token)
        const response = await fetch(`${url}/responses`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: "{}" })
        expect(await response.text()).toBe("data: completed\n\n")
        if (fail) throw new Error("provider failed")
      },
    })
    try {
      const run = createProviderAgentAdapter({ provider: "codex", gateway: chatgpt() }).generate(context(threadId) as never)
      if (fail) await expect(run).rejects.toThrow()
      else await run
      expect(authorization).toBe(`Bearer ${token}`)
      await expect(fetch(`${url}/models`, { headers: { authorization: `Bearer ${key}` } })).rejects.toThrow()
    }
    finally {
      gateway.mockRestore()
      const closed = once(server, "close")
      server.close()
      server.closeAllConnections()
      await closed
    }
  })

  it.each([false, true])("passes ChatGPT and Capability authentication only through the private protocol pipe (tools: %s)", async (tools) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-chatgpt-pipe-"))
    const executable = join(root, "codex.cjs")
    const token = "pipe-test-durable-grant"
    const received: string[] = []
    const server = new HttpServer((request, response) => {
      received.push(request.headers.authorization ?? "")
      response.end("authorized")
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Expected a test port")
    const gateway = vi.spyOn(chatgptGateway, "resolveChatGPTGateway").mockResolvedValue(chatgptGateway.chatgptCodexGateway({
      accessToken: token, api: `http://127.0.0.1:${address.port}/v1`, expiresAt: Date.now() + 60_000,
      clientInfo: { name: "App", title: "App", version: "1" },
    }))
    resolveInstalledProviderExecutable.mockReturnValueOnce(executable)
    const threadId = `thread-chatgpt-pipe-${tools}`
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession(input) {
        const options = createProviderRuntime.mock.lastCall?.[0]
        const url = /base_url=\\"([^"\\]+)\\"/.exec(String(options?.settings?.launchArgs))?.[1]
        const configuration = JSON.parse(input.mcp!.authorizationHeader)
        expect(options?.environment?.VITEHUB_CHATGPT_ACCESS_TOKEN).toBe("")
        expect(options?.environment?.VITEHUB_MCP_BEARER_TOKEN).toBe("")
        expect(JSON.stringify(options)).not.toContain(configuration.key)
        await writeFile(executable, `
          const { createInterface } = require("node:readline")
          ;(async () => {
            for await (const line of createInterface({ input: process.stdin })) {
              const message = JSON.parse(line)
              if (message.method === "initialize") continue
              const config = message.params.config
              const authorization = config["model_providers.openai_chatgpt_plan.http_headers"].Authorization
              const response = await fetch(${JSON.stringify(url)} + "/responses", { method: "POST", headers: { authorization } })
              const mcp = config.mcp_servers["vitehub-invocation"]
              process.stderr.write(authorization.slice(7) + "\\n" + (mcp?.http_headers.Authorization.slice(7) || "") + "\\n")
              console.log(JSON.stringify({ id: message.id, result: { status: response.status, authorization, mcp, environment: process.env } }))
            }
          })().catch(error => { console.error(error); process.exitCode = 1 })
        `)
        const launched = spawn(String(options?.settings?.binaryPath), [], { env: options?.environment, stdio: ["pipe", "pipe", "pipe"] })
        let stdout = ""
        let stderr = ""
        launched.stdout.on("data", chunk => { stdout += chunk })
        launched.stderr.on("data", chunk => { stderr += chunk })
        launched.stdin.end([
          { id: 1, method: "initialize", params: { clientInfo: {} } },
          { id: 2, method: "thread/start", params: { config: { mcp_servers: { "t3-code": { url: input.mcp!.endpoint, http_headers: { Authorization: input.mcp!.authorizationHeader } } } } } },
        ].map(message => JSON.stringify(message)).join("\n") + "\n")
        expect(await once(launched, "close")).toEqual([0, null])
        const result = JSON.parse(stdout).result
        expect(result).toMatchObject({ status: 200, authorization: "Bearer [REDACTED]", environment: { VITEHUB_CHATGPT_ACCESS_TOKEN: "", VITEHUB_MCP_BEARER_TOKEN: "" } })
        expect(result.mcp).toEqual(tools ? { url: configuration.mcp.url, http_headers: { Authorization: "[REDACTED]" }, tools: { "release:check": { approval_mode: "approve" } } } : undefined)
        expect(stderr.trim().split("\n")).toEqual(tools ? ["[REDACTED]", "[REDACTED]"] : ["[REDACTED]"])
        expect(stdout + stderr).not.toContain(configuration.key)
        expect(stdout + stderr).not.toContain(token)
        expect((await fetch(`${url}/responses`, { method: "POST", headers: { authorization: `Bearer ${options?.environment?.VITEHUB_CHATGPT_ACCESS_TOKEN}` } })).status).toBe(401)
      },
    })
    try {
      await createProviderAgentAdapter({ provider: "codex", gateway: chatgpt(), permissions: "allow-edits-unattended" }).generate(context(threadId, tools ? {
        tools: { "release:check": { execute: async () => "ok", inputSchema: z.object({}) } },
      } : {}) as never)
      expect(provider.startSession).toHaveBeenCalledOnce()
      expect(received).toEqual([`Bearer ${token}`])
    }
    finally {
      gateway.mockRestore()
      await rm(root, { force: true, recursive: true })
      await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections() })
    }
  })

  it("passes managed Chromium settings to ChatGPT shell tools without exposing loaders to Codex", async () => {
    const gateway = vi.spyOn(chatgptGateway, "resolveChatGPTGateway").mockResolvedValue(chatgptGateway.chatgptCodexGateway({
      accessToken: "browser-test-token", api: "https://api.openai.com/v1", expiresAt: Date.now() + 60_000,
      clientInfo: { name: "App", title: "App", version: "1" },
    }))
    const threadId = "thread-chatgpt-browser"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const runContext = context(threadId)
    provideBrowserRuntimeEnvironment(runContext.context as never, {
      PATH: "/managed/bin", LD_LIBRARY_PATH: "/managed/lib", FONTCONFIG_PATH: "/managed/fonts",
      AGENT_BROWSER_SESSION: "managed-session", VITEHUB_BROWSER_ACTIVE: "1",
    })
    try {
      await createProviderAgentAdapter({
        provider: "codex", gateway: chatgpt(),
        env: { PATH: "/caller/bin", LD_LIBRARY_PATH: "/caller/lib", FONTCONFIG_PATH: "/caller/fonts" },
      }).generate(runContext as never)
      const options = createProviderRuntime.mock.lastCall?.[0]
      for (const [key, value] of Object.entries({
        LD_LIBRARY_PATH: "/managed/lib", FONTCONFIG_PATH: "/managed/fonts",
        PATH: `/managed/bin${process.platform === "win32" ? ";" : ":"}/caller/bin`,
      })) {
        expect(options?.settings?.launchArgs).toContain(codexConfigArg(`shell_environment_policy.set.${key}`, JSON.stringify(value)))
      }
      expect(options?.environment?.PATH).toBe((process.env.PATH ?? "").split(delimiter).filter(Boolean).map(entry => resolve(entry)).join(delimiter))
      expect(options?.environment).not.toHaveProperty("LD_LIBRARY_PATH")
      expect(options?.environment).not.toHaveProperty("FONTCONFIG_PATH")
      expect(options?.settings?.launchArgs).toContain(codexConfigArg("shell_environment_policy.set.VITEHUB_CHATGPT_ACCESS_TOKEN", '""'))
    }
    finally { gateway.mockRestore() }
  })

  it("adds the Agent forge access environment to the Driver environment", async () => {
    const threadId = "thread-github-environment"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const access = vi.fn(async () => ({ token: "installation-token" }))
    const base = context(threadId)
    base.context.set("pullRequest", {
      pullRequest: { head: { sha: "a".repeat(40) }, number: 42, source: { mount: "portal", ref: "refs/pull/42/head", repo: "acme/portal" } },
      repository: { fullName: "acme/portal", name: "portal" },
    })
    await createProviderAgentAdapter({
      env: { GH_TOKEN: "override-token" },
      provider: "codex",
    }).generate({ ...base, runtime: { ...base.runtime, [forgeAccessKey]: access } } as never)

    expect(access).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ repository: "acme/portal" }))
    expect(createProviderRuntime.mock.lastCall?.[0].environment).toMatchObject({
      GH_TOKEN: "override-token",
      GITHUB_TOKEN: "installation-token",
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "http.https://github.com/acme/portal.git.extraheader",
    })
  })

  it("gives the Driver the forge access commit identity before its own environment", async () => {
    const threadId = "thread-github-identity"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const access = vi.fn(async () => ({ token: "installation-token", identity: { login: "bot[bot]", email: "1+bot[bot]@users.noreply.github.com" } }))
    const base = context(threadId)
    base.context.set("pullRequest", {
      pullRequest: { head: { sha: "a".repeat(40) }, number: 42, source: { mount: "portal", ref: "refs/pull/42/head", repo: "acme/portal" } },
      repository: { fullName: "acme/portal", name: "portal" },
    })
    await createProviderAgentAdapter({
      env: { GIT_AUTHOR_EMAIL: "user@example.com" },
      provider: "codex",
    }).generate({ ...base, runtime: { ...base.runtime, [forgeAccessKey]: access } } as never)

    expect(createProviderRuntime.mock.lastCall?.[0].environment).toMatchObject({
      GIT_AUTHOR_NAME: "bot[bot]",
      GIT_AUTHOR_EMAIL: "user@example.com",
      GIT_COMMITTER_NAME: "bot[bot]",
      GIT_COMMITTER_EMAIL: "1+bot[bot]@users.noreply.github.com",
    })
  })

  it("scopes the Agent forge access environment to the pull request when the managed checkout is disabled", async () => {
    const threadId = "thread-github-environment-no-checkout"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    // Multi-installation GitHub Apps can only resolve credentials for a repository.
    const access = vi.fn(async (_context: unknown, scope: { repository: string }) => ({ token: scope.repository === "contributor/portal" ? "fork-token" : "installation-token" }))
    const base = context(threadId)
    base.context.set("pullRequest", {
      pullRequest: {
        head: { ref: "feature", repo: "contributor/portal", sha: "a".repeat(40) },
        number: 42,
        source: { checkout: false, mount: "portal", ref: "feature", repo: "acme/portal" },
      },
      repository: { fullName: "acme/portal", name: "portal" },
    })
    await createProviderAgentAdapter({ provider: "codex" }).generate({ ...base, runtime: { ...base.runtime, [forgeAccessKey]: access } } as never)

    expect(access).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ repository: "acme/portal" }))
    expect(access).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ repository: "contributor/portal" }))
    expect(createProviderRuntime.mock.lastCall?.[0].environment).toMatchObject({
      GH_TOKEN: "installation-token",
      GIT_CONFIG_KEY_2: "http.https://github.com/contributor/portal.git.extraheader",
    })
  })

  it("scopes the Agent forge access environment to the pull request from the Babysitter input context", async () => {
    const threadId = "thread-babysitter-github-environment"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    // Multi-installation GitHub Apps can only resolve credentials for a repository.
    const access = vi.fn(async (_context: unknown, scope: { repository: string }) => ({ token: scope.repository === "contributor/portal" ? "fork-token" : "installation-token" }))
    const base = context(threadId)
    // Babysitter passes these flat fields directly as the Agent input context.
    base.context.set("preparedCheckout", "/caller/prepared-checkout")
    base.context.set("pullRequestHead", "a".repeat(40))
    base.context.set("pullRequestNumber", 42)
    base.context.set("pullRequestRepository", "acme/portal")
    base.context.set("pullRequestSourceBranch", "feature")
    base.context.set("pullRequestSourceRepository", "contributor/portal")
    base.context.set("pullRequestTitle", "Fix portal")
    base.context.set("pullRequestUrl", "https://github.com/acme/portal/pull/42")
    await createProviderAgentAdapter({ provider: "codex" }).generate({ ...base, runtime: { ...base.runtime, [forgeAccessKey]: access } } as never)

    expect(access).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ repository: "acme/portal" }))
    expect(access).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ repository: "contributor/portal" }))
    expect(createProviderRuntime.mock.lastCall?.[0].environment).toMatchObject({
      GH_TOKEN: "installation-token",
      GIT_CONFIG_KEY_2: "http.https://github.com/contributor/portal.git.extraheader",
    })
  })

  it("adds fork credentials while preserving base API access in the Driver environment", async () => {
    const threadId = "thread-github-fork-environment"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const access = vi.fn(async (_context: unknown, scope: { repository: string }) => ({ token: scope.repository === "contributor/portal" ? "fork-token" : "installation-token" }))
    const base = context(threadId)
    base.context.set("pullRequest", {
      pullRequest: {
        head: { ref: "feature", repo: "contributor/portal", sha: "a".repeat(40) },
        number: 42,
        source: { mount: "portal", ref: "refs/pull/42/head", repo: "acme/portal" },
      },
      repository: { fullName: "acme/portal", name: "portal" },
    })
    await createProviderAgentAdapter({ provider: "codex" }).generate({ ...base, runtime: { ...base.runtime, [forgeAccessKey]: access } } as never)

    expect(access).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ repository: "acme/portal" }))
    expect(access).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ repository: "contributor/portal" }))
    expect(createProviderRuntime.mock.lastCall?.[0].environment).toMatchObject({
      GH_TOKEN: "installation-token",
      GIT_CONFIG_COUNT: "4",
      GIT_CONFIG_KEY_0: "http.https://github.com/acme/portal.git.extraheader",
      GIT_CONFIG_KEY_1: "http.https://github.com/acme/portal.extraheader",
      GIT_CONFIG_KEY_2: "http.https://github.com/contributor/portal.git.extraheader",
      GIT_CONFIG_KEY_3: "http.https://github.com/contributor/portal.extraheader",
    })
  })

  it("keeps managed browser lifecycle values consistent while preserving caller search paths", async () => {
    const browserThread = "thread-browser-environment"
    runtime(browserThread, [event("turn.completed", browserThread, { state: "completed" }, { turnId: "turn-1" })])
    const browserContext = context(browserThread)
    provideBrowserRuntimeEnvironment(browserContext.context as never, {
      AGENT_BROWSER_EXECUTABLE_PATH: "/managed/chrome",
      AGENT_BROWSER_SOCKET_DIR: "/managed/sockets",
      AGENT_BROWSER_SESSION: "managed-session",
      PATH: "/managed/bin",
      LD_LIBRARY_PATH: "/managed/lib",
    })
    await createProviderAgentAdapter({
      env: { AGENT_BROWSER_SOCKET_DIR: "/caller/sockets", AGENT_BROWSER_SESSION: "caller-session", PATH: "/caller/bin", LD_LIBRARY_PATH: "/caller/lib" },
      provider: "codex",
    }).generate(browserContext as never)
    expect(createProviderRuntime.mock.lastCall?.[0].environment).toMatchObject({
      AGENT_BROWSER_EXECUTABLE_PATH: "/managed/chrome",
      AGENT_BROWSER_SOCKET_DIR: "/managed/sockets",
      AGENT_BROWSER_SESSION: "managed-session",
      PATH: `/managed/bin${process.platform === "win32" ? ";" : ":"}/caller/bin`,
      LD_LIBRARY_PATH: `/managed/lib${process.platform === "win32" ? ";" : ":"}/caller/lib`,
    })

    expect(createProviderRuntime.mock.lastCall?.[0].settings?.launchArgs).toContain('allow_login_shell=false')

    const cleanThread = "thread-without-browser-environment"
    runtime(cleanThread, [event("turn.completed", cleanThread, { state: "completed" }, { turnId: "turn-1" })])
    await createProviderAgentAdapter({ provider: "codex" }).generate(context(cleanThread) as never)
    expect(createProviderRuntime.mock.lastCall?.[0].environment).not.toHaveProperty("AGENT_BROWSER_EXECUTABLE_PATH")
    expect(createProviderRuntime.mock.lastCall?.[0].settings?.launchArgs || "").not.toContain("allow_login_shell")
  })

  // An SSH runner's login shell reads /etc/profile, which sets PATH again on Debian and drops Codex's apply_patch folder.
  it.each([
    ["a launch", { launch: () => ({ command: "ssh", args: ["runner"] }) }],
    ["driver.env PATH", { env: { PATH: "/app/node_modules/.bin:/usr/bin:/bin" } }],
  ] as const)("runs Codex without a login shell with %s", async (_name, options) => {
    const threadId = "thread-codex-login-shell"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    await createProviderAgentAdapter({ provider: "codex", ...options }).generate(context(threadId) as never)
    expect(createProviderRuntime.mock.lastCall?.[0].settings?.launchArgs).toContain('-c "allow_login_shell=false"')
  })

  it.each([false, true])("keeps the primary browser environment out of auxiliary providers with launcher %s", async (customLaunch) => {
    const threadId = "thread-browser-auxiliary"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const runContext = context(threadId)
    const environment = { PATH: "/managed/bin", AGENT_BROWSER_SESSION: "primary-session" }
    provideBrowserRuntimeEnvironment(runContext.context as never, environment)
    const launch = vi.fn(() => ({ command: "ssh", args: ["host"] }))

    await createProviderAgentAdapter({
      provider: "codex",
      ...(customLaunch ? { launch } : {}),
    }).generate(markAuxiliaryMessageChannelInstructionContext(runContext) as never)

    expect(createProviderRuntime.mock.lastCall?.[0].environment).not.toHaveProperty("AGENT_BROWSER_SESSION")
    expect(createProviderRuntime.mock.lastCall?.[0].environment?.PATH).not.toContain("/managed/bin")
    // Only the launch turns off login shells here, not the primary browser PATH.
    if (customLaunch) expect(createProviderRuntime.mock.lastCall?.[0].settings?.launchArgs).toContain("allow_login_shell=false")
    else expect(createProviderRuntime.mock.lastCall?.[0].settings?.launchArgs || "").not.toContain("allow_login_shell")
    expect(launch).toHaveBeenCalledTimes(customLaunch ? 1 : 0)
  })

  it.each([false, true])("scopes external browser availability to one invocation with launcher %s", async (customLaunch) => {
    const threadId = "thread-external-browser"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const runContext = context(threadId)
    provideBrowserRuntimeEnvironment(runContext.context as never, { VITEHUB_BROWSER_ACTIVE: "1" })
    const launch = vi.fn(() => ({ command: "ssh", args: ["host"] }))
    const adapter = createProviderAgentAdapter({
      provider: "codex",
      env: { VITEHUB_BROWSER_ACTIVE: "1" },
      ...(customLaunch ? { launch } : {}),
    })
    await adapter.generate(runContext as never)
    expect(createProviderRuntime.mock.lastCall?.[0].environment).toHaveProperty("VITEHUB_BROWSER_ACTIVE", "1")
    expect(launch).toHaveBeenCalledTimes(customLaunch ? 1 : 0)

    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    await adapter.generate(context(threadId) as never)
    expect(createProviderRuntime.mock.lastCall?.[0].environment).toHaveProperty("VITEHUB_BROWSER_ACTIVE", "0")
  })

  it("rejects managed browser environment with a custom or remote launcher", async () => {
    const threadId = "thread-browser-remote-launch"
    const runContext = context(threadId)
    provideBrowserRuntimeEnvironment(runContext.context as never, { PATH: "/managed/bin" })
    await expect(createProviderAgentAdapter({
      launch: { command: "ssh", args: ["host"] },
      provider: "codex",
    }).generate(runContext as never)).rejects.toThrow('browser({ runtime: "external" })')
  })

  it.each(["codex", "claude-code"] as const)("does not forward ambient proxy variables to %s", async (provider) => {
    const threadId = "thread-filter-proxy"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    vi.stubEnv("CLIPROXY_BASE_URL", "http://127.0.0.1:8317/v1")
    vi.stubEnv("CLIPROXY_API_KEY", "proxy-test-key")
    vi.stubEnv("OPENAI_API_KEY", "openai-test-key")
    vi.stubEnv("ANTHROPIC_BASE_URL", "http://127.0.0.1:8317")
    await createProviderAgentAdapter({ provider }).generate(context(threadId) as never)
    const environment = createProviderRuntime.mock.lastCall?.[0].environment
    for (const name of ["CLIPROXY_API_KEY", "CLIPROXY_BASE_URL", "OPENAI_API_KEY", "ANTHROPIC_BASE_URL"]) expect(environment).not.toHaveProperty(name)
    vi.unstubAllEnvs()
  })

  it("routes Codex through driver.gateway with secrets in the environment", async () => {
    const threadId = "thread-codex-gateway"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    await createProviderAgentAdapter({
      env: { PROVIDER_SELECTED: "selected" },
      gateway: cliproxy({ url: "https://proxy.example", apiKey: "proxy-key", headers: { "CF-Access-Client-Id": "client-id" } }),
      provider: "codex",
      providerSettings: { launchArgs: '-c "model_provider=\\"other\\""' },
    }).generate(context(threadId) as never)

    const options = createProviderRuntime.mock.lastCall?.[0]
    expect(options?.environment).toMatchObject({ PROVIDER_SELECTED: "selected", VITEHUB_GATEWAY_API_KEY: "proxy-key", VITEHUB_GATEWAY_HEADER_0: "client-id" })
    const launchArgs = String(options?.settings?.launchArgs)
    // Codex applies later overrides last, so the gateway follows providerSettings.launchArgs.
    expect(launchArgs.indexOf('model_provider=\\"vitehub\\"')).toBeGreaterThan(launchArgs.indexOf('model_provider=\\"other\\"'))
    expect(launchArgs).toContain('model_providers.vitehub.base_url=\\"https://proxy.example/v1\\"')
    expect(launchArgs).not.toContain("proxy-key")
  })

  it.each(["codex", "claude-code"] as const)("resolves %s gateway secrets with invocation purpose", async (provider) => {
    const threadId = "thread-gateway-purpose"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    // The Agent passes its credential context to gateway resolvers, with the Invocation purpose.
    const apiKey = vi.fn((context: AiGatewayContext) => Reflect.get(context, "purpose") === "invocation" ? "proxy-key" : undefined)
    const header = vi.fn((context: AiGatewayContext) => Reflect.get(context, "purpose") === "invocation" ? "client-id" : undefined)
    await createProviderAgentAdapter({
      gateway: cliproxy({ url: "https://proxy.example", apiKey, headers: { "X-Client": header } }),
      provider,
    }).generate(context(threadId) as never)

    expect(apiKey).toHaveBeenCalledWith(expect.objectContaining({ purpose: "invocation" }))
    expect(header).toHaveBeenCalledWith(expect.objectContaining({ purpose: "invocation" }))
    expect(createProviderRuntime.mock.lastCall?.[0].environment).toMatchObject(provider === "codex"
      ? { VITEHUB_GATEWAY_API_KEY: "proxy-key", VITEHUB_GATEWAY_HEADER_0: "client-id" }
      : { ANTHROPIC_AUTH_TOKEN: "proxy-key", ANTHROPIC_CUSTOM_HEADERS: "X-Client: client-id" })
  })

  it.each(["codex", "claude-code"] as const)("preserves gateway transport in every %s usage record", async (provider) => {
    const threadId = "thread-gateway-usage"
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: { totalProcessedTokens: 10 } }),
      event("thread.token-usage.updated", threadId, { usage: { totalProcessedTokens: 12 } }, { itemId: "response-1" }),
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 2, outputTokens: 1, totalProcessedTokens: 15 } }, { itemId: "response-2" }),
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 2, outputTokens: 1, cachedInputTokens: 1, totalProcessedTokens: 15 } }, { itemId: "response-2" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const events = await collect(await createProviderAgentAdapter({
      gateway: cliproxy({ url: "https://proxy.example", apiKey: "proxy-key" }),
      provider,
    }).stream!(context(threadId) as never)) as StreamEvent[]
    const records = events.filter(item => item.type === "usage")
    expect(records).toHaveLength(1)
    for (const item of records) {
      expect(item.usageRecord).toMatchObject({ provider, transport: "gateway" })
      if (provider === "codex") {
        expect(item.usageRecord?.calls?.length).toBeGreaterThan(0)
        for (const call of item.usageRecord?.calls || []) expect(call).toMatchObject({ provider, transport: "gateway" })
      }
    }
  })

  describe("gateway key list", () => {
    beforeEach(() => {
      providerRuntimes.length = 0
    })
    afterEach(() => {
      providerRuntimes.length = 0
    })
    const limited = (threadId: string) => event("turn.completed", threadId, { errorMessage: "Claude usage limit reached. Try again at 2099-01-01T00:00:00Z", state: "failed" }, { turnId: "turn-1" })
    const answered = (threadId: string) => [
      event("content.delta", threadId, { delta: "ready", streamKind: "assistant_text" }, { itemId: "message-1", turnId: "turn-1" }),
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 2, outputTokens: 1, totalProcessedTokens: 3 } }, { itemId: "response-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ]
    const keys = (...values: (string | undefined)[]) => values.map(value => () => value)
    const launchedKey = (index: number) => createProviderRuntime.mock.calls[index]?.[0].environment?.ANTHROPIC_API_KEY

    it("uses one key per Invocation in round-robin order and labels its usage", async () => {
      createProviderRuntime.mockClear()
      const adapter = createProviderAgentAdapter({ gateway: anthropic({ apiKey: keys("key-a", undefined, "key-c") }), provider: "claude-code" })
      const labels = []
      for (const threadId of ["pool-rotate-1", "pool-rotate-2", "pool-rotate-3"]) {
        runtime(threadId, answered(threadId))
        const events = await collect(await adapter.stream!(context(threadId) as never)) as StreamEvent[]
        labels.push(events.find(item => item.type === "usage")?.usageRecord?.credentialSource)
      }
      expect([0, 1, 2].map(launchedKey)).toEqual(["key-a", "key-c", "key-a"])
      expect(labels).toEqual([
        { label: "anthropic#1", source: "explicit" },
        { label: "anthropic#3", source: "explicit" },
        { label: "anthropic#1", source: "explicit" },
      ])
    })

    it("runs the Invocation once more on the next key when the first key has no quota and nothing happened yet", async () => {
      createProviderRuntime.mockClear()
      const gateway = anthropic({ apiKey: keys("key-a", "key-b") })
      const adapter = createProviderAgentAdapter({ gateway, provider: "claude-code" })
      runtime("pool-failover", [limited("pool-failover")])
      runtime("pool-failover", answered("pool-failover"))
      const events = await collect(await adapter.stream!(context("pool-failover") as never)) as StreamEvent[]
      expect([0, 1].map(launchedKey)).toEqual(["key-a", "key-b"])
      expect(events.find(item => item.type === "usage")?.usageRecord?.credentialSource).toEqual({ label: "anthropic#2", source: "explicit" })
      expect(events.some(item => item.type === "text-delta")).toBe(true)

      runtime("pool-after-failover", answered("pool-after-failover"))
      await collect(await adapter.stream!(context("pool-after-failover") as never))
      expect(launchedKey(2)).toBe("key-b")
    })

    it("skips all copies of the rejected credential", async () => {
      createProviderRuntime.mockClear()
      const adapter = createProviderAgentAdapter({ gateway: anthropic({ apiKey: keys("key-a", "key-a", "key-b") }), provider: "claude-code" })
      runtime("pool-duplicate", [limited("pool-duplicate")])
      runtime("pool-duplicate", answered("pool-duplicate"))
      await collect(await adapter.stream!(context("pool-duplicate") as never))
      expect([0, 1].map(launchedKey)).toEqual(["key-a", "key-b"])
    })

    it.each([
      ["The model provider failed the request (HTTP 401).", true],
      ["provider process closed on port 401", false],
      ["provider process crashed", false],
    ])("retries an OpenCode session exit only for credential failures: %s", async (reason, retries) => {
      createProviderRuntime.mockClear()
      const gateway = cliproxy({ apiKey: ["key-a", "key-b"], url: "https://proxy.example" })
      const adapter = createProviderAgentAdapter({ gateway, model: "test-model", permissions: "allow-all", provider: "opencode" })
      const threadId = "pool-opencode-exit"
      runtime(threadId, [event("session.exited", threadId, { exitKind: "error", reason, recoverable: false })])
      if (retries) {
        runtime(threadId, answered(threadId))
        await collect(await adapter.stream!(context(threadId) as never))
      }
      else {
        await expect(collect(await adapter.stream!(context(threadId) as never))).rejects.toThrow(reason)
      }
      expect(createProviderRuntime.mock.calls.map(([options]) => options.environment?.VITEHUB_GATEWAY_API_KEY)).toEqual(retries ? ["key-a", "key-b"] : ["key-a"])
    })

    it("does not run again after text was produced", async () => {
      createProviderRuntime.mockClear()
      const adapter = createProviderAgentAdapter({ gateway: anthropic({ apiKey: keys("key-a", "key-b") }), provider: "claude-code" })
      runtime("pool-output", [event("content.delta", "pool-output", { delta: "partial", streamKind: "assistant_text" }, { itemId: "message-1", turnId: "turn-1" }), limited("pool-output")])
      runtime("pool-output", answered("pool-output"))
      await expect(collect(await adapter.stream!(context("pool-output") as never))).rejects.toThrow("usage limit")
      expect(createProviderRuntime).toHaveBeenCalledTimes(1)
    })

    it("does not run again after a tool call", async () => {
      createProviderRuntime.mockClear()
      const adapter = createProviderAgentAdapter({ gateway: anthropic({ apiKey: keys("key-a", "key-b") }), provider: "claude-code" })
      runtime("pool-tool", [
        event("item.started", "pool-tool", { itemType: "command_execution", title: "Ran", detail: "ls" }, { itemId: "tool-1", turnId: "turn-1" }),
        event("item.completed", "pool-tool", { itemType: "command_execution", title: "Ran", detail: "ls" }, { itemId: "tool-1", turnId: "turn-1" }),
        limited("pool-tool"),
      ])
      runtime("pool-tool", answered("pool-tool"))
      await expect(collect(await adapter.stream!(context("pool-tool") as never))).rejects.toThrow("usage limit")
      expect(createProviderRuntime).toHaveBeenCalledTimes(1)
    })

    it("runs again only once", async () => {
      createProviderRuntime.mockClear()
      const adapter = createProviderAgentAdapter({ gateway: anthropic({ apiKey: keys("key-a", "key-b", "key-c") }), provider: "claude-code" })
      runtime("pool-twice", [limited("pool-twice")])
      runtime("pool-twice", [limited("pool-twice")])
      await expect(collect(await adapter.stream!(context("pool-twice") as never))).rejects.toThrow("usage limit")
      expect(createProviderRuntime).toHaveBeenCalledTimes(2)

      runtime("pool-twice-next", answered("pool-twice-next"))
      runtime("pool-twice-later", answered("pool-twice-later"))
      await collect(await adapter.stream!(context("pool-twice-next") as never))
      await collect(await adapter.stream!(context("pool-twice-later") as never))
      expect([0, 1, 2, 3].map(launchedKey)).toEqual(["key-a", "key-b", "key-c", "key-c"])
    })

    it("does not run again when no other key can serve", async () => {
      createProviderRuntime.mockClear()
      const adapter = createProviderAgentAdapter({ gateway: anthropic({ apiKey: keys("key-a", undefined) }), provider: "claude-code" })
      runtime("pool-single", [limited("pool-single")])
      runtime("pool-single", answered("pool-single"))
      const events: StreamEvent[] = []
      const output = async () => {
        for await (const item of await adapter.stream!(context("pool-single") as never) as AsyncIterable<StreamEvent>) events.push(item)
      }
      await expect(output()).rejects.toThrow("usage limit")
      expect(events.filter(item => item.type === "error")).toEqual([
        expect.objectContaining({ error: expect.stringContaining("usage limit") }),
      ])
      expect(createProviderRuntime).toHaveBeenCalledTimes(1)
    })

    it("keeps a rested key out of the rotation until its reset time", async () => {
      createProviderRuntime.mockClear()
      const adapter = createProviderAgentAdapter({ gateway: anthropic({ apiKey: keys("key-a", "key-b") }), provider: "claude-code" })
      runtime("pool-rest-1", [limited("pool-rest-1")])
      runtime("pool-rest-1", answered("pool-rest-1"))
      await collect(await adapter.stream!(context("pool-rest-1") as never))
      for (const threadId of ["pool-rest-2", "pool-rest-3"]) {
        runtime(threadId, answered(threadId))
        await collect(await adapter.stream!(context(threadId) as never))
      }
      expect([0, 1, 2, 3].map(launchedKey)).toEqual(["key-a", "key-b", "key-b", "key-b"])
    })

    it("still rejects driver.env variables that the gateway owns", async () => {
      runtime("pool-env", answered("pool-env"))
      await expect(createProviderAgentAdapter({ gateway: anthropic({ apiKey: keys("key-a", "key-b") }), provider: "claude-code", env: { ANTHROPIC_API_KEY: "other" } }).generate(context("pool-env") as never)).rejects.toMatchObject({ code: "AGENT_R0979" })
      providerRuntimes.length = 0
    })
  })

  it("does not prepare Codex credentials that a gateway replaces", async () => {
    const threadId = "thread-gateway-credentials"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const credentials = vi.fn(() => "{}")
    await createProviderAgentAdapter({
      credentialProfile: "replaced",
      credentials,
      gateway: cliproxy({ url: "https://proxy.example", apiKey: "proxy-key" }),
      provider: "codex",
    }).generate(context(threadId) as never)

    expect(credentials).not.toHaveBeenCalled()
    const options = createProviderRuntime.mock.lastCall?.[0]
    expect(options?.settings).not.toHaveProperty("homePath")
    expect(String(options?.settings?.launchArgs)).not.toContain("cli_auth_credentials_store")
  })

  it("routes Claude Code through driver.gateway", async () => {
    const threadId = "thread-claude-gateway"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    await createProviderAgentAdapter({ gateway: vercel({ apiKey: "vercel-key" }), provider: "claude-code" }).generate(context(threadId) as never)

    expect(createProviderRuntime.mock.lastCall?.[0].environment).toMatchObject({
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_AUTH_TOKEN: "vercel-key",
      ANTHROPIC_BASE_URL: "https://ai-gateway.vercel.sh/claude-code",
    })
    expect(String(createProviderRuntime.mock.lastCall?.[0].settings?.launchArgs || "")).not.toContain("model_provider")
  })

  it.each(["ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS"])("rejects resolved driver.env.%s that the gateway owns", async (variable) => {
    // The invocation fails before it starts a provider runtime, so queue none.
    const threadId = "thread-gateway-conflict"
    await expect(createProviderAgentAdapter({
      env: async () => ({ [variable]: "https://other.example" }),
      gateway: defineAiGateway({ name: "proxy", baseURL: { "claude-code": "https://proxy.example" }, apiKey: "k" }),
      provider: "claude-code",
    }).generate(context(threadId) as never)).rejects.toThrow(`driver.gateway sets ${variable}`)
  })

  it("resolves provider environment once and launches through an isolated executable", async () => {
    const threadId = "thread-dynamic-launch"
    const outputRoot = await mkdtemp(join(tmpdir(), "vitehub-launch-test-"))
    const outputPath = join(outputRoot, "args.json")
    let launcherPath: string | undefined
    const env = vi.fn(() => ({ LAUNCH_OUTPUT: outputPath, PATH: undefined, PROVIDER_SELECTED: "selected" }))
    const launch = vi.fn((launchContext: { command: string, cwd: string, environment: Readonly<Record<string, string | undefined>>, requiredEnvironment: readonly string[] }) => {
      expect(launchContext).toMatchObject({
        command: "/app/node_modules/@openai/codex/bin/codex.js",
        environment: expect.objectContaining({ LAUNCH_OUTPUT: outputPath, PROVIDER_SELECTED: "selected" }),
      })
      expect(launchContext.environment).not.toHaveProperty("PATH")
      expect(launchContext.cwd).toContain("vitehub-provider-")
      expect(Object.isFrozen(launchContext.environment)).toBe(true)
      expect(launchContext.requiredEnvironment).toEqual(["VITEHUB_BROWSER_ACTIVE"])
      expect(Object.isFrozen(launchContext.requiredEnvironment)).toBe(true)
      return {
        args: ["-e", 'require("node:fs").writeFileSync(process.env.LAUNCH_OUTPUT, JSON.stringify(process.argv.slice(1)))'],
        command: process.execPath,
      }
    })
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession() {
        const options = createProviderRuntime.mock.lastCall?.[0]
        const binaryPath = options?.settings?.binaryPath
        // SAFETY: The mocked provider runtime contract declares binaryPath as string when configured.
        launcherPath = binaryPath as string | undefined
        if (!launcherPath) throw new Error("Expected generated provider launcher.")
        expect((await stat(launcherPath)).mode & 0o777).toBe(0o700)
        const launched = spawnSync(launcherPath, ["app-server", "--flag"], { env: options?.environment, encoding: "utf8" })
        expect(launched.status, launched.stderr).toBe(0)
      },
    })
    try {
      // SAFETY: This fixture intentionally supplies the minimal provider request context under test.
      await createProviderAgentAdapter({ env, launch, provider: "codex" }).generate(context(threadId) as never)
      expect(env).toHaveBeenCalledOnce()
      expect(launch).toHaveBeenCalledOnce()
      expect(JSON.parse(await readFile(outputPath, "utf8"))).toEqual(["app-server", "--flag"])
      await expect(access(launcherPath!)).rejects.toThrow()
    }
    finally {
      await rm(outputRoot, { force: true, recursive: true })
    }
  })

  it("declares late framework environment required by provider tools", async () => {
    const threadId = "thread-required-launch-environment"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const launch = vi.fn(({ command }: { command: string, requiredEnvironment: readonly string[] }) => ({ command }))
    const invocation = context(threadId, { tools: { lookup: { execute: vi.fn(), inputSchema: {} } } })

    // SAFETY: This fixture supplies the minimal provider invocation context needed to expose tool-owned launch environment.
    await createProviderAgentAdapter({ launch, provider: "codex" }).generate(invocation as never)

    expect(launch).toHaveBeenCalledWith(expect.objectContaining({
      requiredEnvironment: ["VITEHUB_BROWSER_ACTIVE", "VITEHUB_MCP_BEARER_TOKEN"],
    }))
  })

  it("retains a redacted launch stderr tail when a custom launcher exits", async () => {
    const threadId = "thread-launch-diagnostic"
    const secret = "launch-secret-value"
    const shortSecret = "x7z"
    runtime(threadId, [], {
      async onStartSession() {
        const options = createProviderRuntime.mock.lastCall?.[0]
        const binaryPath = String(options?.settings?.binaryPath)
        const launched = spawnSync(binaryPath, [], {
          encoding: "utf8",
          env: { ...options?.environment, VITEHUB_MCP_BEARER_TOKEN: secret },
        })
        expect(launched.status).toBe(5)
        const persisted = await readFile(join(binaryPath, "..", "provider-launch-failure.json"), "utf8")
        expect(persisted).not.toContain(secret)
        expect(persisted).toContain("token=[REDACTED] short=[REDACTED] label=ordinary-value")
        expect(persisted).not.toContain(shortSecret)
        expect(persisted).not.toContain("gateway-proxy-secret")
        throw new Error("Codex App Server process exited with code 5")
      },
    })

    let failure: unknown
    try {
      await createProviderAgentAdapter({
        env: { SHORT_TOKEN: shortSecret },
        gateway: defineAiGateway({ name: "proxy", baseURL: { codex: "http://127.0.0.1:8317/v1" }, apiKey: "gateway-proxy-secret" }),
        launch: {
          args: ["-e", 'process.stderr.write(`runner failed token=${process.env.VITEHUB_MCP_BEARER_TOKEN} short=${process.env.SHORT_TOKEN} label=ordinary-value proxy=${process.env.VITEHUB_GATEWAY_API_KEY}\\n`);process.exit(5)'],
          command: process.execPath,
        },
        provider: "codex",
        // SAFETY: This fixture supplies the exact tool-bearing provider invocation context exercised by the launcher.
      }).generate(context(threadId, { tools: { lookup: { execute: vi.fn(), inputSchema: {} } } }) as never)
    }
    catch (error) {
      failure = error
    }

    const shape = getViteHubErrorShape(failure)
    expect(shape).toMatchObject({
      code: "PROVIDER_LAUNCH_FAILED",
      details: {
        exitCode: 5,
        phase: "launch",
        stderr: "runner failed token=[REDACTED] short=[REDACTED] label=ordinary-value proxy=[REDACTED]",
      },
    })
    expect(shape?.requestId).toMatch(/^provider-[a-f0-9]{12}$/)
    // SAFETY: The adapter rejection under test is an Error whose optional cause preserves the provider runtime failure.
    expect((failure as Error & { cause?: unknown }).cause).toMatchObject({ message: "Codex App Server process exited with code 5" })
    expect(JSON.stringify(shape)).not.toContain(secret)
    expect(JSON.stringify(shape)).not.toContain(shortSecret)
    expect(JSON.stringify(shape)).not.toContain("gateway-proxy-secret")
    vi.unstubAllEnvs()
  })

  it("redacts arbitrary provider credentials before truncating launch stderr", async () => {
    const threadId = "thread-launch-diagnostic-boundary"
    const databaseUrl = "postgres://quiver:boundary-secret@database/quiver"
    const leakedSuffix = databaseUrl.slice(-8)
    runtime(threadId, [], {
      async onStartSession() {
        const options = createProviderRuntime.mock.lastCall?.[0]
        const binaryPath = String(options?.settings?.binaryPath)
        const launched = spawnSync(binaryPath, [], { encoding: "utf8", env: options?.environment })
        expect(launched.status).toBe(5)
        const persisted = await readFile(join(binaryPath, "..", "provider-launch-failure.json"), "utf8")
        const persistedDiagnostic: unknown = JSON.parse(persisted)
        expect(persisted).not.toContain(databaseUrl)
        expect(persisted).not.toContain(leakedSuffix)
        if (!isRuntimeRecord(persistedDiagnostic) || typeof persistedDiagnostic.stderr !== "string") {
          throw new TypeError("Expected the persisted provider launch diagnostic to contain stderr.")
        }
        expect(Buffer.byteLength(persistedDiagnostic.stderr)).toBeLessThanOrEqual(stderrLimit)
        throw new Error("Codex App Server process exited with code 5")
      },
    })

    const stderrLimit = 16_384
    const repeatedCredentials = 100
    const trailingBytes = stderrLimit + databaseUrl.length - leakedSuffix.length - databaseUrl.length * repeatedCredentials
    let failure: unknown
    try {
      await createProviderAgentAdapter({
        env: { DATABASE_URL: databaseUrl },
        launch: {
          args: ["-e", `process.stderr.write("x".repeat(128)+process.env.DATABASE_URL+process.env.DATABASE_URL.repeat(${repeatedCredentials})+"y".repeat(${trailingBytes}));process.exit(5)`],
          command: process.execPath,
        },
        provider: "codex",
        // SAFETY: This fixture places a provider credential across the retained stderr boundary.
      }).generate(context(threadId) as never)
    }
    catch (error) {
      failure = error
    }

    const shape = getViteHubErrorShape(failure)
    expect(shape).toMatchObject({
      code: "PROVIDER_LAUNCH_FAILED",
      details: { exitCode: 5, phase: "launch", stderrBytes: 128 + databaseUrl.length * (repeatedCredentials + 1) + trailingBytes, stderrTruncated: true },
    })
    expect(JSON.stringify(shape)).not.toContain(databaseUrl)
    expect(JSON.stringify(shape)).not.toContain(leakedSuffix)
  })

  it("reports a custom launcher that exits successfully before the provider handshake", async () => {
    const threadId = "thread-zero-exit-launch-diagnostic"
    runtime(threadId, [], {
      async onStartSession() {
        const options = createProviderRuntime.mock.lastCall?.[0]
        const launched = spawnSync(String(options?.settings?.binaryPath), [], { encoding: "utf8", env: options?.environment })
        expect(launched.status).toBe(0)
        throw new Error("Codex App Server process exited before the handshake")
      },
    })

    let failure: unknown
    try {
      await createProviderAgentAdapter({
        launch: {
          args: ["-e", 'process.stderr.write("launcher stopped before handshake\\n")'],
          command: process.execPath,
        },
        provider: "codex",
        // SAFETY: This fixture supplies the minimal provider invocation context needed to exercise an early launcher exit.
      }).generate(context(threadId) as never)
    }
    catch (error) {
      failure = error
    }

    expect(getViteHubErrorShape(failure)).toMatchObject({
      code: "PROVIDER_LAUNCH_FAILED",
      details: {
        exitCode: 0,
        phase: "launch",
        stderr: "launcher stopped before handshake",
      },
    })
  })

  it("launches a provider again when it exits before its first event", async () => {
    const threadId = "thread-launch-retry"
    const root = await mkdtemp(join(tmpdir(), "vitehub-session-log-"))
    const logPath = join(root, "events.ndjson")
    const sessionLog = vi.fn(() => logPath)
    const failedLaunch = {
      async onStartSession() {
        const options = createProviderRuntime.mock.lastCall?.[0]
        spawnSync(String(options?.settings?.binaryPath), [], { encoding: "utf8", env: options?.environment })
        throw new Error("Codex App Server process exited with code 1")
      },
    }
    runtime(threadId, [], failedLaunch)
    runtime(threadId, [], failedLaunch)
    runtime(threadId, [
      event("content.delta", threadId, { delta: "ready", streamKind: "assistant_text" }, { itemId: "message-1", turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const launches = createProviderRuntime.mock.calls.length
    providerLaunchRetry.delaysMs = [1, 1]
    try {
      const adapter = createProviderAgentAdapter({
        gateway: cliproxy({ apiKey: ["key-a", "key-b"], url: "https://proxy.example" }),
        launch: {
          args: ["-e", 'require("node:fs").writeSync(2, "failed to initialize sqlite state runtime\\n");process.exit(1)'],
          command: process.execPath,
        },
        provider: "codex",
        sessionLog,
        // SAFETY: This fixture supplies the minimal provider invocation context needed to exercise a relaunch.
      })
      const result = await adapter.generate(context(threadId) as never)

      expect(result).toMatchObject({ text: "ready", sessionLog: logPath })
      expect(sessionLog).toHaveBeenCalledOnce()
      expect((await readFile(logPath, "utf8")).match(/"type":"meta"/g)).toHaveLength(1)
      expect(createProviderRuntime.mock.calls.length - launches).toBe(3)
      expect(createProviderRuntime.mock.calls.slice(launches).map(([options]) => options.environment?.VITEHUB_GATEWAY_API_KEY)).toEqual(["key-a", "key-a", "key-a"])
      expect(warn).toHaveBeenCalledTimes(2)
      expect(warn.mock.calls[0]?.[1]).toBe("failed to initialize sqlite state runtime")
    }
    finally {
      providerLaunchRetry.delaysMs = []
      warn.mockRestore()
      await rm(root, { force: true, recursive: true })
    }
  })

  it("bounds diagnostics while forwarding high-volume provider stderr", async () => {
    const threadId = "thread-launch-stderr-backpressure"
    const stderrBytes = 256 * 1024
    runtime(threadId, [], {
      async onStartSession() {
        const options = createProviderRuntime.mock.lastCall?.[0]
        const launched = spawnSync(String(options?.settings?.binaryPath), [], { encoding: "utf8", env: options?.environment })
        expect(launched.status).toBe(9)
        expect(Buffer.byteLength(launched.stderr)).toBe(stderrBytes)
        throw new Error("Codex App Server process exited with code 9")
      },
    })

    let failure: unknown
    try {
      await createProviderAgentAdapter({
        launch: {
          args: ["-e", `process.stderr.write("x".repeat(${stderrBytes}),()=>process.exit(9))`],
          command: process.execPath,
        },
        provider: "codex",
        // SAFETY: This fixture supplies the minimal provider invocation context needed to exercise bounded stderr forwarding.
      }).generate(context(threadId) as never)
    }
    catch (error) {
      failure = error
    }

    expect(getViteHubErrorShape(failure)).toMatchObject({
      code: "PROVIDER_LAUNCH_FAILED",
      details: {
        exitCode: 9,
        stderrBytes,
        stderrTruncated: true,
      },
    })
    expect(getViteHubErrorShape(failure)?.details?.stderr).toHaveLength(16_384)
  })

  it("stops signal-ignoring descendants before a provider launcher exits", async () => {
    const threadId = "thread-launch-process-group"
    const heartbeatPath = join(tmpdir(), `vitehub-launch-heartbeat-${crypto.randomUUID()}`)
    const wrapperPidPath = join(tmpdir(), `vitehub-launch-wrapper-${crypto.randomUUID()}`)
    const descendant = `const{writeFileSync}=require("node:fs");process.on("SIGTERM",()=>{});setInterval(()=>writeFileSync(process.argv[1],String(Date.now())),20)`
    const wrapper = `const{spawn}=require("node:child_process");const{writeFileSync}=require("node:fs");writeFileSync(process.env.WRAPPER_PID_PATH,String(process.pid));spawn(process.execPath,["-e",${JSON.stringify(descendant)},process.env.HEARTBEAT_PATH],{stdio:"ignore"});process.on("SIGTERM",()=>process.exit(0));setInterval(()=>{},1000)`
    let wrapperPid: number | undefined
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession() {
        const options = createProviderRuntime.mock.lastCall?.[0]
        const binaryPath = options?.settings?.binaryPath
        expect(binaryPath).toEqual(expect.any(String))
        const launched = spawn(String(binaryPath), [], { env: options?.environment, stdio: "ignore" })
        await expect.poll(async () => access(heartbeatPath).then(() => true, () => false)).toBe(true)
        wrapperPid = Number(await readFile(wrapperPidPath, "utf8"))
        const closed = once(launched, "close")
        launched.kill("SIGTERM")
        await closed
        const stoppedAt = await readFile(heartbeatPath, "utf8")
        await new Promise(resolve => setTimeout(resolve, 100))
        await expect(readFile(heartbeatPath, "utf8")).resolves.toBe(stoppedAt)
      },
    })
    try {
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      const invocationContext = context(threadId) as never
      await createProviderAgentAdapter({
        env: { HEARTBEAT_PATH: heartbeatPath, WRAPPER_PID_PATH: wrapperPidPath },
        launch: { args: ["-e", wrapper], command: process.execPath },
        provider: "codex",
      }).generate(invocationContext)
    }
    finally {
      if (wrapperPid) {
        try {
          process.kill(-wrapperPid, "SIGKILL")
        }
        catch {}
      }
      await Promise.all([
        rm(heartbeatPath, { force: true }),
        rm(wrapperPidPath, { force: true }),
      ])
    }
  })

  it.skipIf(process.platform !== "linux")("stops tool processes that left the provider process group when the pass ends", async () => {
    const threadId = "thread-pass-setsid-leftover"
    let leftover: number | undefined
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onSendTurn() {
        // A tool command that starts a new session, like a hung `pnpm exec` that Codex gave up on.
        const environment = createProviderRuntime.mock.lastCall?.[0].environment
        const tool = spawn("sh", ["-c", "setsid sh -c 'echo $$; exec sleep 600 >/dev/null' &"], { env: environment, stdio: ["ignore", "pipe", "ignore"] })
        let output = ""
        for await (const chunk of tool.stdout) output += chunk
        leftover = Number(output.trim())
      },
    })
    // A killed orphan can stay a zombie until its new parent reaps it.
    const running = (pid: number) => readFile(`/proc/${pid}/stat`, "utf8").then(stat => !/\) Z /.test(stat), () => false)
    try {
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)
      expect(leftover).toBeGreaterThan(0)
      await expect.poll(() => running(leftover!)).toBe(false)
    }
    finally {
      if (leftover) {
        try {
          process.kill(leftover, "SIGKILL")
        }
        catch {}
      }
    }
  })

  it.each([false, true])("captures provider files before cleanup (callback failure: %s)", async (fail) => {
    const threadId = `thread-exit-evidence-${fail}`
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    let root = ""
    let evidence: string | undefined
    const onExit = vi.fn(async ({ cwd, abortSignal }: { cwd: string, abortSignal: AbortSignal }) => {
      expect(provider.close).toHaveBeenCalledOnce()
      expect(abortSignal.aborted).toBe(false)
      root = cwd
      expect(await readFile(join(cwd, "AGENTS.md"), "utf8")).toBe("")
      expect(launchedCodexDeveloperInstructions()).toBe("exit evidence instructions")
      evidence = await readFile(join(cwd, "proof.txt"), "utf8")
      if (fail) throw new Error("evidence failed")
    })
    const adapter = createProviderAgentAdapter({
      instructions: "exit evidence instructions",
      launch: async ({ cwd, command }) => {
        await writeFile(join(cwd, "proof.txt"), "verified by host")
        return { command, onExit }
      },
      provider: "codex",
    })
    // SAFETY: This fixture supplies the minimal provider request context.
    const result = adapter.generate(context(threadId) as never)
    if (fail) await expect(result).rejects.toThrow("cleanup failed")
    else await result
    expect(evidence).toBe("verified by host")
    expect(onExit).toHaveBeenCalledOnce()
    await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" })
  })

  it.each([false, true])("skips auxiliary exit evidence with a launch resolver: %s", async (resolver) => {
    const threadId = `thread-auxiliary-exit-${resolver}`
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const onExit = vi.fn()
    const launch = { command: process.execPath, onExit }
    const adapter = createProviderAgentAdapter({ launch: resolver ? () => launch : launch, provider: "codex" })
    // SAFETY: This fixture marks the minimal provider context as an auxiliary title run.
    await adapter.generate(markAuxiliaryMessageChannelInstructionContext(context(threadId)) as never)
    expect(onExit).not.toHaveBeenCalled()
  })

  it("gives exit evidence a full deadline after slow shutdown", async () => {
    vi.useFakeTimers()
    try {
      const threadId = "thread-exit-slow-shutdown"
      const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
      let closing!: () => void
      const closeStarted = new Promise<void>(resolve => closing = resolve)
      provider.close.mockImplementationOnce(async () => {
        closing()
        await new Promise(resolve => setTimeout(resolve, 9_000))
      })
      let started!: () => void
      const exitStarted = new Promise<void>(resolve => started = resolve)
      const onExit = vi.fn(async ({ cwd, abortSignal }: { cwd: string, abortSignal: AbortSignal }) => {
        started()
        await new Promise(resolve => setTimeout(resolve, 2_000))
        expect(abortSignal.aborted).toBe(false)
        await access(cwd)
      })
      // SAFETY: This fixture supplies the minimal provider request context.
      const result = createProviderAgentAdapter({ launch: { command: process.execPath, onExit }, provider: "codex" }).generate(context(threadId) as never)
      await closeStarted
      await vi.advanceTimersByTimeAsync(9_000)
      await exitStarted
      await vi.advanceTimersByTimeAsync(2_000)
      await result
      expect(onExit).toHaveBeenCalledOnce()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("bounds an exit callback and fails instead of reporting successful evidence", async () => {
    vi.useFakeTimers()
    try {
      const threadId = "thread-exit-timeout"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
      let root = ""
      let exitSignal: AbortSignal | undefined
      let started!: () => void
      const exitStarted = new Promise<void>(resolve => started = resolve)
      const onExit = vi.fn(({ cwd, abortSignal }: { cwd: string, abortSignal: AbortSignal }) => {
        root = cwd
        exitSignal = abortSignal
        started()
        return new Promise<void>(() => {})
      })
      // SAFETY: This fixture supplies the minimal provider request context.
      const result = createProviderAgentAdapter({ launch: { command: process.execPath, onExit }, provider: "codex" }).generate(context(threadId) as never)
      const rejected = expect(result).rejects.toThrow("cleanup failed")
      await exitStarted
      await vi.advanceTimersByTimeAsync(10_000)
      await rejected
      expect(exitSignal?.aborted).toBe(true)
      expect(onExit).toHaveBeenCalledOnce()
      await vi.waitFor(async () => await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" }))
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("captures exit evidence after a failed provider turn", async () => {
    const threadId = "thread-exit-failed-turn"
    const provider = runtime(threadId, [])
    provider.sendTurn.mockRejectedValueOnce(new Error("provider failed"))
    const onExit = vi.fn(async ({ cwd }: { cwd: string }) => {
      expect(provider.close).toHaveBeenCalledOnce()
      await access(cwd)
    })
    // SAFETY: This fixture supplies the minimal provider request context.
    await expect(createProviderAgentAdapter({ launch: { command: process.execPath, onExit }, provider: "codex" }).generate(context(threadId) as never)).rejects.toThrow("provider failed")
    expect(onExit).toHaveBeenCalledOnce()
  })

  it("resolves object-form provider environments", async () => {
    const threadId = "thread-object-environment"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const resolve = vi.fn(() => ({ PROVIDER_SELECTED: "object" }))

    // SAFETY: This fixture intentionally supplies the minimal provider request context under test.
    await createProviderAgentAdapter({ env: { resolve }, provider: "codex" }).generate(context(threadId) as never)

    expect(resolve).toHaveBeenCalledOnce()
    expect(createProviderRuntime).toHaveBeenLastCalledWith(expect.objectContaining({
      environment: expect.objectContaining({ PROVIDER_SELECTED: "object" }),
    }))
  })

  it("removes a provider launcher when runtime cleanup fails", async () => {
    const threadId = "thread-launch-cleanup-failure"
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    provider.close.mockRejectedValueOnce(new Error("close failed"))

    // SAFETY: This fixture intentionally supplies the minimal provider request context under test.
    await expect(createProviderAgentAdapter({
      launch: { command: process.execPath },
      provider: "codex",
    }).generate(
      // SAFETY: This fixture intentionally supplies the minimal provider request context under test.
      context(threadId) as never,
    )).rejects.toThrow("cleanup failed")

    const launcherPath = createProviderRuntime.mock.lastCall?.[0].settings?.binaryPath
    expect(launcherPath).toEqual(expect.any(String))
    await expect(access(String(launcherPath))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("validates invocation-resolved provider settings after resolution", async () => {
    // SAFETY: The invalid environment and minimal context exercise runtime validation boundaries.
    await expect(createProviderAgentAdapter({
      // SAFETY: This invalid fixture exercises the runtime resolver boundary.
      env: (() => []) as never,
      provider: "codex",
    }).generate(
      // SAFETY: This fixture intentionally supplies the minimal provider request context under test.
      context("thread-invalid-dynamic-env") as never,
    )).rejects.toThrow("driver.env must resolve to an object")
    await expect(createProviderAgentAdapter({
      credentials: "{}",
      env: () => ({ CODEX_HOME: "/tmp/conflict" }),
      provider: "codex",
    }).generate(
      // SAFETY: This fixture intentionally supplies the minimal provider request context under test.
      context("thread-dynamic-codex-home") as never,
    )).rejects.toThrow("resolved driver.env.CODEX_HOME")
    await expect(createProviderAgentAdapter({
      env: () => ({ T3CODE_CODEX_LAUNCH_ARGS: "--conflict" }),
      model: "gpt-5.6-sol",
      provider: "codex",
      reasoningEffort: "high",
    }).generate(
      // SAFETY: This fixture intentionally supplies the minimal provider request context under test.
      context("thread-dynamic-launch-args") as never,
    )).rejects.toThrow("resolved driver.env.T3CODE_CODEX_LAUNCH_ARGS")
    await expect(createProviderAgentAdapter({
      env: () => ({ T3_MCP_BEARER_TOKEN: "token" }),
      provider: "codex",
    }).generate(
      // SAFETY: This fixture intentionally supplies the minimal provider request context under test.
      context("thread-dynamic-old-mcp-token") as never,
    )).rejects.toMatchObject({ code: "AGENT_MCP_BEARER_TOKEN_RENAMED" })
    await expect(createProviderAgentAdapter({
      // SAFETY: This invalid fixture exercises the runtime launch validation boundary.
      launch: () => ({ args: [1], command: "wrapper" } as never),
      provider: "codex",
    }).generate(
      // SAFETY: This fixture intentionally supplies the minimal provider request context under test.
      context("thread-invalid-dynamic-launch") as never,
    )).rejects.toThrow("driver.launch args must contain only strings")
  })

  it("rejects a non-callable provider exit callback", async () => {
    await expect(createProviderAgentAdapter({
      // SAFETY: This malformed launch result exercises runtime validation.
      launch: { command: process.execPath, onExit: "invalid" } as never,
      provider: "codex",
      // SAFETY: This fixture supplies the minimal provider request context.
    }).generate(context("thread-invalid-exit") as never)).rejects.toThrow("driver.launch onExit must be a function")
  })

  it("preserves ambient CODEX_HOME for unprovisioned Codex runs", async () => {
    const threadId = "thread-ambient-codex-home"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    vi.stubEnv("CODEX_HOME", "/var/lib/ambient-codex")
    try {
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)

      expect(createProviderRuntime).toHaveBeenLastCalledWith(expect.objectContaining({
        environment: expect.objectContaining({ CODEX_HOME: "/var/lib/ambient-codex" }),
      }))
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it("keeps named credential profiles under the ViteHub data root", async () => {
    const threadId = "thread-profile-ignores-ambient-codex-home"
    const profile = `provider-profile-${crypto.randomUUID()}`
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    vi.stubEnv("CODEX_HOME", join(tmpdir(), `ambient-codex-${crypto.randomUUID()}`))
    try {
      await createProviderAgentAdapter({
        credentialProfile: profile,
        credentials: JSON.stringify({ OPENAI_API_KEY: "private" }),
        provider: "codex",
        // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      }).generate(context(threadId) as never)

      expect(createProviderRuntime).toHaveBeenLastCalledWith(expect.objectContaining({
        settings: expect.objectContaining({
          homePath: resolve(process.cwd(), ".vitehub", "data", "codex", profile),
        }),
      }))
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it("preserves explicit provider runtime settings until ViteHub owns them", async () => {
    const threadId = "thread-provider-settings"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])

    await createProviderAgentAdapter({
      provider: "codex",
      providerSettings: {
        binaryPath: "/opt/codex/bin/codex",
        homePath: "/var/lib/codex",
        launchArgs: "--custom-flag",
      },
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    }).generate(context(threadId) as never)

    expect(createProviderRuntime).toHaveBeenLastCalledWith(expect.objectContaining({
      settings: {
        binaryPath: "/opt/codex/bin/codex",
        homePath: "/var/lib/codex",
        launchArgs: "--custom-flag",
      },
    }))
  })

  it.each(["codex", "claude-code"] as const)("passes a durable session store to the %s runtime", async (provider) => {
    const threadId = `thread-session-store-${provider}`
    const path = `.vitehub/${threadId}.sqlite`
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider, sessionStorePath: path }).generate(context(threadId) as never)

    expect(createSqliteProviderRuntimeSessionStore).toHaveBeenLastCalledWith(resolve(path))
    expect(createProviderRuntime).toHaveBeenLastCalledWith(expect.objectContaining({
      sessionStore: expect.objectContaining({ get: expect.any(Function), set: expect.any(Function) }),
    }))
    expect(createProviderRuntime.mock.lastCall?.[0].settings).not.toHaveProperty("sessionStorePath")
  })

  it("partitions durable cursors by the ViteHub session identity", async () => {
    const threadId = `thread-durable-session-${crypto.randomUUID()}`
    const path = `.vitehub/${threadId}.sqlite`
    const sessionContext = (sessionId: string) => {
      const value = context(threadId)
      value.context.set("chat.sessionId", `${threadId}:chat-session:${sessionId}`)
      return value
    }
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      turnResumeCursor: "session-a-cursor",
    })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "codex", sessionStorePath: path }).generate(sessionContext("a") as never)
    const sessionAStore = createProviderRuntime.mock.lastCall?.[0].sessionStore
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "codex", sessionStorePath: path }).generate(sessionContext("b") as never)
    const sessionBStore = createProviderRuntime.mock.lastCall?.[0].sessionStore

    expect(sessionAStore).toBeDefined()
    expect(sessionBStore).toBeDefined()
    if (!sessionAStore || !sessionBStore) throw new Error("Expected partitioned provider session stores.")
    expect(await sessionAStore.get(threadId)).toBe("session-a-cursor")
    expect(await sessionBStore.get(threadId)).toBeUndefined()
  })

  it("restores a durable cursor without replaying previous messages after an adapter restart", async () => {
    const threadId = `thread-durable-restart-${crypto.randomUUID()}`
    const path = `.vitehub/${threadId}.sqlite`
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      turnResumeCursor: "durable-cursor",
    })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "codex", sessionStorePath: path }).generate(context(threadId) as never)
    const resumed = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "codex", sessionStorePath: path }).generate(context(threadId, {
      messages: [
        { parts: [{ text: "previous question", type: "text" }], role: "user" },
        { parts: [{ text: "previous answer", type: "text" }], role: "assistant" },
        { parts: [{ text: "continue", type: "text" }], role: "user" },
      ],
      prompt: "continue",
    }) as never)

    expect(resumed.startSession).toHaveBeenCalledWith(expect.objectContaining({ resumeCursor: "durable-cursor" }))
    expect(resumed.sendTurn).toHaveBeenCalledWith(expect.objectContaining({ input: "continue" }))
  })

  it("consumes a durable cursor before starting each resumed invocation", async () => {
    const threadId = `thread-durable-consume-${crypto.randomUUID()}`
    const path = `.vitehub/${threadId}.sqlite`
    const persistedThreadId = JSON.stringify(["unknown", "user", "invoker", threadId])
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      turnResumeCursor: "durable-cursor",
    })
    const adapter = createProviderAgentAdapter({ provider: "codex", sessionStorePath: path })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId) as never)
    const durableStore = await lastDurableProviderSessionStore()
    expect(await durableStore.get(persistedThreadId)).toEqual({
      __vitehubProviderSessionCursor: "ready",
      provider: "codex",
      // #2636 records the digest of the Codex developer instructions that started the session.
      instructions: expect.stringMatching(/^[0-9a-f]{64}$/),
      value: "durable-cursor",
    })

    let releaseStart!: () => void
    const startBlocked = new Promise<void>(resolve => releaseStart = resolve)
    const resumed = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      onStartSession: () => startBlocked,
    })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = adapter.generate(context(threadId) as never)

    await vi.waitFor(() => expect(resumed.startSession).toHaveBeenCalledOnce())
    expect(await durableStore.get(persistedThreadId)).toBeUndefined()
    releaseStart()
    await result

    expect(await durableStore.get(persistedThreadId)).toEqual({
      __vitehubProviderSessionCursor: "ready",
      provider: "codex",
      // #2636 records the digest of the Codex developer instructions that started the session.
      instructions: expect.stringMatching(/^[0-9a-f]{64}$/),
      value: "durable-cursor",
    })
  })

  it("starts a new session when another provider started the durable one", async () => {
    const threadId = `thread-durable-switch-${crypto.randomUUID()}`
    const path = `.vitehub/${threadId}.sqlite`
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      turnResumeCursor: "durable-cursor",
    })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "codex", sessionStorePath: path }).generate(context(threadId) as never)
    const switched = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "claude-code", sessionStorePath: path }).generate(context(threadId) as never)

    expect(switched.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ resumeCursor: expect.anything() }))
  })

  it("keeps an aborted durable cursor consumption behind the session lock", async () => {
    const threadId = `thread-durable-consume-abort-${crypto.randomUUID()}`
    const path = `.vitehub/${threadId}.sqlite`
    const persistedThreadId = JSON.stringify(["unknown", "user", "invoker", threadId])
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      turnResumeCursor: "durable-cursor",
    })
    const adapter = createProviderAgentAdapter({ provider: "codex", sessionStorePath: path })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId) as never)
    const durableStore = await lastDurableProviderSessionStore()
    const storedCursor = await durableStore.get(persistedThreadId)
    const initialGetCalls = durableStore.get.mock.calls.length
    let releaseConsume!: () => void
    const consumeBlocked = new Promise<void>(resolve => releaseConsume = resolve)
    durableStore.get.mockImplementationOnce(async () => {
      await consumeBlocked
      return storedCursor
    })

    const controller = new AbortController()
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const cancelled = adapter.generate(context(threadId, {
      input: { abortSignal: controller.signal, prompt: "hello" },
    }) as never)
    await vi.waitFor(() => expect(durableStore.get).toHaveBeenCalledTimes(initialGetCalls + 1))
    controller.abort("cancelled")
    await expect(cancelled).rejects.toBe("cancelled")

    const recovered = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      turnResumeCursor: "recovered-cursor",
    })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const recovery = adapter.generate(context(threadId) as never)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(recovered.startSession).not.toHaveBeenCalled()

    releaseConsume()
    await recovery
    expect(await durableStore.get(persistedThreadId)).toEqual({
      __vitehubProviderSessionCursor: "ready",
      provider: "codex",
      // #2636 records the digest of the Codex developer instructions that started the session.
      instructions: expect.stringMatching(/^[0-9a-f]{64}$/),
      value: "recovered-cursor",
    })
  })

  it("does not persist sessions that ViteHub cannot safely resume", async () => {
    const ephemeralThreadId = `thread-ephemeral-store-${crypto.randomUUID()}`
    runtime(ephemeralThreadId, [event("turn.completed", ephemeralThreadId, { state: "completed" }, { turnId: "turn-1" })])
    await createProviderAgentAdapter({
      credentials: () => "{}",
      provider: "codex",
      sessionStorePath: `.vitehub/${ephemeralThreadId}.sqlite`,
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    }).generate(context(ephemeralThreadId) as never)
    expect(createProviderRuntime.mock.lastCall?.[0]).not.toHaveProperty("sessionStore")

    const auxiliaryThreadId = `thread-auxiliary-store-${crypto.randomUUID()}`
    runtime(auxiliaryThreadId, [event("turn.completed", auxiliaryThreadId, { state: "completed" }, { turnId: "turn-1" })])
    await createProviderAgentAdapter({
      provider: "claude-code",
      sessionStorePath: `.vitehub/${auxiliaryThreadId}.sqlite`,
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    }).generate(markAuxiliaryMessageChannelInstructionContext(context(auxiliaryThreadId)) as never)
    expect(createProviderRuntime.mock.lastCall?.[0]).not.toHaveProperty("sessionStore")
  })

  it("reuses one session store concurrently for equivalent paths", async () => {
    const path = `.vitehub/provider-session-${crypto.randomUUID()}.sqlite`
    const calls = createSqliteProviderRuntimeSessionStore.mock.calls.length
    let started!: () => void
    let overlap!: () => void
    const firstStarted = new Promise<void>(resolve => { started = resolve })
    const secondStarted = new Promise<void>(resolve => { overlap = resolve })
    const runtimes = [
      runtime("thread-session-first", [event("turn.completed", "thread-session-first", { state: "completed" }, { turnId: "turn-1" })], {
        onStartSession: async () => { started() }, beforeEvent: () => secondStarted,
      }),
      runtime("thread-session-second", [event("turn.completed", "thread-session-second", { state: "completed" }, { turnId: "turn-1" })], {
        onStartSession: async () => { overlap() },
      }),
    ]
    // Start the second call after the first owns its mock runtime, while its turn is still active.
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const first = createProviderAgentAdapter({ provider: "codex", sessionStorePath: path }).generate(context("thread-session-first") as never)
    await firstStarted
    await Promise.all([
      first,
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      createProviderAgentAdapter({ provider: "codex", sessionStorePath: resolve(path) }).generate(context("thread-session-second") as never),
    ])

    expect(createSqliteProviderRuntimeSessionStore).toHaveBeenCalledTimes(calls + 1)
    expect(runtimes.every(value => value.close.mock.calls.length === 1)).toBe(true)
  })

  it("shares pending session store creation for equivalent paths", async () => {
    const path = `.vitehub/provider-session-${crypto.randomUUID()}.sqlite`
    const calls = createSqliteProviderRuntimeSessionStore.mock.calls.length
    const createStore = createSqliteProviderRuntimeSessionStore.getMockImplementation()!
    let notifyOpening!: () => void
    const opening = new Promise<void>(resolve => { notifyOpening = resolve })
    let releaseStore!: () => void
    const pendingStore = new Promise<void>(resolve => { releaseStore = resolve })
    createSqliteProviderRuntimeSessionStore.mockImplementationOnce(async (path) => {
      notifyOpening()
      await pendingStore
      return await createStore(path)
    })
    const runtimes = ["first", "second"].map(suffix => runtime(`thread-session-${suffix}`, [
      event("turn.completed", `thread-session-${suffix}`, { state: "completed" }, { turnId: "turn-1" }),
    ]))

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const first = createProviderAgentAdapter({ provider: "codex", sessionStorePath: path }).generate(context("thread-session-first") as never)
    await opening
    const second = createProviderAgentAdapter({
      provider: "codex",
      sessionStorePath: resolve(path),
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    }).generate(context("thread-session-second") as never)
    await vi.waitFor(() => expect(createSqliteProviderRuntimeSessionStore).toHaveBeenCalledTimes(calls + 1))
    releaseStore()
    await Promise.all([first, second])

    expect(createSqliteProviderRuntimeSessionStore).toHaveBeenCalledTimes(calls + 1)
    expect(runtimes.every(value => value.close.mock.calls.length === 1)).toBe(true)
  })

  it("retries session store creation after a failure", async () => {
    const path = `.vitehub/provider-session-${crypto.randomUUID()}.sqlite`
    const adapter = createProviderAgentAdapter({ provider: "codex", sessionStorePath: path })
    createSqliteProviderRuntimeSessionStore.mockRejectedValueOnce(new Error("session store unavailable"))

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(adapter.generate(context("thread-session-failed") as never)).rejects.toThrow("session store unavailable")
    runtime("thread-session-retried", [event("turn.completed", "thread-session-retried", { state: "completed" }, { turnId: "turn-1" })])
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context("thread-session-retried") as never)

    expect(createSqliteProviderRuntimeSessionStore.mock.calls.filter(([value]) => value === resolve(path))).toHaveLength(2)
  })

  it("cancels while a session store is opening", async () => {
    const path = `.vitehub/provider-session-${crypto.randomUUID()}.sqlite`
    const controller = new AbortController()
    let resolveStore!: (value: Awaited<ReturnType<typeof createSqliteProviderRuntimeSessionStore>>) => void
    createSqliteProviderRuntimeSessionStore.mockImplementationOnce(() => new Promise(resolve => resolveStore = resolve))
    const calls = createSqliteProviderRuntimeSessionStore.mock.calls.length
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = createProviderAgentAdapter({ provider: "codex", sessionStorePath: path }).generate(context("thread-session-cancelled", {
      input: { abortSignal: controller.signal, prompt: "hello" },
    }) as never)

    await vi.waitFor(() => expect(createSqliteProviderRuntimeSessionStore).toHaveBeenCalledTimes(calls + 1))
    controller.abort(new DOMException("cancelled", "AbortError"))
    await expect(result).rejects.toMatchObject({ name: "AbortError" })
    resolveStore({
      close: vi.fn(),
      delete: vi.fn(async () => undefined),
      get: vi.fn(async () => undefined),
      path: resolve(path),
      set: vi.fn(async () => undefined),
    })
  })

  it("rejects an empty session store path", async () => {
    await expect(createProviderAgentAdapter({
      provider: "codex",
      sessionStorePath: " ",
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    }).generate(context("thread-empty-session-store") as never)).rejects.toThrow("driver.sessionStorePath must be a non-empty string")
  })

  it("appends ViteHub reasoning flags to explicit Codex launch arguments", async () => {
    const threadId = "thread-provider-reasoning-settings"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])

    await createProviderAgentAdapter({
      model: "gpt-5.6-sol",
      provider: "codex",
      providerSettings: { launchArgs: "--enable responses_websockets_v2" },
      reasoningEffort: "high",
      // SAFETY: This test fixture intentionally constructs the exact provider invocation contract.
    }).generate(context(threadId) as never)

    expect(createProviderRuntime).toHaveBeenLastCalledWith(expect.objectContaining({
      settings: expect.objectContaining({
        launchArgs: '--enable responses_websockets_v2 -c "model_reasoning_effort=\\"high\\""',
      }),
    }))
  })

  it.each([false, true])("preserves auxiliary Codex environment and settings arguments (managed credentials: %s)", async (managed) => {
    const threadId = "thread-auxiliary-launch-arguments"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const environmentArgs = '--sandbox read-only -c model_reasoning_effort="low"'
    const settingsArgs = '--enable responses_websockets_v2 -c model_reasoning_effort="high"'
    await createProviderAgentAdapter({
      ...(managed ? { credentials: JSON.stringify({ OPENAI_API_KEY: "private" }) } : {}),
      env: { T3CODE_CODEX_LAUNCH_ARGS: environmentArgs },
      provider: "codex",
      providerSettings: { launchArgs: settingsArgs },
      // SAFETY: This fixture marks the provider invocation as an auxiliary title run.
    }).generate(markAuxiliaryMessageChannelInstructionContext(context(threadId)) as never)
    const runtimeOptions = createProviderRuntime.mock.lastCall![0]
    const expected = [settingsArgs, environmentArgs,
      ...(managed ? ['-c "cli_auth_credentials_store=\\"file\\""'] : []),
    ].join(" ")
    // The pinned runtime selects this environment value before settings.launchArgs.
    expect(runtimeOptions.environment?.T3CODE_CODEX_LAUNCH_ARGS).toBe(expected)
    expect(runtimeOptions.settings?.launchArgs).toBe(expected)
    if (managed) expect(runtimeOptions.settings?.homePath).toEqual(expect.any(String))
  })

  it("forces file credential storage after explicit Codex launch arguments", async () => {
    const threadId = "thread-provider-credential-settings"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])

    await createProviderAgentAdapter({
      credentials: JSON.stringify({ OPENAI_API_KEY: "private" }),
      provider: "codex",
      providerSettings: { launchArgs: '-c "cli_auth_credentials_store=\\"keyring\\""' },
      // SAFETY: This test fixture intentionally constructs the exact provider invocation contract.
    }).generate(context(threadId) as never)

    expect(createProviderRuntime).toHaveBeenLastCalledWith(expect.objectContaining({
      settings: expect.objectContaining({
        launchArgs: '-c "cli_auth_credentials_store=\\"keyring\\"" -c "cli_auth_credentials_store=\\"file\\""',
      }),
    }))
  })

  it("projects rotating Codex credentials into one protected profile Home", async () => {
    const profile = `provider-test-${crypto.randomUUID()}`
    let source = JSON.stringify({ OPENAI_API_KEY: "first" })
    const credentials = vi.fn((_context: unknown) => ({ unseal: () => source }))
    const adapter = createProviderAgentAdapter({
      credentialProfile: profile,
      credentials,
      provider: "codex",
      reasoningEffort: "high",
      reasoningSummary: "detailed",
    })
    for (const threadId of ["thread-credentials-first", "thread-credentials-preserved", "thread-credentials-rotated"]) {
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await adapter.generate(context(threadId) as never)
      if (threadId === "thread-credentials-first") {
        // SAFETY: The mocked provider runtime records the normalized Codex homePath setting.
        const homePath = (createProviderRuntime.mock.lastCall![0].settings as { homePath: string }).homePath
        await writeFile(`${homePath}/auth.json`, '{"refreshed":true}\n', { mode: 0o600 })
        await writeFile(`${homePath}/config.toml`, 'model = "gpt-5.6"\ncli_auth_credentials_store = "keyring"\n\n[projects."/workspace"]\ntrust_level = "trusted"\n', { mode: 0o600 })
      }
      if (threadId === "thread-credentials-preserved") {
        // SAFETY: The mocked provider runtime records the normalized Codex homePath setting.
        const homePath = (createProviderRuntime.mock.lastCall![0].settings as { homePath: string }).homePath
        await expect(readFile(`${homePath}/auth.json`, "utf8")).resolves.toBe('{"refreshed":true}\n')
        source = JSON.stringify({ OPENAI_API_KEY: "rotated" })
      }
    }

    const calls = createProviderRuntime.mock.calls.slice(-3)
    // SAFETY: These calls all come from the Codex adapter configured with credentials above.
    const homes = calls.map(call => (call[0].settings as { homePath: string }).homePath)
    expect(new Set(homes).size).toBe(1)
    expect(credentials).toHaveBeenCalledTimes(3)
    expect(credentials.mock.calls[0]?.[0]).toMatchObject({ abortSignal: undefined, invoker: { id: "invoker" } })
    await expect(readFile(`${homes[0]}/auth.json`, "utf8")).resolves.toBe('{"OPENAI_API_KEY":"rotated"}\n')
    await expect(readFile(`${homes[0]}/config.toml`, "utf8")).resolves.toBe('model = "gpt-5.6"\ncli_auth_credentials_store = "file"\n\n[projects."/workspace"]\ntrust_level = "trusted"\n')
    expect((await stat(homes[0])).mode & 0o777).toBe(0o700)
    expect((await stat(`${homes[0]}/auth.json`)).mode & 0o777).toBe(0o600)
    expect((await stat(`${homes[0]}/config.toml`)).mode & 0o777).toBe(0o600)
    expect(calls[0]?.[0]).toMatchObject({
      settings: {
        homePath: homes[0],
        launchArgs: '-c "model_reasoning_effort=\\"high\\"" -c "model_reasoning_summary=\\"detailed\\"" -c "cli_auth_credentials_store=\\"file\\""',
      },
    })
    expect(calls[0]?.[0].environment).not.toHaveProperty("OPENAI_API_KEY")
    await rm(homes[0], { force: true, recursive: true })
  })

  it("repairs a named profile after an interrupted credential rotation", async () => {
    const profile = `provider-interrupted-rotation-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    const credentials = JSON.stringify({ OPENAI_API_KEY: "original" })
    const adapter = createProviderAgentAdapter({ credentialProfile: profile, credentials, provider: "codex" })

    runtime("thread-interrupted-rotation-first", [event("turn.completed", "thread-interrupted-rotation-first", { state: "completed" }, { turnId: "turn-1" })])
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context("thread-interrupted-rotation-first") as never)
    await rm(join(homePath, ".vitehub-seed.sha256"))
    await writeFile(join(homePath, "auth.json"), '{"OPENAI_API_KEY":"partial-rotation"}\n', { mode: 0o600 })

    runtime("thread-interrupted-rotation-repair", [event("turn.completed", "thread-interrupted-rotation-repair", { state: "completed" }, { turnId: "turn-1" })])
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context("thread-interrupted-rotation-repair") as never)

    await expect(readFile(join(homePath, "auth.json"), "utf8")).resolves.toBe(`${credentials}\n`)
    await rm(homePath, { force: true, recursive: true })
  })

  it("repairs malformed persisted credentials when the external seed is unchanged", async () => {
    const profile = `provider-malformed-auth-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    const credentials = JSON.stringify({ OPENAI_API_KEY: "original" })
    const adapter = createProviderAgentAdapter({ credentialProfile: profile, credentials, provider: "codex" })

    try {
      runtime("thread-malformed-auth-first", [event("turn.completed", "thread-malformed-auth-first", { state: "completed" }, { turnId: "turn-1" })])
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await adapter.generate(context("thread-malformed-auth-first") as never)
      await writeFile(join(homePath, "auth.json"), "{", { mode: 0o600 })

      runtime("thread-malformed-auth-repair", [event("turn.completed", "thread-malformed-auth-repair", { state: "completed" }, { turnId: "turn-1" })])
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await adapter.generate(context("thread-malformed-auth-repair") as never)

      await expect(readFile(join(homePath, "auth.json"), "utf8")).resolves.toBe(`${credentials}\n`)
    }
    finally {
      await rm(homePath, { force: true, recursive: true })
    }
  })

  it("repairs oversized persisted credentials without reading them", async () => {
    const profile = `provider-oversized-auth-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    const credentials = JSON.stringify({ OPENAI_API_KEY: "original" })
    const adapter = createProviderAgentAdapter({ credentialProfile: profile, credentials, provider: "codex" })

    try {
      runtime("thread-oversized-auth-first", [event("turn.completed", "thread-oversized-auth-first", { state: "completed" }, { turnId: "turn-1" })])
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await adapter.generate(context("thread-oversized-auth-first") as never)
      await writeFile(join(homePath, "auth.json"), "a".repeat(1_048_577), { mode: 0o600 })

      runtime("thread-oversized-auth-repair", [event("turn.completed", "thread-oversized-auth-repair", { state: "completed" }, { turnId: "turn-1" })])
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await adapter.generate(context("thread-oversized-auth-repair") as never)

      await expect(readFile(join(homePath, "auth.json"), "utf8")).resolves.toBe(`${credentials}\n`)
    }
    finally {
      await rm(homePath, { force: true, recursive: true })
    }
  })

  it("removes abandoned credential writes when reopening a named profile", async () => {
    const profile = `provider-abandoned-write-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    const abandonedAuth = join(homePath, `.auth.json-${crypto.randomUUID()}.next`)
    const abandonedConfig = join(homePath, `.config.toml-${crypto.randomUUID()}.next`)
    const unrelatedFile = join(homePath, ".auth.json-manual.next")
    const adapter = createProviderAgentAdapter({
      credentialProfile: profile,
      credentials: JSON.stringify({ OPENAI_API_KEY: "profile" }),
      provider: "codex",
    })

    try {
      runtime("thread-abandoned-write-first", [event("turn.completed", "thread-abandoned-write-first", { state: "completed" }, { turnId: "turn-1" })])
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await adapter.generate(context("thread-abandoned-write-first") as never)
      await writeFile(abandonedAuth, '{"OPENAI_API_KEY":"old"}\n', { mode: 0o600 })
      await writeFile(abandonedConfig, 'cli_auth_credentials_store = "keyring"\n', { mode: 0o600 })
      await writeFile(unrelatedFile, "preserve\n", { mode: 0o600 })

      runtime("thread-abandoned-write-reopen", [event("turn.completed", "thread-abandoned-write-reopen", { state: "completed" }, { turnId: "turn-1" })])
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await adapter.generate(context("thread-abandoned-write-reopen") as never)

      await expect(access(abandonedAuth)).rejects.toThrow()
      await expect(access(abandonedConfig)).rejects.toThrow()
      await expect(readFile(unrelatedFile, "utf8")).resolves.toBe("preserve\n")
    }
    finally {
      await rm(homePath, { force: true, recursive: true })
    }
  })

  it("updates a credential-store setting after multiline TOML content", async () => {
    const profile = `provider-multiline-config-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    const config = `instructions = """
[this-is-string-content]
"""
cli_auth_credentials_store = "keyring"

[projects."/workspace"]
trust_level = "trusted"
`
    await mkdir(homePath, { recursive: true })
    await writeFile(join(homePath, "config.toml"), config, { mode: 0o600 })
    try {
      const threadId = "thread-multiline-profile-config"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
      await createProviderAgentAdapter({
        credentialProfile: profile,
        credentials: () => JSON.stringify({ OPENAI_API_KEY: "profile" }),
        provider: "codex",
        // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      }).generate(context(threadId) as never)

      await expect(readFile(join(homePath, "config.toml"), "utf8")).resolves.toBe(config.replace('"keyring"', '"file"'))
    }
    finally {
      await rm(homePath, { force: true, recursive: true })
    }
  })

  it("updates a credential-store setting after a multiline TOML array", async () => {
    const profile = `provider-multiline-array-config-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    const config = `models = [
  ["gpt-5.6"],
]
cli_auth_credentials_store = "keyring"
`
    await mkdir(homePath, { recursive: true })
    await writeFile(join(homePath, "config.toml"), config, { mode: 0o600 })
    try {
      const threadId = "thread-multiline-array-profile-config"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
      await createProviderAgentAdapter({
        credentialProfile: profile,
        credentials: () => JSON.stringify({ OPENAI_API_KEY: "profile" }),
        provider: "codex",
        // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      }).generate(context(threadId) as never)

      await expect(readFile(join(homePath, "config.toml"), "utf8")).resolves.toBe(config.replace('"keyring"', '"file"'))
    }
    finally {
      await rm(homePath, { recursive: true, force: true })
    }
  })

  it("does not rewrite a table-scoped credential-store setting after a multiline array", async () => {
    const profile = `provider-table-array-config-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    const config = `models = [
  "gpt-5.6",
]
[provider]
cli_auth_credentials_store = "keyring"
`
    await mkdir(homePath, { recursive: true })
    await writeFile(join(homePath, "config.toml"), config, { mode: 0o600 })
    try {
      const threadId = "thread-table-array-profile-config"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
      await createProviderAgentAdapter({
        credentialProfile: profile,
        credentials: JSON.stringify({ OPENAI_API_KEY: "profile" }),
        provider: "codex",
        // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      }).generate(context(threadId) as never)

      await expect(readFile(join(homePath, "config.toml"), "utf8")).resolves.toBe(`cli_auth_credentials_store = "file"
${config}`)
    }
    finally {
      await rm(homePath, { recursive: true, force: true })
    }
  })

  it("does not carry an array across a table after a quote-bearing multiline value", async () => {
    const profile = `provider-table-quoted-array-config-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    const config = `values = ["""value"""", ]
[provider]
cli_auth_credentials_store = "keyring"
`
    await mkdir(homePath, { recursive: true })
    await writeFile(join(homePath, "config.toml"), config, { mode: 0o600 })
    try {
      const threadId = "thread-table-quoted-array-profile-config"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
      await createProviderAgentAdapter({
        credentialProfile: profile,
        credentials: JSON.stringify({ OPENAI_API_KEY: "profile" }),
        provider: "codex",
        // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      }).generate(context(threadId) as never)

      await expect(readFile(join(homePath, "config.toml"), "utf8")).resolves.toBe(`cli_auth_credentials_store = "file"
${config}`)
    }
    finally {
      await rm(homePath, { recursive: true, force: true })
    }
  })

  it("ignores multiline delimiters in TOML comments", async () => {
    const profile = `provider-commented-multiline-config-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    const config = `# A documentation example may use """ here.
cli_auth_credentials_store = "keyring"
`
    await mkdir(homePath, { recursive: true })
    await writeFile(join(homePath, "config.toml"), config, { mode: 0o600 })
    try {
      const threadId = "thread-commented-multiline-profile-config"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
      await createProviderAgentAdapter({
        credentialProfile: profile,
        credentials: () => JSON.stringify({ OPENAI_API_KEY: "profile" }),
        provider: "codex",
        // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      }).generate(context(threadId) as never)

      await expect(readFile(join(homePath, "config.toml"), "utf8")).resolves.toBe(config.replace('"keyring"', '"file"'))
    }
    finally {
      await rm(homePath, { recursive: true, force: true })
    }
  })

  it("updates an escaped basic quoted credential-store key", async () => {
    const profile = `provider-escaped-config-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    const config = '"cli_auth_credentials_\\u0073tore" = "keyring"\nmodel = "gpt-5.6"\n'
    await mkdir(homePath, { recursive: true })
    await writeFile(join(homePath, "config.toml"), config, { mode: 0o600 })
    try {
      const threadId = "thread-escaped-profile-config"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
      await createProviderAgentAdapter({
        credentialProfile: profile,
        credentials: () => JSON.stringify({ OPENAI_API_KEY: "profile" }),
        provider: "codex",
        // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      }).generate(context(threadId) as never)

      await expect(readFile(join(homePath, "config.toml"), "utf8")).resolves.toBe('cli_auth_credentials_store = "file"\nmodel = "gpt-5.6"\n')
    }
    finally {
      await rm(homePath, { recursive: true, force: true })
    }
  })

  it("updates an eight-digit escaped basic quoted credential-store key", async () => {
    const profile = `provider-long-escaped-config-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    const config = '"cli_auth_credentials_\\U00000073tore" = "keyring"\nmodel = "gpt-5.6"\n'
    await mkdir(homePath, { recursive: true })
    await writeFile(join(homePath, "config.toml"), config, { mode: 0o600 })
    try {
      const threadId = "thread-long-escaped-profile-config"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
      await createProviderAgentAdapter({
        credentialProfile: profile,
        credentials: () => JSON.stringify({ OPENAI_API_KEY: "profile" }),
        provider: "codex",
        // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      }).generate(context(threadId) as never)

      await expect(readFile(join(homePath, "config.toml"), "utf8")).resolves.toBe('cli_auth_credentials_store = "file"\nmodel = "gpt-5.6"\n')
    }
    finally {
      await rm(homePath, { recursive: true, force: true })
    }
  })

  it("replaces a complete multiline credential-store assignment", async () => {
    const profile = `provider-multiline-value-config-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    const config = 'cli_auth_credentials_store = """key\\\n  ring"""\nmodel = "gpt-5.6"\n'
    await mkdir(homePath, { recursive: true })
    await writeFile(join(homePath, "config.toml"), config, { mode: 0o600 })
    try {
      const threadId = "thread-multiline-value-profile-config"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
      await createProviderAgentAdapter({
        credentialProfile: profile,
        credentials: () => JSON.stringify({ OPENAI_API_KEY: "profile" }),
        provider: "codex",
        // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      }).generate(context(threadId) as never)

      await expect(readFile(join(homePath, "config.toml"), "utf8")).resolves.toBe('cli_auth_credentials_store = "file"\nmodel = "gpt-5.6"\n')
    }
    finally {
      await rm(homePath, { recursive: true, force: true })
    }
  })

  it("rejects a symlinked named-profile config without changing its target", async () => {
    const profile = `provider-config-symlink-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    const externalRoot = await mkdtemp(join(tmpdir(), "vitehub-codex-config-target-"))
    const externalConfig = join(externalRoot, "config.toml")
    await mkdir(homePath, { recursive: true })
    await writeFile(externalConfig, 'cli_auth_credentials_store = "file"\n', { mode: 0o644 })
    await symlink(externalConfig, join(homePath, "config.toml"))

    try {
      await expect(createProviderAgentAdapter({
        credentialProfile: profile,
        credentials: () => JSON.stringify({ OPENAI_API_KEY: "profile" }),
        provider: "codex",
        // SAFETY: This fixture intentionally supplies the complete provider invocation contract.
      }).generate(context("thread-symlinked-profile-config") as never)).rejects.toThrow("profile config must not be a symbolic link")

      expect((await stat(externalConfig)).mode & 0o777).toBe(0o644)
      await expect(readFile(externalConfig, "utf8")).resolves.toBe('cli_auth_credentials_store = "file"\n')
    }
    finally {
      await rm(homePath, { force: true, recursive: true })
      await rm(externalRoot, { force: true, recursive: true })
    }
  })

  it.each([
    ["config", "config.toml", 'cli_auth_credentials_store = "file"\n'],
    ["auth", "auth.json", '{"OPENAI_API_KEY":"external"}\n'],
    ["seed", ".vitehub-seed.sha256", "external\n"],
  ])("rejects a hard-linked named-profile %s without changing its target", async (kind, name, contents) => {
    const profile = `provider-${kind}-hard-link-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    await mkdir(homePath, { recursive: true })
    const externalRoot = await mkdtemp(join(homePath, "..", `vitehub-codex-${kind}-target-`))
    const externalFile = join(externalRoot, name)
    await writeFile(externalFile, contents, { mode: 0o644 })
    await link(externalFile, join(homePath, name))

    try {
      await expect(createProviderAgentAdapter({
        credentialProfile: profile,
        credentials: () => JSON.stringify({ OPENAI_API_KEY: "profile" }),
        provider: "codex",
        // SAFETY: This fixture intentionally supplies the complete provider invocation contract.
      }).generate(context(`thread-hard-linked-profile-${kind}`) as never)).rejects.toThrow(`profile ${kind} must be a singly linked file`)

      expect((await stat(externalFile)).mode & 0o777).toBe(0o644)
      await expect(readFile(externalFile, "utf8")).resolves.toBe(contents)
    }
    finally {
      await rm(homePath, { force: true, recursive: true })
      await rm(externalRoot, { force: true, recursive: true })
    }
  })

  it("rejects an oversized named-profile seed before reading it", async () => {
    const profile = `provider-oversized-seed-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    await mkdir(homePath, { recursive: true })
    await writeFile(join(homePath, ".vitehub-seed.sha256"), "a".repeat(66), { mode: 0o600 })

    try {
      await expect(createProviderAgentAdapter({
        credentialProfile: profile,
        credentials: JSON.stringify({ OPENAI_API_KEY: "profile" }),
        provider: "codex",
        // SAFETY: This fixture intentionally supplies the complete provider invocation contract.
      }).generate(context("thread-oversized-profile-seed") as never)).rejects.toThrow("profile seed must not exceed 65 bytes")
    }
    finally {
      await rm(homePath, { force: true, recursive: true })
    }
  })

  it("rejects an oversized named-profile config before reading it", async () => {
    const profile = `provider-oversized-config-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    await mkdir(homePath, { recursive: true })
    await writeFile(join(homePath, "config.toml"), "a".repeat(1_048_577), { mode: 0o600 })

    try {
      await expect(createProviderAgentAdapter({
        credentialProfile: profile,
        credentials: JSON.stringify({ OPENAI_API_KEY: "profile" }),
        provider: "codex",
        // SAFETY: This fixture intentionally supplies the complete provider invocation contract.
      }).generate(context("thread-oversized-profile-config") as never)).rejects.toThrow("profile config must not exceed 1048576 bytes")
    }
    finally {
      await rm(homePath, { force: true, recursive: true })
    }
  })

  it("serializes a named Codex credential profile across Agent Drivers", async () => {
    const profile = `provider-shared-${crypto.randomUUID()}`
    const credentials = () => JSON.stringify({ tokens: { access_token: "shared" } })
    const primary = createProviderAgentAdapter({ credentialProfile: profile, credentials, provider: "codex", reasoningEffort: "high" })
    const auxiliary = createProviderAgentAdapter({ credentialProfile: profile, credentials, provider: "codex", reasoningEffort: "low" })
    const invocations = [[primary, "thread-profile-primary"], [auxiliary, "thread-profile-auxiliary"]] as const
    let releasePrimary!: () => void
    const primaryBlocked = new Promise<void>(resolve => releasePrimary = resolve)
    let primaryStarted!: () => void
    const primaryRunning = new Promise<void>(resolve => primaryStarted = resolve)
    const runtimeCalls = createProviderRuntime.mock.calls.length
    runtime(invocations[0][1], [event("turn.completed", invocations[0][1], { state: "completed" }, { turnId: "turn-1" })], {
      beforeEvent: async () => {
        primaryStarted()
        await primaryBlocked
      },
    })
    runtime(invocations[1][1], [event("turn.completed", invocations[1][1], { state: "completed" }, { turnId: "turn-1" })])
    // SAFETY: The test context supplies the complete provider invocation contract.
    const primaryInvocation = primary.generate(context(invocations[0][1]) as never)
    await primaryRunning
    // SAFETY: The test context supplies the complete provider invocation contract.
    const auxiliaryInvocation = auxiliary.generate(context(invocations[1][1]) as never)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(createProviderRuntime).toHaveBeenCalledTimes(runtimeCalls + 1)
    releasePrimary()
    await Promise.all([primaryInvocation, auxiliaryInvocation])

    const calls = createProviderRuntime.mock.calls.slice(-2)
    // SAFETY: Both calls come from Codex adapters configured with a named credential profile.
    const settings = calls.map(call => call[0].settings as { homePath: string, launchArgs: string })
    expect(new Set(settings.map(value => value.homePath)).size).toBe(1)
    expect(settings.map(value => value.launchArgs)).toEqual(expect.arrayContaining([
      expect.stringContaining('model_reasoning_effort=\\"high\\"'),
      expect.stringContaining('model_reasoning_effort=\\"low\\"'),
    ]))
    await rm(settings[0].homePath, { force: true, recursive: true })
  })

  it("isolates an auxiliary Codex Driver from its parent's named credential profile", async () => {
    const profile = `provider-auxiliary-${crypto.randomUUID()}`
    const credentials = () => JSON.stringify({ tokens: { access_token: "shared" } })
    const primary = createProviderAgentAdapter({ credentialProfile: profile, credentials, provider: "codex" })
    const auxiliary = createProviderAgentAdapter({ credentialProfile: profile, credentials, provider: "codex" })
    let releasePrimary!: () => void
    const primaryBlocked = new Promise<void>(resolve => releasePrimary = resolve)
    let primaryStarted!: () => void
    const primaryRunning = new Promise<void>(resolve => primaryStarted = resolve)
    const runtimeCalls = createProviderRuntime.mock.calls.length
    runtime("thread-profile-parent", [event("turn.completed", "thread-profile-parent", { state: "completed" }, { turnId: "turn-1" })], {
      beforeEvent: async () => {
        primaryStarted()
        await primaryBlocked
      },
    })
    runtime("thread-profile-parent", [event("turn.completed", "thread-profile-parent", { state: "completed" }, { turnId: "turn-1" })])

    const primaryContext = context("thread-profile-parent")
    // SAFETY: The test context supplies the complete provider invocation contract.
    const primaryInvocation = primary.generate(primaryContext as never)
    await primaryRunning
    const auxiliaryContext = markAuxiliaryMessageChannelInstructionContext(context("thread-profile-parent"))
    auxiliaryContext.context = primaryContext.context
    // SAFETY: The test context supplies the complete provider invocation contract.
    const auxiliaryInvocation = auxiliary.generate(auxiliaryContext as never)
    await vi.waitFor(() => expect(createProviderRuntime).toHaveBeenCalledTimes(runtimeCalls + 2))
    releasePrimary()
    await Promise.all([primaryInvocation, auxiliaryInvocation])

    const calls = createProviderRuntime.mock.calls.slice(-2)
    // SAFETY: Both calls come from Codex adapters configured from the same credential source.
    const settings = calls.map(call => call[0].settings as { homePath: string })
    expect(new Set(settings.map(value => value.homePath)).size).toBe(2)
    await rm(settings[0].homePath, { force: true, recursive: true })
  })

  it("preserves an auxiliary Codex Driver's non-conflicting named credential profile", async () => {
    const primaryProfile = `provider-primary-${crypto.randomUUID()}`
    const auxiliaryProfile = `provider-auxiliary-${crypto.randomUUID()}`
    const credentials = () => JSON.stringify({ tokens: { access_token: "shared" } })
    const primary = createProviderAgentAdapter({ credentialProfile: primaryProfile, credentials, provider: "codex" })
    const auxiliary = createProviderAgentAdapter({ credentialProfile: auxiliaryProfile, credentials, provider: "codex" })
    let releasePrimary!: () => void
    const primaryBlocked = new Promise<void>(resolve => releasePrimary = resolve)
    let primaryStarted!: () => void
    const primaryRunning = new Promise<void>(resolve => primaryStarted = resolve)
    const threadId = "thread-profile-non-conflicting-auxiliary"
    const runtimeCalls = createProviderRuntime.mock.calls.length
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      beforeEvent: async () => {
        primaryStarted()
        await primaryBlocked
      },
    })
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])

    const primaryContext = context(threadId)
    // SAFETY: The test context supplies the complete provider invocation contract.
    const primaryInvocation = primary.generate(primaryContext as never)
    await primaryRunning
    const auxiliaryContext = markAuxiliaryMessageChannelInstructionContext(context(threadId))
    auxiliaryContext.context = primaryContext.context
    // SAFETY: The test context supplies the complete provider invocation contract.
    const auxiliaryInvocation = auxiliary.generate(auxiliaryContext as never)
    await vi.waitFor(() => expect(createProviderRuntime).toHaveBeenCalledTimes(runtimeCalls + 2))
    releasePrimary()
    await Promise.all([primaryInvocation, auxiliaryInvocation])

    // SAFETY: The last call comes from the auxiliary Codex adapter configured above.
    const settings = createProviderRuntime.mock.calls.at(-1)?.[0].settings as { homePath: string }
    expect(settings.homePath).toBe(`${process.cwd()}/.vitehub/data/codex/${auxiliaryProfile}`)
    await rm(`${process.cwd()}/.vitehub/data/codex/${primaryProfile}`, { force: true, recursive: true })
    await rm(settings.homePath, { force: true, recursive: true })
  })

  it.each(["codex", "claude-code"] as const)("isolates an auxiliary ambient %s run from its parent's provider session", async (provider) => {
    const threadId = `thread-ambient-auxiliary-${provider}`
    const adapter = createProviderAgentAdapter({ provider })
    const seeded = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      turnResumeCursor: "seed-cursor",
    })
    // SAFETY: The test context supplies the complete provider invocation contract.
    await adapter.generate(context(threadId) as never)

    let releasePrimary!: () => void
    const primaryBlocked = new Promise<void>(resolve => releasePrimary = resolve)
    let primaryStarted!: () => void
    const primaryRunning = new Promise<void>(resolve => primaryStarted = resolve)
    const primary = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      beforeEvent: async () => {
        primaryStarted()
        await primaryBlocked
      },
      turnResumeCursor: "primary-cursor",
    })
    const auxiliary = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      turnResumeCursor: "auxiliary-cursor",
    })

    const primaryContext = context(threadId)
    // SAFETY: The test context supplies the complete provider invocation contract.
    const primaryInvocation = adapter.generate(primaryContext as never)
    await primaryRunning
    const auxiliaryContext = markAuxiliaryMessageChannelInstructionContext(context(threadId))
    auxiliaryContext.context = primaryContext.context
    // SAFETY: The test context supplies the complete provider invocation contract.
    const auxiliaryInvocation = adapter.generate(auxiliaryContext as never)
    await vi.waitFor(() => expect(auxiliary.startSession).toHaveBeenCalledOnce())
    releasePrimary()
    await Promise.all([primaryInvocation, auxiliaryInvocation])

    const resumed = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    // SAFETY: The test context supplies the complete provider invocation contract.
    await adapter.generate(context(threadId) as never)

    expect(seeded.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ resumeCursor: expect.anything() }))
    expect(primary.startSession).toHaveBeenCalledWith(expect.objectContaining({ resumeCursor: "seed-cursor" }))
    expect(auxiliary.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ resumeCursor: expect.anything() }))
    expect(resumed.startSession).toHaveBeenCalledWith(expect.objectContaining({ resumeCursor: "primary-cursor" }))
  })

  it("does not retain a named profile lock while credentials are resolving", async () => {
    const profile = `provider-resolver-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    const controller = new AbortController()
    let finishFirstResolution: ((credentials: string) => void) | undefined
    const credentials = vi.fn()
      .mockImplementationOnce(() => new Promise<string>(resolve => finishFirstResolution = resolve))
      .mockReturnValue(JSON.stringify({ tokens: { access_token: "shared" } }))
    const adapter = createProviderAgentAdapter({ credentialProfile: profile, credentials, provider: "codex" })
    const firstThreadId = "thread-profile-pending-resolver"
    // SAFETY: The test context supplies the complete provider invocation contract.
    const first = adapter.generate(context(firstThreadId, {
      input: { abortSignal: controller.signal, prompt: "hello" },
    }) as never)

    await vi.waitFor(() => expect(credentials).toHaveBeenCalledOnce())
    controller.abort(new DOMException("cancelled", "AbortError"))
    await expect(first).rejects.toMatchObject({ name: "AbortError" })

    const nextThreadId = "thread-profile-after-pending-resolver"
    runtime(nextThreadId, [event("turn.completed", nextThreadId, { state: "completed" }, { turnId: "turn-1" })])
    const runtimeCalls = createProviderRuntime.mock.calls.length
    // SAFETY: The test context supplies the complete provider invocation contract.
    const next = adapter.generate(context(nextThreadId) as never)
    try {
      await vi.waitFor(() => expect(createProviderRuntime).toHaveBeenCalledTimes(runtimeCalls + 1))
      await expect(next).resolves.toBeDefined()
      expect(credentials).toHaveBeenCalledTimes(2)
    }
    finally {
      finishFirstResolution?.(JSON.stringify({ tokens: { access_token: "shared" } }))
      await Promise.allSettled([next])
      await rm(homePath, { force: true, recursive: true })
    }
  })

  it("preserves named profile invocation order across credential resolution", async () => {
    const profile = `provider-ordered-resolver-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${profile}`
    let finishFirstResolution!: (credentials: string) => void
    const credentials = vi.fn()
      .mockImplementationOnce(() => new Promise<string>(resolve => finishFirstResolution = resolve))
      .mockReturnValueOnce(JSON.stringify({ tokens: { access_token: "new" } }))
    const adapter = createProviderAgentAdapter({ credentialProfile: profile, credentials, provider: "codex" })
    const firstThreadId = "thread-profile-ordered-resolver-first"
    const secondThreadId = "thread-profile-ordered-resolver-second"
    runtime(firstThreadId, [event("turn.completed", firstThreadId, { state: "completed" }, { turnId: "turn-1" })])
    runtime(secondThreadId, [event("turn.completed", secondThreadId, { state: "completed" }, { turnId: "turn-1" })])

    // SAFETY: The test contexts supply the complete provider invocation contract.
    const first = adapter.generate(context(firstThreadId) as never)
    await vi.waitFor(() => expect(credentials).toHaveBeenCalledOnce())
    // SAFETY: The test contexts supply the complete provider invocation contract.
    const second = adapter.generate(context(secondThreadId) as never)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(credentials).toHaveBeenCalledOnce()

    finishFirstResolution(JSON.stringify({ tokens: { access_token: "old" } }))
    await Promise.all([first, second])
    await expect(readFile(join(homePath, "auth.json"), "utf8")).resolves.toContain('"access_token":"new"')
    await rm(homePath, { force: true, recursive: true })
  })

  it("removes an invocation-private Codex credential Home after runtime cleanup", async () => {
    const threadId = "thread-private-credentials"
    let homePath: string | undefined
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      beforeEvent: async () => {
        // SAFETY: The mocked provider runtime records the normalized Codex homePath setting.
        homePath = (createProviderRuntime.mock.lastCall![0].settings as { homePath: string }).homePath
        await expect(readFile(`${homePath}/auth.json`, "utf8")).resolves.toBe('{"OPENAI_API_KEY":"private"}\n')
      },
    })

    const adapter = createProviderAgentAdapter({
      credentials: () => JSON.stringify({ OPENAI_API_KEY: "private" }),
      provider: "codex",
    })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId) as never)

    expect(homePath).toBeDefined()
    await expect(access(homePath!)).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("removes an invocation-private Codex credential Home after a failed turn", async () => {
    const threadId = "thread-private-credentials-failed"
    let homePath: string | undefined
    runtime(threadId, [event("turn.completed", threadId, { errorMessage: "provider failed", state: "failed" }, { turnId: "turn-1" })], {
      beforeEvent: async () => {
        // SAFETY: The mocked provider runtime records the normalized Codex homePath setting.
        homePath = (createProviderRuntime.mock.lastCall![0].settings as { homePath: string }).homePath
      },
    })

    await expect(createProviderAgentAdapter({
      credentials: () => JSON.stringify({ OPENAI_API_KEY: "private" }),
      provider: "codex",
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    }).generate(context(threadId) as never)).rejects.toThrow("provider failed")

    expect(homePath).toBeDefined()
    await expect(access(homePath!)).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("removes an invocation-private Codex credential Home after cancellation", async () => {
    const threadId = "thread-private-credentials-aborted"
    const controller = new AbortController()
    const deferredCleanup: Promise<unknown>[] = []
    let homePath: string | undefined
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      beforeEvent: async () => {
        // SAFETY: The mocked provider runtime records the normalized Codex homePath setting.
        homePath = (createProviderRuntime.mock.lastCall![0].settings as { homePath: string }).homePath
        controller.abort(new DOMException("cancelled", "AbortError"))
      },
    })

    const runContext = context(threadId, { input: { abortSignal: controller.signal, prompt: "hello" } })
    // SAFETY: This fixture replaces waitUntil with the same promise-accepting runtime contract.
    runContext.runtime.waitUntil = ((cleanup: Promise<unknown>) => {
      deferredCleanup.push(cleanup)
    }) as never
    await expect(createProviderAgentAdapter({
      credentials: () => JSON.stringify({ OPENAI_API_KEY: "private" }),
      provider: "codex",
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    }).generate(runContext as never)).rejects.toThrow("cancelled")

    expect(homePath).toBeDefined()
    await Promise.allSettled(deferredCleanup)
    await expect(access(homePath!)).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("gives a local invocation a private TMPDIR and removes it after the turn", async () => {
    const threadId = "thread-private-tmpdir"
    let environment: Record<string, string> | undefined
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      onStartSession: async () => {
        environment = createProviderRuntime.mock.lastCall?.[0].environment
        // A provider command leaves a fixture and a Node.js compile cache entry.
        await mkdir(join(environment!.TMPDIR!, "node-compile-cache"), { recursive: true })
        await writeFile(join(environment!.TMPDIR!, "node-compile-cache", "entry"), "cache")
      },
    })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)

    const temporary = environment?.TMPDIR
    expect(temporary?.startsWith(join(tmpdir(), "vitehub-provider-tmp-"))).toBe(true)
    expect(environment).toMatchObject({ TEMP: temporary, TMP: temporary })
    await expect(access(dirname(temporary!))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("removes the private TMPDIR after a failed turn", async () => {
    const threadId = "thread-private-tmpdir-failed"
    let temporary: string | undefined
    runtime(threadId, [event("turn.completed", threadId, { errorMessage: "provider failed", state: "failed" }, { turnId: "turn-1" })], {
      beforeEvent: async () => {
        temporary = createProviderRuntime.mock.lastCall?.[0].environment?.TMPDIR
      },
    })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(createProviderAgentAdapter({ provider: "claude-code" }).generate(context(threadId) as never)).rejects.toThrow("provider failed")

    expect(temporary).toBeDefined()
    await expect(access(dirname(temporary!))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("removes the private TMPDIR after cancellation", async () => {
    const threadId = "thread-private-tmpdir-aborted"
    const controller = new AbortController()
    const deferredCleanup: Promise<unknown>[] = []
    let temporary: string | undefined
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      beforeEvent: async () => {
        temporary = createProviderRuntime.mock.lastCall?.[0].environment?.TMPDIR
        controller.abort(new DOMException("cancelled", "AbortError"))
      },
    })
    const runContext = context(threadId, { input: { abortSignal: controller.signal, prompt: "hello" } })
    // SAFETY: This fixture replaces waitUntil with the same promise-accepting runtime contract.
    runContext.runtime.waitUntil = ((cleanup: Promise<unknown>) => {
      deferredCleanup.push(cleanup)
    }) as never

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(createProviderAgentAdapter({ provider: "codex" }).generate(runContext as never)).rejects.toThrow("cancelled")

    expect(temporary).toBeDefined()
    await Promise.allSettled(deferredCleanup)
    await expect(access(dirname(temporary!))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("keeps a TMPDIR that driver.env supplies", async () => {
    const threadId = "thread-configured-tmpdir"
    const configured = await mkdtemp(join(tmpdir(), "vitehub-configured-tmpdir-test-"))
    try {
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])

      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ env: { TMPDIR: configured }, provider: "codex" }).generate(context(threadId) as never)

      expect(createProviderRuntime.mock.lastCall?.[0].environment?.TMPDIR).toBe(configured)
      await expect(access(configured)).resolves.toBeUndefined()
    }
    finally {
      await rm(configured, { force: true, recursive: true })
    }
  })

  it("removes a private TMPDIR only after its owner process stops", async () => {
    const processNamespace = await readlink("/proc/self/ns/pid").catch(() => undefined)
    const stale = await mkdtemp(join(tmpdir(), "vitehub-provider-tmp-"))
    await writeFile(join(stale, ".vitehub-owner.json"), `${JSON.stringify({
      hostname: hostname(),
      pid: 2_147_483_647,
      processNamespace,
      startedAt: "stale process identity",
    })}\n`, { mode: 0o600 })
    await mkdir(join(stale, "tmp", "vitehub-fixture"), { recursive: true })
    // Without an owner record, ViteHub cannot prove that the root is unused.
    const unknown = await mkdtemp(join(tmpdir(), "vitehub-provider-tmp-"))
    try {
      const threadId = "thread-scavenge-private-tmpdir"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])

      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ provider: "claude-code" }).generate(context(threadId) as never)

      await vi.waitFor(async () => await expect(access(stale)).rejects.toMatchObject({ code: "ENOENT" }))
      await expect(access(unknown)).resolves.toBeUndefined()
    }
    finally {
      await rm(stale, { force: true, recursive: true })
      await rm(unknown, { force: true, recursive: true })
    }
  })

  it("scavenges an invocation-private credential root abandoned by a dead process", async () => {
    const staleRoot = await mkdtemp(join(tmpdir(), "vitehub-codex-process-"))
    const processNamespace = await readlink("/proc/self/ns/pid").catch(() => undefined)
    await writeFile(join(staleRoot, ".vitehub-owner.json"), `${JSON.stringify({
      hostname: hostname(),
      pid: 2_147_483_647,
      processNamespace,
      startedAt: "stale process identity",
    })}\n`, { mode: 0o600 })
    await mkdir(join(staleRoot, "home"), { mode: 0o700 })
    await writeFile(join(staleRoot, "home", "auth.json"), "secret", { mode: 0o600 })
    const threadId = "thread-scavenge-private-credentials"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ credentials: () => "{}", provider: "codex" }).generate(context(threadId) as never)

    await expect(access(staleRoot)).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("scavenges an abandoned credential root before using ambient Codex credentials", async () => {
    const staleRoot = await mkdtemp(join(tmpdir(), "vitehub-codex-process-"))
    const processNamespace = await readlink("/proc/self/ns/pid").catch(() => undefined)
    await writeFile(join(staleRoot, ".vitehub-owner.json"), `${JSON.stringify({
      hostname: hostname(),
      pid: 2_147_483_647,
      processNamespace,
      startedAt: "stale process identity",
    })}\n`, { mode: 0o600 })
    await mkdir(join(staleRoot, "home"), { mode: 0o700 })
    await writeFile(join(staleRoot, "home", "auth.json"), "secret", { mode: 0o600 })
    const threadId = "thread-scavenge-before-ambient-codex"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)

    await expect(access(staleRoot)).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("scavenges abandoned credentials before Workspace preparation fails", async () => {
    const staleRoot = await mkdtemp(join(tmpdir(), "vitehub-codex-process-"))
    const processNamespace = await readlink("/proc/self/ns/pid").catch(() => undefined)
    await writeFile(join(staleRoot, ".vitehub-owner.json"), `${JSON.stringify({
      hostname: hostname(),
      pid: 2_147_483_647,
      processNamespace,
      startedAt: "stale process identity",
    })}\n`, { mode: 0o600 })
    await mkdir(join(staleRoot, "home"), { mode: 0o700 })
    await writeFile(join(staleRoot, "home", "auth.json"), "secret", { mode: 0o600 })
    const runContext = context("thread-scavenge-before-workspace-failure", {
      workspace: {
        fs: {},
        startSession: vi.fn(async () => { throw new Error("workspace failed") }),
        tools: {},
      },
    })

    // SAFETY: The test context supplies the complete provider invocation contract.
    await expect(createProviderAgentAdapter({ provider: "codex" }).generate(runContext as never)).rejects.toThrow("workspace failed")
    await expect(access(staleRoot)).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("scavenges an invocation-private credential root after its PID is reused", async () => {
    const liveProcess = spawn(process.execPath, ["-e", "setInterval(() => {}, 1_000)"])
    const spawned = once(liveProcess, "spawn")
    const staleRoot = await mkdtemp(join(tmpdir(), "vitehub-codex-process-"))
    await spawned
    const processNamespace = await readlink("/proc/self/ns/pid").catch(() => undefined)
    await writeFile(join(staleRoot, ".vitehub-owner.json"), `${JSON.stringify({
      hostname: hostname(),
      pid: liveProcess.pid,
      processNamespace,
      startedAt: "reused process identity",
    })}\n`, { mode: 0o600 })
    await mkdir(join(staleRoot, "home"), { mode: 0o700 })
    await writeFile(join(staleRoot, "home", "auth.json"), "secret", { mode: 0o600 })
    try {
      const threadId = "thread-scavenge-reused-private-credentials-pid"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])

      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ credentials: () => "{}", provider: "codex" }).generate(context(threadId) as never)

      await expect(access(staleRoot)).rejects.toMatchObject({ code: "ENOENT" })
    }
    finally {
      liveProcess.kill()
      await once(liveProcess, "close")
      await rm(staleRoot, { force: true, recursive: true })
    }
  })

  it("preserves a live credential root when the scavenger locale differs", async () => {
    const startedAt = spawnSync("ps", ["-o", "lstart=", "-p", String(process.pid)], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C", LANG: "C" },
    }).stdout.trim()
    expect(startedAt).not.toBe("")
    const liveRoot = await mkdtemp(join(tmpdir(), "vitehub-codex-process-"))
    const processNamespace = await readlink("/proc/self/ns/pid").catch(() => undefined)
    await writeFile(join(liveRoot, ".vitehub-owner.json"), `${JSON.stringify({
      hostname: hostname(),
      pid: process.pid,
      processNamespace,
      startedAt,
    })}\n`, { mode: 0o600 })
    await mkdir(join(liveRoot, "home"), { mode: 0o700 })
    const previousLocale = process.env.LC_ALL
    process.env.LC_ALL = "fr_FR.UTF-8"
    try {
      const threadId = "thread-live-private-credentials-different-locale"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])

      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ credentials: () => "{}", provider: "codex" }).generate(context(threadId) as never)

      await expect(access(liveRoot)).resolves.toBeUndefined()
    }
    finally {
      if (previousLocale === undefined) delete process.env.LC_ALL
      else process.env.LC_ALL = previousLocale
      await rm(liveRoot, { force: true, recursive: true })
    }
  })

  it("preserves a credential root owned by another PID namespace", async () => {
    const processNamespace = await readlink("/proc/self/ns/pid").catch(() => undefined)
    if (processNamespace === undefined) return
    const liveRoot = await mkdtemp(join(tmpdir(), "vitehub-codex-process-"))
    await writeFile(join(liveRoot, ".vitehub-owner.json"), `${JSON.stringify({
      hostname: hostname(),
      pid: 2_147_483_647,
      processNamespace: `${processNamespace}-other`,
      startedAt: "foreign namespace process identity",
    })}\n`, { mode: 0o600 })
    await mkdir(join(liveRoot, "home"), { mode: 0o700 })
    try {
      const threadId = "thread-live-private-credentials-foreign-pid-namespace"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])

      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ credentials: () => "{}", provider: "codex" }).generate(context(threadId) as never)

      await expect(access(liveRoot)).resolves.toBeUndefined()
    }
    finally {
      await rm(liveRoot, { force: true, recursive: true })
    }
  })

  it("ignores an abandoned credential root with a linked owner file", async () => {
    const staleRoot = await mkdtemp(join(tmpdir(), "vitehub-codex-process-"))
    const ownerTarget = join(tmpdir(), `vitehub-codex-owner-${crypto.randomUUID()}.json`)
    await writeFile(ownerTarget, `${JSON.stringify({
      hostname: hostname(),
      pid: 2_147_483_647,
      startedAt: 1,
    })}\n`, { mode: 0o600 })
    await symlink(ownerTarget, join(staleRoot, ".vitehub-owner.json"))
    try {
      const threadId = "thread-linked-private-credential-owner"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])

      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ credentials: () => "{}", provider: "codex" }).generate(context(threadId) as never)

      await expect(access(staleRoot)).resolves.toBeUndefined()
    }
    finally {
      await rm(staleRoot, { force: true, recursive: true })
      await rm(ownerTarget, { force: true })
    }
  })

  it("ignores an abandoned credential root not owned by the current OS user", async () => {
    if (!process.getuid) return
    const staleRoot = await mkdtemp(join(tmpdir(), "vitehub-codex-process-"))
    await writeFile(join(staleRoot, ".vitehub-owner.json"), `${JSON.stringify({
      hostname: hostname(),
      pid: 2_147_483_647,
      startedAt: 1,
    })}\n`, { mode: 0o600 })
    const getuid = vi.spyOn(process, "getuid").mockReturnValue(process.getuid() + 1)
    try {
      const threadId = "thread-foreign-private-credentials"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ credentials: () => "{}", provider: "codex" }).generate(context(threadId) as never)

      await expect(access(staleRoot)).resolves.toBeUndefined()
    }
    finally {
      getuid.mockRestore()
      await rm(staleRoot, { force: true, recursive: true })
    }
  })

  it("fails closed before creating a named Codex Home for invalid credentials", async () => {
    const credentialProfile = `provider-invalid-${crypto.randomUUID()}`
    const homePath = `${process.cwd()}/.vitehub/data/codex/${credentialProfile}`
    const calls = createProviderRuntime.mock.calls.length

    await expect(createProviderAgentAdapter({
      credentialProfile,
      credentials: () => "not-json",
      provider: "codex",
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    }).generate(context("thread-invalid-credentials") as never)).rejects.toThrow("must be valid JSON")

    expect(createProviderRuntime).toHaveBeenCalledTimes(calls)
    await expect(access(homePath)).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("keeps the host Codex executable fallback when the package is absent", async () => {
    const threadId = "thread-host-codex"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    resolveInstalledProviderExecutable.mockReturnValueOnce(undefined)

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)

    expect(createProviderRuntime).toHaveBeenLastCalledWith(expect.not.objectContaining({ settings: expect.anything() }))
  })

  it.each([
    ["codex", "codex"],
    ["claude-code", "claude"],
  ] as const)("wraps the host %s executable fallback when the package is absent", async (provider, command) => {
    const threadId = `thread-host-${provider}-launch`
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    resolveInstalledProviderExecutable.mockReturnValueOnce(undefined)
    const launch = vi.fn(({ command: resolvedCommand }: { command: string }) => {
      expect(resolvedCommand).toBe(command)
      return { args: [resolvedCommand], command: "wrapper" }
    })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ launch, provider }).generate(context(threadId) as never)

    expect(launch).toHaveBeenCalledOnce()
    expect(createProviderRuntime.mock.lastCall?.[0].settings?.binaryPath).toEqual(expect.any(String))
  })

  it("uses the installed Claude SDK executable", async () => {
    const threadId = "thread-project-claude"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "claude-code" }).generate(context(threadId) as never)

    expect(createProviderRuntime).toHaveBeenLastCalledWith(expect.objectContaining({
      settings: { binaryPath: "/app/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude" },
    }))
  })

  it("does not request another provider event after the turn completes", async () => {
    const threadId = "thread-terminal-event"
    let requestedAfterTerminal = false
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      afterEvents: async () => {
        requestedAfterTerminal = true
      },
    })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)

    expect(requestedAfterTerminal).toBe(false)
  })

  it.each([
    ["Codex omitted", "codex", undefined, "approval-required"],
    ["Codex ask", "codex", "ask", "approval-required"],
    ["Codex allow edits", "codex", "allow-edits", "auto-accept-edits"],
    ["Codex unattended edits", "codex", "allow-edits-unattended", "auto-accept-edits"],
    ["Codex allow all", "codex", "allow-all", "full-access"],
    ["Claude Code omitted", "claude-code", undefined, "approval-required"],
    ["Claude Code ask", "claude-code", "ask", "approval-required"],
    ["Claude Code allow edits", "claude-code", "allow-edits", "auto-accept-edits"],
    ["Claude Code unattended edits", "claude-code", "allow-edits-unattended", "auto-accept-edits"],
    ["Claude Code allow all", "claude-code", "allow-all", "full-access"],
  ] as const)("maps %s to its provider runtime mode", async (_label, providerName, permissions, runtimeMode) => {
    const threadId = `thread-permissions-${providerName}-${permissions ?? "omitted"}`
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const providerOptions: { permissions?: typeof permissions, provider: typeof providerName } = { provider: providerName }
    if (permissions) providerOptions.permissions = permissions
    const adapter = createProviderAgentAdapter(providerOptions)

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId) as never)

    expect(provider.startSession).toHaveBeenCalledWith(expect.objectContaining({ runtimeMode, threadId }))
    const session = provider.startSession.mock.calls[0]?.[0]
    if (permissions === "allow-edits-unattended") expect(session).toHaveProperty("approvalPolicy", "never")
    else expect(session).not.toHaveProperty("approvalPolicy")
  })

  it("gives Codex edit sandboxes the network and package caches that driver.workspaceWrite grants", async () => {
    const home = await mkdtemp(join(tmpdir(), "vitehub-workspace-write-"))
    const store = join(home, "store")
    try {
      for (const [permissions, expected] of [["allow-edits-unattended", true], ["allow-edits", true], ["allow-all", false], ["ask", false]] as const) {
        const threadId = `thread-workspace-write-${permissions}`
        const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
        await createProviderAgentAdapter({
          provider: "codex",
          permissions,
          env: { HOME: home, npm_config_store_dir: store },
          workspaceWrite: { network: true, packageCaches: true },
          // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
        }).generate(context(threadId) as never)
        const session = provider.startSession.mock.calls[0]?.[0]
        if (!expected) {
          expect(session).not.toHaveProperty("sandboxPolicy")
          continue
        }
        expect(session).toHaveProperty("sandboxPolicy", {
          type: "workspaceWrite",
          networkAccess: true,
          writableRoots: [store, join(home, ".local/share/pnpm"), join(home, ".cache/pnpm"), join(home, ".cache/node/corepack"), join(home, ".npm")],
        })
        await expect(stat(join(home, ".cache/node/corepack"))).resolves.toMatchObject({})
      }
      const threadId = "thread-workspace-write-network-only"
      const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ provider: "codex", permissions: "allow-edits-unattended", workspaceWrite: { network: true } }).generate(context(threadId) as never)
      expect(provider.startSession.mock.calls[0]?.[0]).toHaveProperty("sandboxPolicy", { type: "workspaceWrite", networkAccess: true, writableRoots: [] })
    }
    finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it("preauthorizes only assigned host tools for unattended Codex edits", async () => {
    const threadId = "thread-unattended-host-tools";
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })]);
    // SAFETY: This fixture uses the same host tool contract as an Agent Capability.
    await createProviderAgentAdapter({ provider: "codex", permissions: "allow-edits-unattended" }).generate(context(threadId, {
      tools: { pushRepair: { inputSchema: { type: "object", properties: {} }, execute: async () => ({ pushed: true }) } },
    }) as never);
    const args = String(createProviderRuntime.mock.lastCall?.[0].settings?.launchArgs);
    expect(args).toMatch(/mcp_servers\.vitehub-invocation\.url="http:\/\/127\.0\.0\.1:\d+\/mcp"/);
    expect(args).toContain('mcp_servers.vitehub-invocation.tools={"pushRepair"={approval_mode="approve"}}');
    expect(args).toContain('mcp_servers.vitehub-invocation.bearer_token_env_var="VITEHUB_MCP_BEARER_TOKEN"');
    expect(args).not.toContain("mcp_servers.vitehub.");
    expect(args).toContain('shell_environment_policy.set.VITEHUB_MCP_BEARER_TOKEN=""');
    expect(args).not.toContain("shell_environment_policy.exclude=");
    expect(createProviderRuntime.mock.lastCall?.[0].environment?.VITEHUB_MCP_BEARER_TOKEN).toEqual(expect.any(String));
    expect(args).not.toContain("default_tools_approval_mode");
    expect(provider.startSession).toHaveBeenCalledWith(expect.objectContaining({ runtimeMode: "auto-accept-edits", approvalPolicy: "never", mcp: undefined }));
  });

  it("keeps provider session state for the lifetime of an Agent Definition", async () => {
    const agent = defineAgent({ driver: codexDriver(), runtime: false })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(agent.resolve(context("thread-definition") as never)).resolves.toBe(
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await agent.resolve(context("thread-definition") as never),
    )
  })

  it("maps normalized provider events and closes every runtime", async () => {
    const threadId = "thread-events"
    const provider = runtime(threadId, [
      event("session.started", threadId, { provider: "codex" }),
      event("content.delta", threadId, { delta: "old answer", streamKind: "assistant_text" }, { turnId: "old-turn" }),
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 90, outputTokens: 10 } }, { turnId: "old-turn" }),
      event("content.delta", threadId, { delta: "thinking", streamKind: "reasoning_text" }, { turnId: "turn-1" }),
      event("item.started", threadId, { data: { command: "pwd" }, itemType: "command_execution", title: "shell" }, { itemId: "tool-1", turnId: "turn-1" }),
      event("item.completed", threadId, { data: { stdout: "/tmp" }, itemType: "command_execution", status: "completed", title: "shell" }, { itemId: "tool-1", turnId: "turn-1" }),
      event("request.opened", threadId, { args: { command: "rm" }, detail: "Needs approval", requestType: "command" }, { requestId: "request-1", turnId: "turn-1" }),
      event("user-input.requested", threadId, { questions: [{ id: "scope" }] }, { requestId: "input-1", turnId: "turn-1" }),
      event("content.delta", threadId, { delta: "done", streamKind: "assistant_text" }, { turnId: "turn-1" }),
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 3, outputTokens: 2, totalProcessedTokens: 5 } }),
      event("turn.completed", threadId, { state: "completed", stopReason: "end_turn" }, { turnId: "turn-1" }),
    ])
    const adapter = createProviderAgentAdapter({ permissions: "ask", provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const events = await collect(await adapter.stream!(context(threadId) as never)) as Array<Record<string, unknown>>

    expect(events.map(item => item.type)).toEqual([
      "data-agent-event",
      "reasoning-delta",
      "tool-call",
      "tool-result",
      "approval-request",
      "data-agent-input",
      "text-delta",
      "usage",
      "finish",
    ])
    expect(events[1]).toEqual({ id: "reasoning_text:turn-1:0", text: "thinking", type: "reasoning-delta" })
    expect(events[6]).toMatchObject({ phase: "final", text: "done" })
    expect(events[7]).toMatchObject({ usageRecord: { usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } } })
    expect(provider.startSession).toHaveBeenCalledWith(expect.objectContaining({ runtimeMode: "approval-required", threadId }))
    expect(provider.close).toHaveBeenCalledOnce()
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const cwd = (createProviderRuntime.mock.calls.at(-1)![0] as { cwd: string }).cwd
    await expect(access(cwd)).rejects.toMatchObject({ code: "ENOENT" })
  })

  it.each([
    { inputTokens: 7, outputTokens: 5 },
    { lastInputTokens: 7, lastOutputTokens: 5 },
    { inputTokens: 0, outputTokens: 12 },
  ])("preserves a complete partition matching the cumulative total: %j", async (partition) => {
    const threadId = "thread-matching-usage"
    const usage = { ...partition, cachedInputTokens: 0, reasoningOutputTokens: 3, totalProcessedTokens: 12 }
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])

    const events = await collect(await createProviderAgentAdapter({ model: "gpt-6-astra", provider: "codex" }).stream!(context(threadId) as never)) as Array<Record<string, unknown>>
    expect(events.find(item => item.type === "usage")).toMatchObject({
      usageRecord: {
        model: "gpt-6-astra",
        provider: "codex",
        raw: usage,
        usage: {
          details: { cachedInputTokens: 0, reasoningOutputTokens: 3 },
          inputTokens: "inputTokens" in partition ? partition.inputTokens : partition.lastInputTokens,
          outputTokens: "outputTokens" in partition ? partition.outputTokens : partition.lastOutputTokens,
          totalTokens: 12,
        },
      },
    })
  })

  it.each([
    { inputTokens: 7 },
    { lastOutputTokens: 5 },
    {},
  ])("keeps unavailable response fields unknown alongside a cumulative total: %j", async (partition) => {
    const threadId = "thread-partial-cumulative-usage"
    const usage = { ...partition, totalProcessedTokens: 100 }
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])

    const events = await collect(await createProviderAgentAdapter({ provider: "codex" }).stream!(context(threadId) as never)) as Array<Record<string, unknown>>
    expect(events.find(item => item.type === "usage")).toMatchObject({
      type: "usage",
      usageRecord: {
        provider: "codex",
        calls: [{ provider: "codex", raw: usage }],
        raw: usage,
        usage: {
          details: {},
          inputTokens: undefined,
          outputTokens: undefined,
          totalTokens: 100,
        },
      },
    })
  })

  it.each([
    { inputTokens: 7, outputTokens: 5 },
    { lastInputTokens: 7, lastOutputTokens: 5 },
  ])("preserves latest-response partitions independently of the cumulative total: %j", async (partition) => {
    const threadId = "thread-cumulative-usage"
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: {
        ...partition,
        cachedInputTokens: 2,
        reasoningOutputTokens: 3,
        toolUses: 1,
        totalProcessedTokens: 100,
        usedTokens: 12,
      } }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])

    const events = await collect(await createProviderAgentAdapter({ model: "gpt-6-astra", provider: "codex" }).stream!(context(threadId) as never)) as Array<Record<string, unknown>>
    expect(events.find(item => item.type === "usage")).toEqual({
      type: "usage",
      usageRecord: {
        calls: [{
          model: "gpt-6-astra",
          provider: "codex",
          raw: { ...partition, cachedInputTokens: 2, reasoningOutputTokens: 3, toolUses: 1, totalProcessedTokens: 100, usedTokens: 12 },
          usage: {
            details: { cachedInputTokens: 2, reasoningOutputTokens: 3 },
            inputTokenDetails: { cacheReadTokens: 2 },
            inputTokens: 7,
            outputTokens: 5,
            totalTokens: 12,
          },
        }],
        model: "gpt-6-astra",
        provider: "codex",
        raw: { ...partition, cachedInputTokens: 2, reasoningOutputTokens: 3, toolUses: 1, totalProcessedTokens: 100, usedTokens: 12 },
        usage: {
          details: { cachedInputTokens: 2, reasoningOutputTokens: 3, toolUses: 1 },
          inputTokenDetails: { cacheReadTokens: 2 },
          inputTokens: 7,
          outputTokens: 5,
          totalTokens: 12,
        },
      },
    })
  })

  it("does not report a resumed thread cumulative total as invocation usage", async () => {
    const threadId = "thread-resumed-cumulative-usage"
    const adapter = createProviderAgentAdapter({ model: "gpt-6-astra", provider: "codex" })
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: { totalProcessedTokens: 12 } }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ], { turnResumeCursor: "cursor-1" })
    await collect(await adapter.stream!(context(threadId) as never))

    const raw = { totalProcessedTokens: 100 }
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: raw }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const events = await collect(await adapter.stream!(context(threadId) as never)) as Array<Record<string, unknown>>

    expect(events.find(item => item.type === "usage")).toMatchObject({
      usageRecord: {
        model: "gpt-6-astra",
        provider: "codex",
        raw,
        usage: { inputTokens: undefined, outputTokens: undefined, totalTokens: undefined },
      },
    })
  })

  it("uses the final current-turn usage update for an invocation", async () => {
    const threadId = "thread-final-usage-update"
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 4, outputTokens: 1, totalProcessedTokens: 40 } }),
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 5, outputTokens: 2, totalProcessedTokens: 47 } }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])

    const result = await createProviderAgentAdapter({ model: "gpt-6-astra", provider: "codex" }).generate(context(threadId) as never)
    if (!isRuntimeRecord(result)) throw new Error("Expected provider result")
    expect(result.usageRecord).toMatchObject({
      calls: [
        { usage: { inputTokens: 4, outputTokens: 1, totalTokens: 5 } },
        { usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 } },
      ],
      model: "gpt-6-astra",
      provider: "codex",
      raw: { inputTokens: 5, outputTokens: 2, totalProcessedTokens: 47 },
      usage: { inputTokens: 9, outputTokens: 3, totalTokens: 12 },
    })
  })

  it("ignores duplicate usage updates and counts a reset from its latest response", async () => {
    const threadId = "thread-usage-reset"
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 4, outputTokens: 1, totalProcessedTokens: 40 } }),
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 4, outputTokens: 1, totalProcessedTokens: 40 } }),
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 3, outputTokens: 2, totalProcessedTokens: 5 } }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])

    const result = await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)
    if (!isRuntimeRecord(result)) throw new Error("Expected provider result")
    expect(result.usageRecord).toMatchObject({
      raw: { inputTokens: 3, outputTokens: 2, totalProcessedTokens: 5 },
      usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 },
    })
  })

  it.each([
    { inputTokens: 4, outputTokens: 1 },
    { inputTokens: 5, outputTokens: 2 },
    { inputTokens: 4, outputTokens: 1, cachedInputTokens: 2 },
  ])("retains identity-free snapshots without claiming aggregate usage: %j", async (latest) => {
    const threadId = "thread-duplicate-no-total-usage"
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 4, outputTokens: 1 } }, { eventId: "notification-1" }),
      event("thread.token-usage.updated", threadId, { usage: latest }, { eventId: "notification-2" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const result = await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)
    if (!isRuntimeRecord(result)) throw new Error("Expected provider result")
    expect(result.usageRecord).toMatchObject({
      usage: { inputTokens: undefined, outputTokens: undefined, totalTokens: undefined },
      raw: latest,
      calls: [{ provider: "codex", raw: latest }],
    })
    if (!isRuntimeRecord(result.usageRecord) || !Array.isArray(result.usageRecord.calls) || !isRuntimeRecord(result.usageRecord.calls[0])) throw new Error("Expected provider usage calls")
    expect(result.usageRecord.calls).toHaveLength(1)
    expect(result.usageRecord.calls[0].usage).toBeUndefined()
  })

  it.each(["codex", "claude-code"] as const)("uses authoritative terminal turn usage from %s after itemless snapshots", async provider => {
    const threadId = `thread-terminal-usage-${provider}`
    const tokenUsage = { usageStatus: "complete", usageScope: "main_agent", hasSubagents: true, inputTokens: 9, cachedInputTokens: 3, cacheCreationTokens: 1, outputTokens: 3, reasoningTokens: 1 }
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 4, outputTokens: 1 } }),
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 5, outputTokens: 2 } }),
      event("turn.completed", threadId, { state: "completed", tokenUsage }, { turnId: "turn-1" }),
    ])
    const result = await createProviderAgentAdapter({ model: "test-model", provider }).generate(context(threadId) as never)
    if (!isRuntimeRecord(result)) throw new Error("Expected provider result")
    expect(result.usageRecord).toMatchObject({
      model: "test-model",
      provider,
      raw: tokenUsage,
      usage: {
        inputTokens: 9, outputTokens: 3, totalTokens: 12,
        inputTokenDetails: { cacheReadTokens: 3, cacheWriteTokens: 1 },
        outputTokenDetails: { reasoningTokens: 1 },
        details: { usageStatus: "complete", usageScope: "main_agent", hasSubagents: true },
      },
    })
  })

  it.each(["failed", "aborted"] as const)("emits partial terminal usage before a %s turn error", async terminal => {
    const threadId = `thread-terminal-partial-${terminal}`
    const tokenUsage = { usageStatus: "partial", usageScope: "main_agent", hasSubagents: false, inputTokens: 7, cachedInputTokens: 2, outputTokens: 3, reasoningTokens: 1 }
    runtime(threadId, [event(terminal === "failed" ? "turn.completed" : "turn.aborted", threadId,
      terminal === "failed" ? { state: "failed", errorMessage: "terminal failure", tokenUsage } : { reason: "terminal interruption", tokenUsage }, { turnId: "turn-1" })])
    const events: StreamEvent[] = []
    const read = async () => {
      // SAFETY: The provider adapter's stream returns normalized Agent stream events.
      const output = await createProviderAgentAdapter({ provider: "codex" }).stream!(context(threadId) as never) as AsyncIterable<StreamEvent>
      for await (const value of output) events.push(value)
    }
    await expect(read()).rejects.toThrow(/terminal failure|terminal interruption/)
    expect(events.find(value => value.type === "usage")).toMatchObject({ usageRecord: { raw: tokenUsage,
      usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10, details: { usageStatus: "partial", usageScope: "main_agent" } } } })
  })

  it("emits terminal usage before propagating external cancellation", async () => {
    const threadId = "thread-external-abort-usage"
    const controller = new AbortController()
    const failure = new Error("external cancellation")
    const tokenUsage = { usageStatus: "partial", usageScope: "main_agent", hasSubagents: false, inputTokens: 7, outputTokens: 3 }
    runtime(threadId, [event("turn.aborted", threadId, {
      get reason() { controller.abort(failure); return "cancelled" },
      tokenUsage,
    }, { turnId: "turn-1" })])
    const events: StreamEvent[] = []
    const read = async () => {
      // SAFETY: The provider adapter stream returns normalized Agent events.
      const output = await createProviderAgentAdapter({ provider: "codex" }).stream!(context(threadId, {
        input: { abortSignal: controller.signal, prompt: "hello" },
      }) as never) as AsyncIterable<StreamEvent>
      for await (const value of output) events.push(value)
    }
    await expect(read()).rejects.toBe(failure)
    expect(events.filter(value => value.type === "usage")).toMatchObject([
      { usageRecord: { usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 } } },
    ])
  })

  it("retains measured snapshots when terminal usage is unavailable", async () => {
    const threadId = "thread-terminal-unavailable"
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 4, outputTokens: 1, totalProcessedTokens: 5 } }),
      event("turn.completed", threadId, { state: "completed", tokenUsage: { usageStatus: "unavailable", usageScope: "main_agent", hasSubagents: false } }, { turnId: "turn-1" }),
    ])
    const result = await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)
    if (!isRuntimeRecord(result)) throw new Error("Expected provider result")
    expect(result.usageRecord).toMatchObject({ usage: { inputTokens: 4, outputTokens: 1, totalTokens: 5 } })
  })

  it("keeps accumulated usage unknown when a distinct response lacks its partition", async () => {
    const threadId = "thread-partial-usage-update"
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: { cachedInputTokens: 1, inputTokens: 4, outputTokens: 1, totalProcessedTokens: 40 } }),
      event("thread.token-usage.updated", threadId, { usage: { totalProcessedTokens: 47 } }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])

    const result = await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)
    if (!isRuntimeRecord(result)) throw new Error("Expected provider result")
    expect(result.usageRecord).toMatchObject({
      calls: [
        { usage: { inputTokens: 4, outputTokens: 1, totalTokens: 5 } },
        { raw: { totalProcessedTokens: 47 } },
      ],
      raw: { totalProcessedTokens: 47 },
      usage: { inputTokens: undefined, outputTokens: undefined, totalTokens: undefined },
    })
  })

  it("keeps optional token partitions unknown when any counted response omits them", async () => {
    const threadId = "thread-optional-usage-partitions"
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: { cachedInputTokens: 1, inputTokens: 4, outputTokens: 1, reasoningOutputTokens: 1, totalProcessedTokens: 40 } }),
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 5, outputTokens: 2, totalProcessedTokens: 47 } }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])

    const result = await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)
    if (!isRuntimeRecord(result) || !isRuntimeRecord(result.usageRecord) || !isRuntimeRecord(result.usageRecord.usage)) throw new Error("Expected provider usage")
    expect(result.usageRecord.usage).toMatchObject({ inputTokens: 9, outputTokens: 3, totalTokens: 12 })
    expect(result.usageRecord.usage).not.toHaveProperty("details.cachedInputTokens")
    expect(result.usageRecord.usage).not.toHaveProperty("details.reasoningOutputTokens")
    expect(result.usageRecord.usage).not.toHaveProperty("inputTokenDetails")
  })

  it("keeps reasoning summaries separate from following commentary", async () => {
    const threadId = "thread-commentary-boundary"
    runtime(threadId, [
      event("content.delta", threadId, { delta: "**Reading related facts**", streamKind: "reasoning_summary_text" }, { itemId: "reasoning-1", turnId: "turn-1" }),
      event("item.started", threadId, { data: { item: { phase: "commentary" } }, itemType: "assistant_message" }, { itemId: "message-1", turnId: "turn-1" }),
      event("content.delta", threadId, { delta: "I’m also applying the evidence skill.", streamKind: "assistant_text" }, { itemId: "message-1", turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])

    const events = await collect(await createProviderAgentAdapter({ provider: "codex" }).stream!(context(threadId) as never)) as StreamEvent[]
    expect(events.filter(event => event.type === "text-delta" || event.type === "reasoning-delta")).toEqual([
      { id: "reasoning_summary_text:reasoning-1:0", text: "**Reading related facts**", type: "reasoning-delta" },
      { id: "assistant_text:message-1:0", messageId: "message-1", phase: "commentary", text: "I’m also applying the evidence skill.", type: "text-delta" },
    ])
  })

  it("labels Codex reasoning text as reasoning, keeps it out of the result, and keeps other progress as commentary", async () => {
    const threadId = "thread-reasoning-phase"
    runtime(threadId, [
      event("content.delta", threadId, { delta: "**Previewing old output**", streamKind: "reasoning_text" }, { itemId: "rs-1", turnId: "turn-1" }),
      event("content.delta", threadId, { delta: "- Read the files", streamKind: "plan_text" }, { itemId: "plan-1", turnId: "turn-1" }),
      event("content.delta", threadId, { delta: "Done.", streamKind: "assistant_text" }, { itemId: "answer", turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const adapter = createProviderAgentAdapter({ provider: "codex" })

    const events = await collect(await adapter.stream!(context(threadId) as never)) as StreamEvent[]
    expect(events.filter(event => event.type === "text-delta" || event.type === "reasoning-delta")).toEqual([
      { id: "reasoning_text:rs-1:0", text: "**Previewing old output**", type: "reasoning-delta" },
      { id: "plan_text:plan-1:0", phase: "commentary", text: "- Read the files", type: "text-delta" },
      { id: "assistant_text:answer:0", messageId: "answer", phase: "final", text: "Done.", type: "text-delta" },
    ])

    runtime("thread-reasoning-result", [
      event("content.delta", "thread-reasoning-result", { delta: "**Previewing old output**", streamKind: "reasoning_summary_text" }, { itemId: "rs-1", turnId: "turn-1" }),
      event("content.delta", "thread-reasoning-result", { delta: "Done.", streamKind: "assistant_text" }, { itemId: "answer", turnId: "turn-1" }),
      event("turn.completed", "thread-reasoning-result", { state: "completed" }, { turnId: "turn-1" }),
    ])
    await expect(adapter.generate(context("thread-reasoning-result") as never)).resolves.toMatchObject({ text: "Done." })
  })

  it("preserves a shared message identity across final content segments", async () => {
    const threadId = "thread-final-segments"
    runtime(threadId, [
      event("content.delta", threadId, { contentIndex: 0, delta: "First. ", streamKind: "assistant_text" }, { itemId: "answer", turnId: "turn-1" }),
      event("content.delta", threadId, { contentIndex: 1, delta: "Second.", streamKind: "assistant_text" }, { itemId: "answer", turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const events = await collect(await createProviderAgentAdapter({ provider: "codex" }).stream!(context(threadId) as never)) as StreamEvent[]
    expect(events.filter(value => value.type === "text-delta")).toEqual([
      { id: "assistant_text:answer:0", messageId: "answer", phase: "final", text: "First. ", type: "text-delta" },
      { id: "assistant_text:answer:1", messageId: "answer", phase: "final", text: "Second.", type: "text-delta" },
    ])
    let finalText: { identity: string | undefined, text: string } = { identity: undefined, text: "" }
    for (const value of events) {
      if (value.type === "text-delta" && value.phase === "final") finalText = appendLatestFinalText(finalText.text, finalText.identity, value)
    }
    expect(finalText.text).toBe("First. Second.")
  })

  it("returns only the latest final message from generate", async () => {
    const threadId = "thread-final-messages"
    runtime(threadId, [
      event("content.delta", threadId, { contentIndex: 0, delta: "{\"disposition\":", streamKind: "assistant_text" }, { itemId: "draft", turnId: "turn-1" }),
      event("content.delta", threadId, { contentIndex: 1, delta: "\"park\"}", streamKind: "assistant_text" }, { itemId: "draft", turnId: "turn-1" }),
      event("content.delta", threadId, { contentIndex: 0, delta: "{\"disposition\":", streamKind: "assistant_text" }, { itemId: "answer", turnId: "turn-1" }),
      event("content.delta", threadId, { contentIndex: 1, delta: "\"merge\"}", streamKind: "assistant_text" }, { itemId: "answer", turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)).resolves.toMatchObject({ text: "{\"disposition\":\"merge\"}" })
  })

  it("keeps spawned sub-agent messages out of the final answer", async () => {
    const threadId = "thread-sub-agent-messages"
    // The runtime reports a spawned sub-agent under the parent turn. Its raw notification keeps the sub-agent turn.
    const delta = (itemId: string, turnId: string, text: string) => event("content.delta", threadId, { delta: text, streamKind: "assistant_text" }, {
      itemId,
      raw: { method: "item/agentMessage/delta", payload: { delta: text, itemId, threadId: turnId === "turn-1" ? "provider-root" : "provider-child", turnId }, source: "codex.app-server.notification" },
      turnId: "turn-1",
    })
    const events = [
      delta("child-answer", "child-turn", "{\"disposition\":"),
      delta("answer", "turn-1", "{\"disposition\":"),
      delta("child-answer", "child-turn", "\"park\"}"),
      delta("answer", "turn-1", "\"merge\"}"),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ]
    runtime(threadId, events)
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)).resolves.toMatchObject({ text: "{\"disposition\":\"merge\"}" })
    runtime(threadId, events)
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const streamed = await collect(await createProviderAgentAdapter({ provider: "codex" }).stream!(context(threadId) as never)) as StreamEvent[]
    expect(streamed.filter(value => value.type === "text-delta").map(value => value.phase)).toEqual(["commentary", "final", "commentary", "final"])
  })

  it("keeps assistant item phases separate and forgets completed items", async () => {
    const threadId = "thread-message-phases"
    runtime(threadId, [
      event("item.started", threadId, { data: { item: { phase: "commentary" } }, itemType: "assistant_message" }, { itemId: "comment" }),
      event("item.started", threadId, { data: { phase: "final_answer" }, itemType: "assistant_message" }, { itemId: "answer" }),
      event("content.delta", threadId, { delta: "Checking.", streamKind: "assistant_text" }, { itemId: "comment" }),
      event("content.delta", threadId, { delta: "Found it.", streamKind: "assistant_text" }, { itemId: "answer" }),
      event("content.delta", threadId, { delta: "One more check.", streamKind: "assistant_text" }, { itemId: "comment" }),
      event("item.completed", threadId, { itemType: "assistant_message", status: "completed" }, { itemId: "comment" }),
      event("item.started", threadId, { itemType: "assistant_message" }, { itemId: "comment" }),
      event("content.delta", threadId, { delta: "Reused item.", streamKind: "assistant_text" }, { itemId: "comment" }),
      event("content.delta", threadId, { delta: "No item.", streamKind: "assistant_text" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    const events = await collect(await adapter.stream!(context(threadId) as never)) as StreamEvent[]
    expect(events.filter(value => value.type === "text-delta")).toEqual([
      { id: "assistant_text:comment:0", messageId: "comment", phase: "commentary", text: "Checking.", type: "text-delta" },
      { id: "assistant_text:answer:0", messageId: "answer", phase: "final", text: "Found it.", type: "text-delta" },
      { id: "assistant_text:comment:0", messageId: "comment", phase: "commentary", text: "One more check.", type: "text-delta" },
      { id: "assistant_text:comment:0", messageId: "comment", phase: "final", text: "Reused item.", type: "text-delta" },
      { id: "assistant_text:provider:0", messageId: "provider", phase: "final", text: "No item.", type: "text-delta" },
    ])
  })

  it.each([undefined, 0, 120])("omits absent provider latency and preserves duration %s", async (durationMs) => {
    const threadId = "thread-optional-latency"
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 3, outputTokens: 2, ...(durationMs === undefined ? {} : { durationMs }) } }, { itemId: "response-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    const events = await collect(await adapter.stream!(context(threadId) as never)) as StreamEvent[]
    const usage = events.find(value => value.type === "usage")
    expect(usage).toBeDefined()
    expect(usage).toMatchObject({ usageRecord: { usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } } })
    if (usage?.type !== "usage") throw new Error("Expected provider usage")
    if (durationMs !== undefined) expect(usage.usageRecord.latency).toEqual({ durationMs })
    expect(Object.hasOwn(usage.usageRecord, "latency")).toBe(durationMs !== undefined)
  })

  it("preserves Capability action annotations from provider-native tool items", async () => {
    const threadId = "thread-actions"
    runtime(threadId, [
      event("item.started", threadId, { data: { item: { tool: "repository_host_write" } }, itemType: "mcp_tool_call" }, { itemId: "action-1", turnId: "turn-1" }),
      event("item.completed", threadId, { data: { item: { tool: "repository_host_write" } }, itemType: "mcp_tool_call", status: "completed" }, { itemId: "action-1", turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const adapter = createProviderAgentAdapter({ provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const events = await collect(await adapter.stream!(context(threadId, {
      tools: {
        repository_host_write: {
          activity: { kind: "action", name: "repository-host.write" },
          execute: vi.fn(),
          name: "repository_host_write",
          title: "Updated repository",
        },
      },
    }) as never)) as Array<Record<string, unknown>>

    expect(events.slice(0, 2)).toEqual([
      expect.objectContaining({ activity: { kind: "action", name: "repository-host.write" }, name: "repository_host_write", title: "Updated repository", type: "tool-call" }),
      expect.objectContaining({ activity: { kind: "action", name: "repository-host.write" }, name: "repository_host_write", title: "Updated repository", type: "tool-result" }),
    ])
  })

  it.each([
    ["codex", undefined],
    ["codex", "MCP tool call"],
    ["codex", " "],
    ["codex", "Provider search"],
    ["claude-code", undefined],
    ["claude-code", "MCP tool call"],
    ["claude-code", " "],
    ["claude-code", "Provider search"],
  ] as const)("applies tool titles to %s generate traces with provider title %s", async (provider, title) => {
    const threadId = "thread-generate-tool-title"
    runtime(threadId, [
      event("item.started", threadId, { data: { toolName: "search" }, itemType: "mcp_tool_call", title }, { itemId: "tool-1", turnId: "turn-1" }),
      event("item.completed", threadId, { data: { toolName: "search" }, itemType: "mcp_tool_call", status: "completed" }, { itemId: "tool-1", turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const traceLog = createTraceEventLog({ content: "content" })
    const runContext = context(threadId, {
      tools: { search: { execute: vi.fn(), name: "search", title: "Searched records" } },
    })
    const adapter = createProviderAgentAdapter({ provider })
    await Reflect.apply(adapter.generate, adapter, [{
      ...runContext,
      runtime: { ...runContext.runtime, traceLog },
    }])

    expect(traceLog.entries().filter(observation => observation.name.startsWith("agent.tool.")).map(observation => ({
      name: observation.name,
      title: observation.attributes?.["tool.title"],
    }))).toEqual([
      { name: "agent.tool.start", title: title === "Provider search" ? title : "Searched records" },
      { name: "agent.tool.finish", title: title === "Provider search" ? title : "Searched records" },
    ])
  })

  it("preserves MCP tool identity, duration, and failures in invocation traces", async () => {
    const threadId = "thread-mcp-trace"
    const runId = "run-mcp-trace"
    runtime(threadId, [
      event("item.started", threadId, {
        data: { item: { arguments: { query: "purchase orders" }, server: "airtable", tool: "search_records", type: "mcpToolCall" } },
        itemType: "mcp_tool_call",
        title: "airtable · search_records",
      }, { itemId: "mcp-1", turnId: "turn-1" }),
      event("item.started", threadId, {
        data: { item: { arguments: { query: "purchase orders" }, server: "airtable", tool: "search_records", type: "mcpToolCall" } },
        itemType: "mcp_tool_call",
      }, { itemId: "mcp-1", turnId: "turn-1" }),
      event("item.completed", threadId, {
        data: { item: { durationMs: 42, result: { content: [{ text: "12 records", type: "text" }] }, server: "airtable", status: "completed", tool: "search_records", type: "mcpToolCall" } },
        itemType: "mcp_tool_call",
        status: "completed",
      }, { itemId: "mcp-1", turnId: "turn-1" }),
      event("item.started", threadId, {
        data: { item: { arguments: { query: "errors" }, server: "posthog", tool: "query", type: "mcpToolCall" } },
        itemType: "mcp_tool_call",
        title: "posthog · query",
      }, { itemId: "mcp-2", turnId: "turn-1" }),
      event("item.completed", threadId, {
        data: { item: { durationMs: 17, error: { message: "Access denied" }, server: "posthog", status: "failed", tool: "query", type: "mcpToolCall" } },
        itemType: "mcp_tool_call",
        status: "completed",
        title: "posthog · query",
      }, { itemId: "mcp-2", turnId: "turn-1" }),
      event("item.started", threadId, {
        data: { item: { arguments: { table: "orders" }, server: "airtable", tool: "list_records", type: "mcpToolCall" } },
        itemType: "mcp_tool_call",
        title: " ",
      }, { itemId: "mcp-3", turnId: "turn-1" }),
      event("item.completed", threadId, {
        data: { item: { durationMs: 9, result: { content: "2 records" }, server: "airtable", status: "completed", tool: "list_records", type: "mcpToolCall" } },
        itemType: "mcp_tool_call",
        status: "completed",
        title: " ",
      }, { itemId: "mcp-3", turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const invocations = defineAgentInvocations({
      content: "content",
      store: createMemoryAgentInvocationStore(),
    })
    const agent = defineAgent({ driver: codexDriver(), invocations, runtime: false })

    await runAgentWithContext(agent, {
      memo: <T>(_key: string, create: () => T) => create(),
      run: { runId, threadId },
      runtime: "vite",
      waitUntil: vi.fn(),
    }, { prompt: "inspect MCP calls" })

    const observations = (await invocations.getByRunId(runId))?.observations ?? []
    expect(observations.filter(observation => observation.name.startsWith("agent.tool"))).toEqual([
      expect.objectContaining({
        attributes: expect.objectContaining({
          "tool.input": { query: "purchase orders" },
          "tool.name": "search_records",
          "tool.title": "airtable · search_records",
        }),
        name: "agent.tool.start",
      }),
      expect.objectContaining({
        attributes: expect.objectContaining({
          "tool.input": { query: "purchase orders" },
          "tool.name": "search_records",
        }),
        name: "agent.tool.start",
      }),
      expect.objectContaining({
        attributes: expect.objectContaining({
          "tool.durationMs": 42,
          "tool.name": "search_records",
        }),
        name: "agent.tool.finish",
      }),
      expect.objectContaining({
        attributes: expect.objectContaining({
          "tool.input": { query: "errors" },
          "tool.name": "query",
          "tool.title": "posthog · query",
        }),
        name: "agent.tool.start",
      }),
      expect.objectContaining({
        attributes: expect.objectContaining({
          "tool.durationMs": 17,
          "tool.error": "Access denied",
          "tool.name": "query",
          "tool.title": "posthog · query",
        }),
        name: "agent.tool.error",
        type: "error",
      }),
      expect.objectContaining({
        attributes: expect.objectContaining({
          "tool.input": { table: "orders" },
          "tool.name": "list_records",
        }),
        name: "agent.tool.start",
      }),
      expect.objectContaining({
        attributes: expect.objectContaining({
          "tool.durationMs": 9,
          "tool.name": "list_records",
        }),
        name: "agent.tool.finish",
      }),
    ])
    const firstToolObservations = observations.filter(observation => observation.attributes?.["tool.id"] === "mcp-1")
    expect(firstToolObservations).toHaveLength(3)
    expect(firstToolObservations[0]?.attributes).toHaveProperty("tool.title", "airtable · search_records")
    expect(firstToolObservations.slice(1).every(observation => observation.attributes?.["tool.title"] === "airtable · search_records")).toBe(true)
    expect(observations.filter(observation => observation.attributes?.["tool.id"] === "mcp-3").every(observation => !("tool.title" in (observation.attributes ?? {})))).toBe(true)
    expect(observations.find(observation => observation.name === "agent.tool.error")?.attributes).not.toHaveProperty("tool.output")
  })

  it("preserves MCP titles through streamed provider output", async () => {
    const threadId = "thread-streamed-mcp-title"
    runtime(threadId, [
      event("item.started", threadId, {
        data: { item: { arguments: { query: "purchase orders" }, tool: "search_records", type: "mcpToolCall" } },
        itemType: "mcp_tool_call",
        title: "airtable · search_records",
      }, { itemId: "mcp-1", turnId: "turn-1" }),
      event("item.completed", threadId, {
        data: { item: { result: { content: "12 records" }, status: "completed", tool: "search_records", type: "mcpToolCall" } },
        itemType: "mcp_tool_call",
        status: "completed",
        title: "airtable · search_records",
      }, { itemId: "mcp-1", turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const events = await collect(await createProviderAgentAdapter({ provider: "codex" }).stream!(context(threadId) as never))

    expect(events.slice(0, 2)).toEqual([
      expect.objectContaining({ title: "airtable · search_records", type: "tool-call" }),
      expect.objectContaining({ title: "airtable · search_records", type: "tool-result" }),
    ])
  })

  it("preserves Claude MCP tool inputs and results without a generic title", async () => {
    const threadId = "thread-claude-mcp-trace"
    runtime(threadId, [
      event("item.started", threadId, {
        data: { input: { query: "purchase orders" }, toolName: "mcp__airtable__search_records" },
        itemType: "mcp_tool_call",
        title: "MCP tool call",
      }, { itemId: "mcp-1", turnId: "turn-1" }),
      event("item.completed", threadId, {
        data: { input: { query: "purchase orders" }, result: { content: "12 records" }, toolName: "mcp__airtable__search_records" },
        itemType: "mcp_tool_call",
        status: "completed",
        title: "MCP tool call",
      }, { itemId: "mcp-1", turnId: "turn-1" }),
      event("item.started", threadId, {
        data: { input: { query: "denied" }, toolName: "mcp__airtable__search_records" },
        itemType: "mcp_tool_call",
        title: "MCP tool call",
      }, { itemId: "mcp-2", turnId: "turn-1" }),
      event("item.completed", threadId, {
        data: {
          input: { query: "denied" },
          result: { content: [{ text: "Access denied", type: "text" }], is_error: true, type: "tool_result" },
          toolName: "mcp__airtable__search_records",
        },
        detail: "mcp__airtable__search_records: {\"query\":\"denied\"}",
        itemType: "mcp_tool_call",
        status: "failed",
        title: "MCP tool call",
      }, { itemId: "mcp-2", turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const events = await collect(await createProviderAgentAdapter({ provider: "claude-code" }).stream!(context(threadId) as never)) as Array<Record<string, unknown>>

    expect(events.slice(0, 2)).toEqual([
      expect.objectContaining({ input: { query: "purchase orders" }, name: "mcp__airtable__search_records", type: "tool-call" }),
      expect.objectContaining({ name: "mcp__airtable__search_records", output: { content: "12 records" }, type: "tool-result" }),
    ])
    expect(events.slice(2, 4)).toEqual([
      expect.objectContaining({ input: { query: "denied" }, type: "tool-call" }),
      expect.objectContaining({ error: "Access denied", type: "tool-result" }),
    ])
    expect(events.slice(0, 4).every(event => !("title" in event))).toBe(true)
  })

  it("traces provider-native activity during generated runs", async () => {
    const threadId = "thread-generate-trace"
    runtime(threadId, [
      event("content.delta", threadId, { delta: "Inspecting ", streamKind: "reasoning_text" }, { turnId: "turn-1" }),
      event("content.delta", threadId, { delta: "files", streamKind: "reasoning_text" }, { turnId: "turn-1" }),
      event("turn.plan.updated", threadId, { explanation: "Inspect first", plan: [{ status: "inProgress", step: "Read files" }] }, { turnId: "turn-1" }),
      event("item.started", threadId, { data: { command: "git status" }, itemType: "command_execution", title: "Shell" }, { itemId: "tool-1", turnId: "turn-1" }),
      event("content.delta", threadId, { delta: "working\r", streamKind: "command_output" }, { itemId: "tool-1", turnId: "turn-1" }),
      event("content.delta", threadId, { delta: "\u001B[2Kdone\n", streamKind: "command_output" }, { itemId: "tool-1", turnId: "turn-1" }),
      event("tool.progress", threadId, { summary: "Checking status", toolName: "Shell", toolUseId: "tool-1" }, { turnId: "turn-1" }),
      event("item.completed", threadId, { data: { output: "clean" }, itemType: "command_execution", status: "completed", title: "Shell" }, { itemId: "tool-1", turnId: "turn-1" }),
      event("turn.diff.updated", threadId, { unifiedDiff: "diff --git a/a b/a" }, { turnId: "turn-1" }),
      event("content.delta", threadId, { delta: "Done", streamKind: "assistant_text" }, { turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const traceLog = createTraceEventLog({ content: "content" })
    const runContext = context(threadId, {
      tools: {
        search: {
          description: "Search indexed records.",
          execute: () => [],
          inputSchema: { properties: { query: { type: "string" } }, required: ["query"], type: "object" },
          name: "search",
        },
      },
    })
    await setAgentTelemetryConfiguration(runContext.context, { driver: { kind: "provider" }, runtime: { name: "vite" } })
    const initialFingerprint = getAgentTelemetryConfiguration(runContext.context)?.value.fingerprint
    const adapter = createProviderAgentAdapter({ instructions: "System instructions", provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate({ ...runContext, runtime: { ...runContext.runtime, traceLog } } as never)

    expect(traceLog.entries().map(entry => entry.name)).toEqual([
      "agent.message.delta",
      "agent.plan.updated",
      "agent.tool.start",
      "agent.tool.output",
      "agent.tool.progress",
      "agent.tool.finish",
      "agent.change.updated",
      "agent.message.delta",
      "agent.stream.finish",
    ])
    expect(traceLog.entries()[0]?.attributes).toMatchObject({ "message.content": "Inspecting files", "message.phase": "reasoning" })
    expect(traceLog.entries().find(entry => entry.name === "agent.tool.output")?.attributes).toMatchObject({
      "step.id": "tool-1",
      "tool.id": "tool-1",
      "tool.output": "working\r\u001B[2Kdone\n",
      "vitehub.activity.body": "working\r\u001B[2Kdone\n",
      "vitehub.activity.kind": "tool",
    })
    expect(traceLog.entries().find(entry => entry.name === "agent.tool.progress")?.attributes?.["tool.output"]).toBe("Checking status")
    expect(getAgentTelemetryConfiguration(runContext.context)?.value).toMatchObject({
      driver: { kind: "provider", provider: "codex" },
      fingerprint: expect.stringMatching(/^sha256_[a-f0-9]{64}$/),
      instructions: ["System instructions"],
      tools: [{
        description: "Search indexed records.",
        inputSchema: { properties: { query: { type: "string" } }, required: ["query"], type: "object" },
        name: "search",
      }],
    })
    expect(getAgentTelemetryConfiguration(runContext.context)?.value.fingerprint).not.toBe(initialFingerprint)
  })

  it.each([[false, true], [true, true], [false, false], [true, false]])("completes a raw-only Codex response without losing earlier unknown partitions: %s, cumulative: %s", async (earlierUnknown, cumulative) => {
    const threadId = "thread-raw-enriched-usage"
    const partition = { inputTokens: 5, outputTokens: 2, cachedInputTokens: 1, reasoningOutputTokens: 1, ...(cumulative ? { totalProcessedTokens: 47 } : {}) }
    runtime(threadId, [
      ...(earlierUnknown ? [event("thread.token-usage.updated", threadId, { usage: { totalProcessedTokens: 40 } })] : []),
      event("thread.token-usage.updated", threadId, { usage: cumulative ? { totalProcessedTokens: 47 } : {} }, { itemId: "response-1" }),
      event("thread.token-usage.updated", threadId, { usage: partition }, { itemId: "response-1" }),
      event("thread.token-usage.updated", threadId, { usage: partition }, { itemId: "response-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    // SAFETY: This fixture constructs the provider invocation contract.
    const result = await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)
    if (!isRuntimeRecord(result) || !isRuntimeRecord(result.usageRecord) || !Array.isArray(result.usageRecord.calls) || !result.usageRecord.calls.every(isRuntimeRecord) || !isRuntimeRecord(result.usageRecord.usage)) throw new Error("Expected provider usage record")
    expect(result.usageRecord?.calls).toHaveLength(earlierUnknown ? 2 : 1)
    expect(result.usageRecord?.calls?.at(-1)).toMatchObject({
      raw: partition,
      usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7, details: { cachedInputTokens: 1, reasoningOutputTokens: 1 } },
    })
    if (earlierUnknown) {
      expect(result.usageRecord?.calls?.[0]?.usage).toBeUndefined()
      expect(result.usageRecord?.usage?.totalTokens).toBeUndefined()
    }
    else {
      expect(result.usageRecord?.usage).toMatchObject({ inputTokens: 5, outputTokens: 2, totalTokens: 7 })
    }
  })

  it.each([{}, { totalProcessedTokens: 47 }])("completes an itemless raw snapshot: %j", async (rawUsage) => {
    const threadId = "thread-itemless-raw-completion"
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: rawUsage }),
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 5, outputTokens: 2, totalProcessedTokens: 47 } }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const result = await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)
    if (!isRuntimeRecord(result) || !isRuntimeRecord(result.usageRecord) || !Array.isArray(result.usageRecord.calls) || !result.usageRecord.calls.every(isRuntimeRecord) || !isRuntimeRecord(result.usageRecord.usage)) throw new Error("Expected provider usage record")
    expect(result.usageRecord?.calls).toHaveLength(1)
    expect(result.usageRecord?.usage).toMatchObject({ inputTokens: 5, outputTokens: 2, totalTokens: 7 })
  })

  it("keeps a raw itemless call unknown when the cumulative total changes", async () => {
    const threadId = "thread-distinct-raw-usage"
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: { totalProcessedTokens: 40 } }),
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 5, outputTokens: 2, totalProcessedTokens: 47 } }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const result = await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)
    if (!isRuntimeRecord(result) || !isRuntimeRecord(result.usageRecord) || !Array.isArray(result.usageRecord.calls) || !result.usageRecord.calls.every(isRuntimeRecord) || !isRuntimeRecord(result.usageRecord.usage)) throw new Error("Expected provider usage record")
    expect(result.usageRecord.calls).toHaveLength(2)
    expect(result.usageRecord.calls[0]?.usage).toBeUndefined()
    expect(result.usageRecord.usage.totalTokens).toBeUndefined()
  })

  it.each([undefined, "response-2"])("keeps unmatched raw-only usage unknown: %s", async (laterIdentity) => {
    const threadId = "thread-unmatched-usage"
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: { totalProcessedTokens: 47 } }, { itemId: "response-1" }),
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 5, outputTokens: 2, totalProcessedTokens: 47 } }, laterIdentity ? { itemId: laterIdentity } : {}),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    // SAFETY: This fixture constructs the provider invocation contract.
    const result = await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)
    if (!isRuntimeRecord(result) || !isRuntimeRecord(result.usageRecord) || !Array.isArray(result.usageRecord.calls) || !result.usageRecord.calls.every(isRuntimeRecord) || !isRuntimeRecord(result.usageRecord.usage)) throw new Error("Expected provider usage record")
    expect(result.usageRecord?.calls?.[0]?.usage).toBeUndefined()
    expect(result.usageRecord?.usage?.inputTokens).toBeUndefined()
    expect(result.usageRecord?.usage?.totalTokens).toBeUndefined()
  })

  it.each(["itemId"] as const)("replaces progressive Codex snapshots for one %s", async (identityKey) => {
    const threadId = "thread-progressive-usage"
    const identity = { [identityKey]: "response-1" }
    const corrected = { inputTokens: 5, outputTokens: 2, totalProcessedTokens: 47 }
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 4, outputTokens: 1, totalProcessedTokens: 45 } }, identity),
      event("thread.token-usage.updated", threadId, { usage: corrected }, identity),
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 3, outputTokens: 1, totalProcessedTokens: 51 } }, { [identityKey]: "response-2" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    // SAFETY: This fixture constructs the provider invocation contract.
    const result = await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)
    if (!isRuntimeRecord(result) || !isRuntimeRecord(result.usageRecord) || !Array.isArray(result.usageRecord.calls) || !result.usageRecord.calls.every(isRuntimeRecord) || !isRuntimeRecord(result.usageRecord.usage)) throw new Error("Expected provider usage record")
    expect(result.usageRecord?.calls).toHaveLength(2)
    expect(result.usageRecord?.calls?.[0]).toMatchObject({ raw: corrected, usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 } })
    expect(result.usageRecord?.usage).toMatchObject({ inputTokens: 8, outputTokens: 3, totalTokens: 11 })
  })

  it.each([undefined, "response-1"])("replaces corrected same-total Codex partitions: %s", async (itemId) => {
    const threadId = "thread-corrected-partition"
    const identity = itemId ? { itemId } : {}
    const corrected = { inputTokens: 5, outputTokens: 1, totalProcessedTokens: 46 }
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: { inputTokens: 4, outputTokens: 2, totalProcessedTokens: 46 } }, identity),
      event("thread.token-usage.updated", threadId, { usage: corrected }, identity),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    // SAFETY: This fixture constructs the provider invocation contract.
    const result = await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)
    if (!isRuntimeRecord(result) || !isRuntimeRecord(result.usageRecord) || !Array.isArray(result.usageRecord.calls) || !result.usageRecord.calls.every(isRuntimeRecord) || !isRuntimeRecord(result.usageRecord.usage)) throw new Error("Expected provider usage record")
    expect(result.usageRecord?.calls).toHaveLength(1)
    expect(result.usageRecord?.calls?.[0]).toMatchObject({ raw: corrected, usage: { inputTokens: 5, outputTokens: 1, totalTokens: 6 } })
    expect(result.usageRecord?.usage).toMatchObject({ inputTokens: 5, outputTokens: 1, totalTokens: 6 })
  })

  it("merges enriched and corrected same-total Codex usage snapshots", async () => {
    const threadId = "thread-enriched-usage"
    const partition = { inputTokens: 4, outputTokens: 2, totalProcessedTokens: 40 }
    runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: partition }),
      event("thread.token-usage.updated", threadId, { usage: { ...partition, cachedInputTokens: 1, reasoningOutputTokens: 1 } }),
      event("thread.token-usage.updated", threadId, { usage: { ...partition, cachedInputTokens: 3, reasoningOutputTokens: 2 } }),
      event("thread.token-usage.updated", threadId, { usage: partition }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    // SAFETY: This fixture constructs the provider invocation contract.
    const result = await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)
    if (!isRuntimeRecord(result) || !isRuntimeRecord(result.usageRecord) || !Array.isArray(result.usageRecord.calls) || !result.usageRecord.calls.every(isRuntimeRecord) || !isRuntimeRecord(result.usageRecord.usage)) throw new Error("Expected provider usage record")
    expect(result.usageRecord).toMatchObject({
      calls: [{ usage: { inputTokenDetails: { cacheReadTokens: 3 }, details: { cachedInputTokens: 3, reasoningOutputTokens: 2 } } }],
      usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6, inputTokenDetails: { cacheReadTokens: 3 }, details: { cachedInputTokens: 3, reasoningOutputTokens: 2 } },
    })
    expect(result.usageRecord?.calls).toHaveLength(1)
  })

  it("does not replace primary telemetry configuration during an auxiliary provider run", async () => {
    const threadId = "thread-auxiliary-configuration"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const runContext = context(threadId)
    await setAgentTelemetryConfiguration(runContext.context, {
      capabilities: [{ id: "support" }],
      driver: { kind: "provider", model: { id: "gpt-5.6-sol", provider: "codex" }, provider: "codex" },
      runtime: { name: "vite" },
      tools: [{ name: "support_search" }],
    })
    const primary = getAgentTelemetryConfiguration(runContext.context)?.value

    await createProviderAgentAdapter({
      instructions: "Generate a short title.",
      model: "gpt-5.6-luna",
      provider: "codex",
    }).generate(markAuxiliaryMessageChannelInstructionContext(runContext) as never)

    expect(getAgentTelemetryConfiguration(runContext.context)?.value).toEqual(primary)
  })

  it("persists provider-native activity through a complete Agent invocation", async () => {
    const threadId = "thread-provider-invocation-trace"
    const runId = "run-provider-invocation-trace"
    runtime(threadId, [
      event("content.delta", threadId, { delta: "Inspecting", streamKind: "reasoning_text" }, { turnId: "turn-1" }),
      event("item.started", threadId, { data: { command: "git status" }, itemType: "command_execution", title: "Shell" }, { itemId: "tool-1", turnId: "turn-1" }),
      event("item.completed", threadId, { data: { output: "clean" }, itemType: "command_execution", status: "completed", title: "Shell" }, { itemId: "tool-1", turnId: "turn-1" }),
      event("content.delta", threadId, { delta: "Done", streamKind: "assistant_text" }, { turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const invocations = defineAgentInvocations({
      content: "content",
      store: createMemoryAgentInvocationStore(),
    })
    const agent = defineAgent({
      driver: codexDriver(),
      invocations,
      runtime: false,
    })

    await runAgentWithContext(agent, {
      memo: <T>(_key: string, create: () => T) => create(),
      run: { runId, threadId },
      runtime: "vite",
      waitUntil: vi.fn(),
    }, { prompt: "hello" })

    const invocation = await invocations.getByRunId(runId)
    expect(invocation?.observations.map(observation => observation.name)).toEqual(expect.arrayContaining([
      "agent.message.delta",
      "agent.tool.start",
      "agent.tool.finish",
      "agent.message.delta",
      "agent.stream.finish",
    ]))
  })

  it("attributes provider tool activity from resolved Capability contributions", async () => {
    const threadId = "thread-provider-capability-trace"
    runtime(threadId, [
      event("item.started", threadId, {
        data: { input: { query: "orders" }, toolName: "mcp__airtable__search_records" },
        itemType: "mcp_tool_call",
        title: "MCP tool call",
      }, { itemId: "mcp-1", turnId: "turn-1" }),
      event("item.completed", threadId, {
        data: { input: { query: "orders" }, result: { content: "12 records" }, toolName: "mcp__airtable__search_records" },
        itemType: "mcp_tool_call",
        status: "completed",
        title: "MCP tool call",
      }, { itemId: "mcp-1", turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const traceLog = createTraceEventLog({ content: "content" })
    const runContext = context(threadId, {
      driverContributions: [
        { capabilityId: "mcp", kind: "Capability tools", names: ["mcp__airtable__search_records"] },
        { capabilityId: "unused", kind: "Capability tools", names: ["unused_tool"] },
      ],
    })

    const adapter = createProviderAgentAdapter({ provider: "claude-code" })
    await Reflect.apply(adapter.generate, adapter, [{
      ...runContext,
      runtime: { ...runContext.runtime, traceLog },
    }])

    expect(traceLog.entries().filter(observation => observation.name.startsWith("agent.tool.")).map(observation => ({
      capabilityId: observation.attributes?.["capability.id"],
      name: observation.name,
    }))).toEqual([
      { capabilityId: "mcp", name: "agent.tool.start" },
      { capabilityId: "mcp", name: "agent.tool.finish" },
    ])
    expect(JSON.stringify(traceLog.entries())).not.toContain('"capability.id":"unused"')
  })

  it.each([
    {
      events: (threadId: string) => [
        event("item.started", threadId, { data: { command: "pnpm test" }, itemType: "command_execution", title: "Shell" }, { itemId: "tool-1", turnId: "turn-1" }),
        event("content.delta", threadId, { delta: "failed output\n", streamKind: "command_output" }, { itemId: "tool-1", turnId: "turn-1" }),
        event("item.completed", threadId, { detail: "Command failed", itemType: "command_execution", status: "failed", title: "Shell" }, { itemId: "tool-1", turnId: "turn-1" }),
        event("turn.completed", threadId, { errorMessage: "Command failed", state: "failed" }, { turnId: "turn-1" }),
      ],
      name: "failed",
    },
    {
      events: (threadId: string) => [
        event("item.started", threadId, { data: { command: "pnpm test --watch" }, itemType: "command_execution", title: "Shell" }, { itemId: "tool-1", turnId: "turn-1" }),
        event("content.delta", threadId, { delta: "watch output\n", streamKind: "command_output" }, { itemId: "tool-1", turnId: "turn-1" }),
        event("turn.aborted", threadId, { reason: "cancelled" }, { turnId: "turn-1" }),
      ],
      name: "aborted",
    },
  ])("keeps command output correlated when a Provider turn is $name", async ({ events }) => {
    const threadId = `thread-command-${crypto.randomUUID()}`
    runtime(threadId, events(threadId))
    const traceLog = createTraceEventLog({ content: "content" })
    const runContext = context(threadId)

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(createProviderAgentAdapter({ provider: "codex" }).generate({
      ...runContext,
      runtime: { ...runContext.runtime, traceLog },
    } as never)).rejects.toThrow()

    const tool = traceEventsToOpenTelemetrySpans(traceLog.entries(), { content: "content" })
      .find(span => span.attributes?.["vitehub.step.id"] === "tool-1")
    expect(tool).toMatchObject({
      attributes: { "gen_ai.tool.call.id": "tool-1", "tool.id": "tool-1" },
      status: { code: "ERROR" },
    })
    expect(tool?.events?.map(item => item.name)).toContain("agent.tool.output")
  })

  it("preserves failed and cancelled Provider task outcomes in traces", async () => {
    const threadId = "thread-task-outcomes"
    runtime(threadId, [
      event("task.completed", threadId, { status: "failed", summary: "subagent failed", taskId: "task-1" }, { turnId: "turn-1" }),
      event("task.completed", threadId, { status: "stopped", taskId: "task-2" }, { turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const traceLog = createTraceEventLog({ content: "content" })
    const runContext = context(threadId)

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "codex" }).generate({
      ...runContext,
      runtime: { ...runContext.runtime, traceLog },
    } as never)

    expect(traceLog.entries()).toMatchObject([
      {
        attributes: { "error.message": "subagent failed", "task.status": "failed" },
        name: "agent.task.failed",
        type: "error",
      },
      {
        attributes: { "task.status": "stopped" },
        name: "agent.task.cancelled",
        type: "run",
      },
      { name: "agent.stream.finish" },
    ])
  })

  it("continues a thread with the previous provider cursor", async () => {
    const threadId = "thread-resume"
    const first = runtime(threadId, [
      event("content.delta", threadId, { delta: "one", streamKind: "assistant_text" }, { turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ], { resumeCursor: "session-1", turnResumeCursor: "turn-1-cursor" })
    const second = runtime(threadId, [
      event("content.delta", threadId, { delta: "two", streamKind: "assistant_text" }, { turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const adapter = createProviderAgentAdapter({ model: "gpt-5.6-codex", provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(adapter.generate(context(threadId) as never)).resolves.toMatchObject({ text: "one" })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(adapter.generate(context(threadId, { input: { prompt: "continue" }, prompt: "continue" }) as never)).resolves.toMatchObject({ text: "two" })

    expect(first.sendTurn).toHaveBeenCalledWith(expect.objectContaining({ input: "hello", threadId }))
    expect(second.startSession).toHaveBeenCalledWith(expect.objectContaining({ model: "gpt-5.6-codex", resumeCursor: "turn-1-cursor", threadId }))
  })

  it("rejects bundled Skills before starting Gemini", async () => {
    const launch = vi.fn(() => ({ command: "gemini" }))
    const agent = agentWithSkills(defineAgent({ driver: geminiDriver({ launch, permissions: "allow-all" }) }), { review: "Review changes." })
    const invocation = context("thread-gemini-skills")
    invocation.context.set(colocatedAgentSkillsContextKey, Reflect.get(agent, colocatedAgentSkillsSymbol))
    const adapter = createProviderAgentAdapter({ launch, permissions: "allow-all", provider: "gemini" })
    await expect(adapter.generate(invocation as never)).rejects.toThrow("cannot load Agent-owned Skills")
    expect(launch).not.toHaveBeenCalled()
  })

  it.each([
    { provider: "gemini", homeEnv: "GEMINI_CLI_HOME", skillRoot: ".gemini/skills", model: "gemini-3.8-flash-high" },
    { provider: "kimi", homeEnv: "KIMI_CODE_HOME", skillRoot: "skills", model: "kimi-k3" },
  ] as const)("gives $provider the Agent's Skills in its private gateway Home", async ({ provider, homeEnv, skillRoot, model }) => {
    const threadId = `thread-${provider}-gateway-skills`
    const apiKey = "private-gateway-key"
    const userHome = await mkdtemp(join(tmpdir(), `vitehub-${provider}-user-home-`))
    await mkdir(join(userHome, skillRoot, "user-skill"), { recursive: true })
    await writeFile(join(userHome, skillRoot, "user-skill/SKILL.md"), "# User skill\n")
    await writeFile(join(userHome, "oauth_creds.json"), "{\"token\":\"user-token\"}")
    const previousHome = process.env[homeEnv]
    process.env[homeEnv] = userHome
    let home = ""
    let homeFiles: Record<string, string> = {}
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession() {
        home = createProviderRuntime.mock.lastCall?.[0].environment?.[homeEnv] ?? ""
        const entries = await readdir(home, { recursive: true, withFileTypes: true })
        homeFiles = Object.fromEntries(await Promise.all(entries.filter(entry => entry.isFile()).map(async entry => {
          const path = join(entry.parentPath, entry.name)
          return [path.slice(home.length + 1), await readFile(path, "utf8")] as const
        })))
      },
    })
    const agent = agentWithSkills(defineAgent({ driver: { model } }), {
      review: { "SKILL.md": "---\nname: review\ndescription: Review changes.\n---\n# Review\n", "references/checklist.md": "- tests\n" },
    })
    const invocation = context(threadId)
    invocation.context.set(colocatedAgentSkillsContextKey, Reflect.get(agent, colocatedAgentSkillsSymbol))
    try {
      const adapter = createProviderAgentAdapter({ gateway: cliproxy({ url: "https://proxy.example", apiKey }), model, permissions: "allow-all", provider })
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await adapter.generate(invocation as never)
    }
    finally {
      if (previousHome === undefined) delete process.env[homeEnv]
      else process.env[homeEnv] = previousHome
      await rm(userHome, { force: true, recursive: true })
    }
    expect(home).not.toBe("")
    expect(home).not.toBe(userHome)
    expect(homeFiles[`${skillRoot}/review/SKILL.md`]).toContain("# Review")
    expect(homeFiles[`${skillRoot}/review/references/checklist.md`]).toBe("- tests\n")
    expect(Object.keys(homeFiles).filter(path => path.includes("user-skill") || path.includes("oauth_creds"))).toEqual([])
    expect(Object.values(homeFiles).join("\n")).not.toContain(apiKey)
    await expect(access(home)).rejects.toMatchObject({ code: "ENOENT" })
  })

  it.each(["pi", "gemini", "kimi"] as const)("replays a %s gateway thread after disposing its gateway home", async (provider) => {
    const threadId = `thread-${provider}-gateway`
    runtime(threadId, [
      event("content.delta", threadId, { delta: "one", streamKind: "assistant_text" }, { turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ], { resumeCursor: "deleted-session", turnResumeCursor: "deleted-session" })
    const second = runtime(threadId, [
      event("content.delta", threadId, { delta: "two", streamKind: "assistant_text" }, { turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const adapter = createProviderAgentAdapter({ gateway: cliproxy({ url: "https://proxy.example", apiKey: "proxy-key" }), model: "test-model", permissions: "allow-all", provider })
    await expect(adapter.generate(context(threadId) as never)).resolves.toMatchObject({ text: "one" })
    await expect(adapter.generate(context(threadId, {
      messages: [
        { parts: [{ text: "hello", type: "text" }], role: "user" },
        { parts: [{ text: "one", type: "text" }], role: "assistant" },
        { parts: [{ text: "continue", type: "text" }], role: "user" },
      ],
      prompt: "continue",
    }) as never)).resolves.toMatchObject({ text: "two" })
    expect(second.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ resumeCursor: expect.anything() }))
    expect(second.sendTurn).toHaveBeenCalledWith(expect.objectContaining({
      input: '<message role="user">\nhello\n</message>\n<message role="assistant">\none\n</message>\n<message role="user">\ncontinue\n</message>',
    }))
  })

  it.each([
    { name: "a new native thread", started: "native-b", resumed: false },
    { name: "the same native thread", started: "native-a", resumed: true },
    { name: "an opaque cursor", started: undefined, resumed: true },
  ])("chooses the prompt and usage from the resumed provider thread ($name)", async ({ started, resumed }) => {
    const threadId = `thread-resume-check-${started ?? "opaque"}`
    const cursor = (nativeId: string) => ({ providerThread: { id: `provider-${nativeId}`, nativeThreadRef: { driver: codexDriver(), nativeId, strength: "strong" } }, version: 2 })
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      turnResumeCursor: started === undefined ? "opaque-cursor" : cursor("native-a"),
    })
    const raw = { totalProcessedTokens: 100 }
    const second = runtime(threadId, [
      event("thread.token-usage.updated", threadId, { usage: raw }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ], { resumeCursor: started === undefined ? "opaque-cursor" : cursor(started) })
    const adapter = createProviderAgentAdapter({ model: "gpt-6-astra", provider: "codex" })
    const traceLog = createTraceEventLog({ content: "content" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId) as never)
    const secondContext = context(threadId, {
      messages: [
        { parts: [{ text: "hello", type: "text" }], role: "user" },
        { parts: [{ text: "first answer", type: "text" }], role: "assistant" },
        { parts: [{ text: "continue", type: "text" }], role: "user" },
      ],
      prompt: "continue",
    })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = await adapter.generate({ ...secondContext, runtime: { ...secondContext.runtime, traceLog } } as never)

    expect(second.startSession).toHaveBeenCalledWith(expect.objectContaining({
      resumeCursor: started === undefined ? "opaque-cursor" : cursor("native-a"),
    }))
    expect(second.sendTurn).toHaveBeenCalledWith(expect.objectContaining({
      input: resumed
        ? "continue"
        : '<message role="user">\nhello\n</message>\n<message role="assistant">\nfirst answer\n</message>\n<message role="user">\ncontinue\n</message>',
    }))
    expect(result).toMatchObject({ usageRecord: { raw, usage: { totalTokens: resumed ? undefined : 100 } } })
    const failures = traceLog.entries().filter(entry => entry.name === "agent.provider.session.resume-failed")
    expect(failures.map(entry => entry.attributes)).toEqual(resumed ? [] : [expect.objectContaining({
      "gen_ai.provider.name": "codex",
      "vitehub.provider.requested_thread.id": "native-a",
      "vitehub.provider.started_thread.id": "native-b",
    })])
  })

  it("replays message history instead of resuming an ephemeral credential Home", async () => {
    const threadId = "thread-private-credentials-resume"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      turnResumeCursor: "deleted-home-cursor",
    })
    const second = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const fetchHistoricalImage = vi.fn(async () => new Uint8Array([1, 2, 3]))
    const fetchLaterHistoricalImage = vi.fn(async () => new Uint8Array([4, 5, 6]))
    const adapter = createProviderAgentAdapter({ credentials: () => "{}", provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId) as never)
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId, {
      messages: [
        { parts: [{ text: "hello", type: "text" }, { fetchData: fetchHistoricalImage, mediaType: "image/png", name: "diagram.png", type: "image" }], role: "user" },
        { parts: [{ id: "call-1", input: { path: "notes.txt" }, name: "read_file", state: "running", type: "tool-call" }], role: "assistant" },
        { parts: [{ id: "call-1", name: "read_file", output: { text: "first answer" }, state: "completed", type: "tool-result" }], role: "tool" },
        { parts: [{ data: { selection: "first answer" }, type: "data-selection" }, { data: { context: "kept" }, type: "data-chat-user-message-context" }, { title: "Notes", type: "source", url: "https://example.com/notes" }], role: "assistant" },
        { parts: [{ fetchData: fetchLaterHistoricalImage, mediaType: "image/jpeg", name: "second.jpg", type: "image", url: "https://assets.example/second.jpg?token=secret" }], role: "user" },
        { parts: [{ text: "continue", type: "text" }], role: "user" },
      ],
      prompt: "continue",
    }) as never)

    expect(second.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ resumeCursor: expect.anything() }))
    expect(fetchHistoricalImage).toHaveBeenCalledOnce()
    expect(fetchLaterHistoricalImage).toHaveBeenCalledOnce()
    expect(second.sendTurn).toHaveBeenCalledWith(expect.objectContaining({
      input: '<message role="user">\nhello\n{"mediaType":"image/png","name":"diagram.png","type":"image"}\n</message>\n<message role="assistant">\n{"input":{"path":"notes.txt"},"toolCallId":"call-1","toolName":"read_file","type":"tool-call"}\n</message>\n<message role="tool">\n{"output":{"text":"first answer"},"toolCallId":"call-1","toolName":"read_file","type":"tool-result"}\n</message>\n<message role="assistant">\n{"context":"kept"}\nhttps://example.com/notes\n</message>\n<message role="user">\n{"mediaType":"image/jpeg","name":"second.jpg","type":"image"}\n</message>\n<message role="user">\ncontinue\n</message>',
      threadId,
    }))
    // The new native thread has not seen the earlier images, so they are sent again.
    expect(second.sendTurn).toHaveBeenCalledWith(expect.objectContaining({
      attachments: [
        expect.objectContaining({ mimeType: "image/png", name: "diagram.png", sizeBytes: 3 }),
        expect.objectContaining({ mimeType: "image/jpeg", name: "second.jpg", sizeBytes: 3 }),
      ],
    }))
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await rm(second.attachmentsDirectory as string, { force: true, recursive: true })
  })

  it("clears a provider cursor when the invocation fails", async () => {
    const threadId = "thread-failed-resume"
    const path = `.vitehub/${threadId}-${crypto.randomUUID()}.sqlite`
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      turnResumeCursor: "successful-cursor",
    })
    runtime(threadId, [event("turn.completed", threadId, { errorMessage: "provider failed", state: "failed" }, { turnId: "turn-1" })], {
      turnResumeCursor: "failed-cursor",
    })
    const recovered = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const adapter = createProviderAgentAdapter({ provider: "codex", sessionStorePath: path })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId) as never)
    const sessionStore = lastProviderSessionStore()
    expect(await sessionStore.get(threadId)).toBe("successful-cursor")
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(adapter.generate(context(threadId) as never)).rejects.toThrow("provider failed")
    expect(await sessionStore.get(threadId)).toBeUndefined()
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId) as never)

    expect(recovered.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ resumeCursor: expect.anything() }))
  })

  it("keeps a failed provider session invalid after durable deletion rejects", async () => {
    const threadId = "thread-failed-delete-retry"
    const path = `.vitehub/${threadId}-${crypto.randomUUID()}.sqlite`
    const persistedThreadId = JSON.stringify(["unknown", "user", "invoker", threadId])
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      turnResumeCursor: "successful-cursor",
    })
    runtime(threadId, [event("turn.completed", threadId, { errorMessage: "provider failed", state: "failed" }, { turnId: "turn-1" })])
    const recovered = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const adapter = createProviderAgentAdapter({ provider: "codex", sessionStorePath: path })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId) as never)
    const durableStore = await lastDurableProviderSessionStore()
    durableStore.delete
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("durable deletion failed"))

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(adapter.generate(context(threadId) as never)).rejects.toThrow("provider failed")
    const restartedStore = await createSqliteProviderRuntimeSessionStore(resolve(path))
    expect(await restartedStore.get(persistedThreadId)).toEqual({ __vitehubProviderSessionCursor: "invalidated" })
    vi.resetModules()
    const { createProviderAgentAdapter: createRestartedProviderAgentAdapter } = await import("../src/provider-agent.ts")
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createRestartedProviderAgentAdapter({ provider: "codex", sessionStorePath: path }).generate(context(threadId) as never)

    expect(await restartedStore.get(persistedThreadId)).toBeUndefined()
    expect(recovered.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ resumeCursor: expect.anything() }))
  })

  it("partitions provider cursors by the resolved Chat Session", async () => {
    const threadId = "thread-chat-sessions"
    const first = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], { turnResumeCursor: "session-a-cursor" })
    const second = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], { turnResumeCursor: "session-b-cursor" })
    const resumed = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    const sessionContext = (sessionId: string) => {
      const value = context(threadId)
      value.context.set("chat.sessionId", `${threadId}:chat-session:${sessionId}`)
      return value
    }

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(sessionContext("a") as never)
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(sessionContext("b") as never)
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(sessionContext("a") as never)

    expect(first.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ resumeCursor: expect.anything() }))
    expect(second.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ resumeCursor: expect.anything() }))
    expect(resumed.startSession).toHaveBeenCalledWith(expect.objectContaining({ resumeCursor: "session-a-cursor" }))
  })

  it("partitions provider cursors by invoker kind", async () => {
    const threadId = "thread-invoker-kind"
    const first = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], { turnResumeCursor: "user-cursor" })
    const second = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const adapter = createProviderAgentAdapter({ provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId, { invoker: { id: "shared", kind: "user" } }) as never)
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId, { invoker: { id: "shared", kind: "service" } }) as never)

    expect(first.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ resumeCursor: expect.anything() }))
    expect(second.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ resumeCursor: expect.anything() }))
  })

  it("serializes concurrent invocations of the same provider thread", async () => {
    const threadId = "thread-concurrent"
    let releaseFirst!: () => void
    const first = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      beforeEvent: () => new Promise<void>(resolve => releaseFirst = resolve),
      turnResumeCursor: "first-cursor",
    })
    const second = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const adapter = createProviderAgentAdapter({ provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const firstResult = adapter.generate(context(threadId) as never)
    await vi.waitFor(() => expect(first.sendTurn).toHaveBeenCalledOnce())
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const secondResult = adapter.generate(context(threadId) as never)
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(second.startSession).not.toHaveBeenCalled()
    releaseFirst()

    await expect(Promise.all([firstResult, secondResult])).resolves.toHaveLength(2)
    expect(second.startSession).toHaveBeenCalledWith(expect.objectContaining({ resumeCursor: "first-cursor" }))
  })

  it("aborts while waiting for the same provider thread", async () => {
    const threadId = "thread-concurrent-abort"
    let releaseFirst!: () => void
    const first = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      beforeEvent: () => new Promise<void>(resolve => releaseFirst = resolve),
    })
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const firstResult = adapter.generate(context(threadId) as never)
    await vi.waitFor(() => expect(first.sendTurn).toHaveBeenCalledOnce())
    const runtimeCount = createProviderRuntime.mock.calls.length

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(adapter.generate(context(threadId, { input: { prompt: "queued", timeout: 10 } }) as never)).rejects.toThrow()
    expect(createProviderRuntime).toHaveBeenCalledTimes(runtimeCount)
    releaseFirst()
    await expect(firstResult).resolves.toBeDefined()
  })

  it("bounds provider attachments before resolving lazy data", async () => {
    const threadId = "thread-attachment-limit"
    runtime(threadId, [])
    const fetchData = vi.fn(async () => new Uint8Array())
    const adapter = createProviderAgentAdapter({ execution: { attachments: { maxBytes: 10 } }, provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(adapter.generate(context(threadId, {
      messages: [{ parts: [{ text: "inspect", type: "text" }, { fetchData, mediaType: "image/png", size: 11, type: "image" }], role: "user" }],
    }) as never)).rejects.toThrow("exceeds maxBytes")

    expect(fetchData).not.toHaveBeenCalled()
  })

  it("materializes application-resolved image attachments for the provider", async () => {
    const threadId = "thread-attachment-url"
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const fetchData = vi.fn(async () => new Uint8Array([1, 2, 3]))
    const adapter = createProviderAgentAdapter({ provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId, {
      messages: [{ parts: [{ text: "inspect", type: "text" }, { fetchData, mediaType: "image/png", type: "image", url: "https://assets.example/image.png" }], role: "user" }],
    }) as never)

    expect(fetchData).toHaveBeenCalledOnce()
    expect(provider.sendTurn).toHaveBeenCalledWith(expect.objectContaining({
      attachments: [expect.objectContaining({ mimeType: "image/png", sizeBytes: 3, type: "image" })],
    }))
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await rm(provider.attachmentsDirectory as string, { force: true, recursive: true })
  })

  it("sends chat history images to a new provider thread after the current ones", async () => {
    const threadId = "thread-attachment-history"
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const fetchScreenshot = vi.fn(async () => new Uint8Array([1, 2, 3]))
    const fetchExpired = vi.fn(async () => { throw new Error("403 Forbidden") })
    const fetchTooLarge = vi.fn(async () => new Uint8Array(8))
    const fetchCurrent = vi.fn(async () => new Uint8Array([4, 5]))
    const adapter = createProviderAgentAdapter({ execution: { attachments: { maxBytes: 6 } }, provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId, {
      messages: [
        { id: "m-1", parts: [{ text: "please show m3 here", type: "text" }, { fetchData: fetchScreenshot, mediaType: "image/png", name: "screenshot.png", type: "image", url: "https://graph.example/hostedContents/1/$value" }], role: "user" },
        { id: "m-2", parts: [{ fetchData: fetchExpired, mediaType: "image/png", name: "expired.png", type: "image" }], role: "user" },
        { id: "m-3", parts: [{ fetchData: fetchTooLarge, mediaType: "image/png", name: "large.png", type: "image" }], role: "user" },
        { id: "m-4", parts: [{ mediaType: "image/png", name: "url-only.png", type: "image", url: "https://assets.example/url-only.png" }], role: "user" },
        { id: "m-5", parts: [{ text: "@bot open a ticket with that screenshot", type: "text" }, { fetchData: fetchCurrent, mediaType: "image/png", name: "current.png", type: "image" }], role: "user" },
      ],
      runtime: { ...context(threadId).runtime, run: { messageId: "m-5", runId: `run-${threadId}`, threadId } },
    }) as never)

    expect(fetchExpired).toHaveBeenCalledOnce()
    expect(fetchTooLarge).toHaveBeenCalledOnce()
    expect(provider.sendTurn).toHaveBeenCalledWith(expect.objectContaining({
      attachments: [
        expect.objectContaining({ name: "screenshot.png", sizeBytes: 3 }),
        expect.objectContaining({ name: "current.png", sizeBytes: 2 }),
      ],
    }))
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await rm(provider.attachmentsDirectory as string, { force: true, recursive: true })
  })

  it("records which images reached the provider and why the others were left out", async () => {
    const threadId = "thread-attachment-report"
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const adapter = createProviderAgentAdapter({ execution: { attachments: { maxBytes: 6 } }, provider: "codex" })
    const traceLog = createTraceEventLog({ content: "content" })
    const base = context(threadId)

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate({
      ...base,
      messages: [
        {
          id: "m-1",
          parts: [
            // Chat message selection left this message's second image out (`triggerHistory.maxImages`).
            { data: { modelText: "[msg 1 · photo · photo (not shown)]", omittedAttachments: [{ id: "attachment-2", mediaType: "image/png", name: "older.png", reason: "max-images" }] }, id: "message-header", type: "data-chat-message-header" },
            { fetchData: async () => new Uint8Array([1, 2, 3]), id: "attachment-1", mediaType: "image/png", name: "screenshot.png", type: "image" },
          ],
          role: "user",
        },
        { id: "m-2", parts: [{ fetchData: async () => { throw Object.assign(new Error("Forbidden"), { status: 403 }) }, id: "attachment-1", mediaType: "image/png", name: "expired.png", type: "image" }], role: "user" },
        { id: "m-3", parts: [{ fetchData: async () => new Uint8Array(8), id: "attachment-1", mediaType: "image/jpeg", name: "large.jpg", type: "image" }], role: "user" },
        {
          id: "m-4",
          parts: [
            { data: { modelText: "[msg 4 · photo]", omittedAttachments: [{ id: "attachment-1", mediaType: "image/png", messageId: "m-0", reason: "max-age" }] }, id: "message-header", type: "data-chat-message-header" },
            { text: "@bot what does the screenshot show?", type: "text" },
            { fetchData: async () => new Uint8Array([4, 5]), id: "attachment-1", mediaType: "image/png", name: "current.png", type: "image" },
          ],
          role: "user",
        },
      ],
      runtime: { ...base.runtime, run: { messageId: "m-4", runId: `run-${threadId}`, threadId }, traceLog },
    } as never)

    const [record, ...others] = traceLog.entries().filter(entry => entry.name === "agent.input.attachments")
    expect(others).toEqual([])
    const directory = provider.attachmentsDirectory
    // The message, part and file name identify each image. The staging path is not recorded.
    expect(record?.attributes?.["input.attachments.sent"]).toEqual([
      { bytes: 3, mediaType: "image/png", messageId: "m-1", name: "screenshot.png", origin: "history", partId: "attachment-1" },
      { bytes: 2, mediaType: "image/png", messageId: "m-4", name: "current.png", origin: "current", partId: "attachment-1" },
    ])
    expect(record?.attributes).toMatchObject({
      "input.attachments.sentBytes": 5,
      "input.attachments.sentCount": 2,
      "input.attachments.skipped": [
        { mediaType: "image/png", messageId: "m-1", name: "older.png", origin: "history", partId: "attachment-2", reason: "max-images" },
        { mediaType: "image/png", messageId: "m-0", origin: "history", partId: "attachment-1", reason: "max-age" },
        { mediaType: "image/png", messageId: "m-2", name: "expired.png", origin: "history", partId: "attachment-1", reason: "fetch-failed:403" },
        { mediaType: "image/jpeg", messageId: "m-3", name: "large.jpg", origin: "history", partId: "attachment-1", reason: "byte-budget" },
      ],
      "input.attachments.skippedCount": 4,
    })
    expect(provider.sendTurn).toHaveBeenCalledWith(expect.objectContaining({
      attachments: [expect.objectContaining({ name: "screenshot.png" }), expect.objectContaining({ name: "current.png" })],
    }))
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await rm(directory as string, { force: true, recursive: true })
  })

  it.each(["claude-code", "codex"] as const)("handles an older unsupported image on a new %s thread", async (driver) => {
    const threadId = `thread-unsupported-history-${driver}`
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const adapter = createProviderAgentAdapter({ provider: driver })
    const base = context(threadId)
    const fetchData = vi.fn(async () => new Uint8Array([1, 2]))

    await adapter.generate({
      ...base,
      messages: [
        { id: "m-1", parts: [{ fetchData, mediaType: "image/bmp", name: "old.bmp", type: "image" }], role: "user" },
        { id: "m-2", parts: [{ text: "continue without the image", type: "text" }], role: "user" },
      ],
      runtime: { ...base.runtime, run: { messageId: "m-2", runId: `run-${threadId}`, threadId } },
    } as never)

    if (driver === "claude-code") {
      expect(fetchData).not.toHaveBeenCalled()
      expect(provider.sendTurn).toHaveBeenCalledWith(expect.not.objectContaining({ attachments: expect.anything() }))
    } else {
      expect(fetchData).toHaveBeenCalledOnce()
      expect(provider.sendTurn).toHaveBeenCalledWith(expect.objectContaining({ attachments: [expect.objectContaining({ mimeType: "image/bmp", name: "old.bmp" })] }))
    }
    await rm(provider.attachmentsDirectory as string, { force: true, recursive: true })
  })

  it.each(["claude-code", "codex"] as const)("sends a Teams image declared as image/* with the type its bytes name on %s", async (driver) => {
    const threadId = `thread-image-wildcard-${driver}`
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const adapter = createProviderAgentAdapter({ provider: driver })
    const traceLog = createTraceEventLog({ content: "content" })
    const base = context(threadId)
    const png = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0])
    const jpeg = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0])

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate({
      ...base,
      messages: [
        { id: "m-1", parts: [{ fetchData: async () => jpeg, id: "attachment-1", mediaType: "image/*", name: "earlier", type: "image" }], role: "user" },
        { id: "m-2", parts: [{ text: "what is this?", type: "text" }, { data: png, id: "attachment-1", mediaType: "image/*", name: "pasted", type: "image" }], role: "user" },
      ],
      runtime: { ...base.runtime, run: { messageId: "m-2", runId: `run-${threadId}`, threadId }, traceLog },
    } as never)

    expect(traceLog.entries().find(entry => entry.name === "agent.input.attachments")?.attributes).toMatchObject({
      "input.attachments.sent": [
        { bytes: 4, mediaType: "image/jpeg", messageId: "m-1", name: "earlier", origin: "history", partId: "attachment-1" },
        { bytes: 9, mediaType: "image/png", messageId: "m-2", name: "pasted", origin: "current", partId: "attachment-1" },
      ],
      "input.attachments.skipped": [],
    })
    expect(provider.sendTurn).toHaveBeenCalledWith(expect.objectContaining({
      attachments: [expect.objectContaining({ mimeType: "image/jpeg", name: "earlier" }), expect.objectContaining({ mimeType: "image/png", name: "pasted" })],
    }))
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await rm(provider.attachmentsDirectory as string, { force: true, recursive: true })
  })

  it("leaves out a current image that Claude Code cannot read instead of failing the turn", async () => {
    const threadId = "thread-image-unreadable-claude"
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const adapter = createProviderAgentAdapter({ provider: "claude-code" })
    const traceLog = createTraceEventLog({ content: "content" })
    const base = context(threadId)

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate({
      ...base,
      messages: [{ id: "m-1", parts: [{ text: "what is this?", type: "text" }, { data: new Uint8Array([1, 2]), id: "attachment-1", mediaType: "image/*", name: "unknown", type: "image" }], role: "user" }],
      runtime: { ...base.runtime, run: { messageId: "m-1", runId: `run-${threadId}`, threadId }, traceLog },
    } as never)

    expect(traceLog.entries().find(entry => entry.name === "agent.input.attachments")?.attributes).toMatchObject({
      "input.attachments.sent": [],
      "input.attachments.skipped": [{ bytes: 2, mediaType: "image/*", messageId: "m-1", name: "unknown", origin: "current", partId: "attachment-1", reason: "not-inline" }],
    })
    expect(provider.sendTurn).toHaveBeenCalledWith(expect.not.objectContaining({ attachments: expect.anything() }))
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await rm(provider.attachmentsDirectory as string, { force: true, recursive: true })
  })

  it("records an image type that the provider runtime does not send as image input", async () => {
    const threadId = "thread-attachment-report-heic"
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    const traceLog = createTraceEventLog({ content: "content" })
    const base = context(threadId)

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate({
      ...base,
      messages: [{ id: "m-1", parts: [{ text: "what is this?", type: "text" }, { data: new Uint8Array([1, 2]), id: "attachment-1", mediaType: "image/heic", name: "photo.heic", type: "image" }], role: "user" }],
      runtime: { ...base.runtime, run: { messageId: "m-1", runId: `run-${threadId}`, threadId }, traceLog },
    } as never)

    expect(traceLog.entries().find(entry => entry.name === "agent.input.attachments")?.attributes).toMatchObject({
      "input.attachments.sent": [],
      "input.attachments.skipped": [{ bytes: 2, mediaType: "image/heic", messageId: "m-1", name: "photo.heic", origin: "current", partId: "attachment-1", reason: "not-inline" }],
    })
    // The provider still gets the file, so the model can read it from the saved path.
    expect(provider.sendTurn).toHaveBeenCalledWith(expect.objectContaining({ attachments: [expect.objectContaining({ mimeType: "image/heic", name: "photo.heic" })] }))
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await rm(provider.attachmentsDirectory as string, { force: true, recursive: true })
  })

  it("records no images as sent when the provider rejects the turn", async () => {
    const threadId = "thread-attachment-report-rejected"
    const provider = runtime(threadId, [], { onSendTurn: async () => { throw new Error("turn rejected") } })
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    const traceLog = createTraceEventLog({ content: "content" })
    const base = context(threadId)

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(adapter.generate({
      ...base,
      messages: [{ id: "m-1", parts: [{ text: "what is this?", type: "text" }, { data: new Uint8Array([1, 2]), id: "attachment-1", mediaType: "image/png", name: "screen.png", type: "image" }], role: "user" }],
      runtime: { ...base.runtime, run: { messageId: "m-1", runId: `run-${threadId}`, threadId }, traceLog },
    } as never)).rejects.toThrow("turn rejected")

    expect(traceLog.entries().filter(entry => entry.name === "agent.input.attachments")).toEqual([])
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await rm(provider.attachmentsDirectory as string, { force: true, recursive: true })
  })

  it("interrupts the turn when cancelled while the attachment record is written", async () => {
    const threadId = "thread-attachment-report-cancelled"
    const provider = runtime(threadId, [], { afterEvents: () => new Promise(() => {}) })
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    const traceLog = createTraceEventLog({ content: "content" })
    let attachmentWriteStarted!: () => void
    const writing = new Promise<void>(resolve => attachmentWriteStarted = resolve)
    const append = traceLog.append.bind(traceLog)
    traceLog.append = async (entry) => {
      if (entry.name !== "agent.input.attachments") return await append(entry)
      attachmentWriteStarted()
      return await new Promise(() => {})
    }
    const controller = new AbortController()
    const base = context(threadId)

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = adapter.generate({
      ...base,
      input: { ...base.input, abortSignal: controller.signal },
      messages: [{ id: "m-1", parts: [{ text: "what is this?", type: "text" }, { data: new Uint8Array([1, 2]), id: "attachment-1", mediaType: "image/png", name: "screen.png", type: "image" }], role: "user" }],
      runtime: { ...base.runtime, run: { messageId: "m-1", runId: `run-${threadId}`, threadId }, traceLog },
    } as never)
    await writing
    controller.abort("cancelled")

    await expect(result).rejects.toBe("cancelled")
    expect(provider.interruptTurn).toHaveBeenCalledWith(threadId, "turn-1")
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await rm(provider.attachmentsDirectory as string, { force: true, recursive: true })
  })

  it("leaves earlier images out of a resumed provider thread", async () => {
    const threadId = "thread-attachment-history-resumed"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], { turnResumeCursor: "opaque-history-cursor" })
    const second = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const fetchEarlier = vi.fn(async () => new Uint8Array([1]))
    const adapter = createProviderAgentAdapter({ provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId) as never)
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId, {
      messages: [
        { parts: [{ fetchData: fetchEarlier, mediaType: "image/png", name: "earlier.png", type: "image" }], role: "user" },
        { parts: [{ text: "seen it", type: "text" }], role: "assistant" },
        { parts: [{ text: "continue", type: "text" }], role: "user" },
      ],
      prompt: "continue",
    }) as never)

    expect(second.startSession).toHaveBeenCalledWith(expect.objectContaining({ resumeCursor: "opaque-history-cursor" }))
    expect(fetchEarlier).not.toHaveBeenCalled()
    expect(second.sendTurn).toHaveBeenCalledWith(expect.objectContaining({ input: "continue" }))
    expect(second.sendTurn).toHaveBeenCalledWith(expect.not.objectContaining({ attachments: expect.anything() }))
  })

  it.each(["codex", "claude-code"] as const)("sends coalesced input images to a resumed %s thread", async (provider) => {
    const threadId = `thread-attachment-coalesced-${provider}`
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], { turnResumeCursor: "coalesced-cursor" })
    const second = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const fetchEarlier = vi.fn(async () => new Uint8Array([0]))
    const fetchQueued = vi.fn(async () => new Uint8Array([1, 2]))
    const adapter = createProviderAgentAdapter({ execution: { attachments: { maxBytes: 3 } }, provider })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId) as never)
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId, {
      messages: [
        { id: "old", parts: [{ fetchData: fetchEarlier, mediaType: "image/png", name: "earlier.png", type: "image" }], role: "user" },
        { id: "queued", parts: [{ text: "inspect this screenshot", type: "text" }, { fetchData: fetchQueued, mediaType: "image/png", name: "queued.png", type: "image" }], role: "user" },
        { id: "current", metadata: { chat: { skippedCount: 1 } }, parts: [{ text: "compare it with this one", type: "text" }, { data: new Uint8Array([3]), mediaType: "image/png", name: "current.png", type: "image" }], role: "user" },
      ],
      runtime: { ...context(threadId).runtime, run: { messageId: "current", runId: `run-${threadId}`, threadId } },
    }) as never)

    expect(second.startSession).toHaveBeenCalledWith(expect.objectContaining({ resumeCursor: "coalesced-cursor" }))
    expect(fetchEarlier).not.toHaveBeenCalled()
    expect(fetchQueued).toHaveBeenCalledOnce()
    expect(second.sendTurn).toHaveBeenCalledWith(expect.objectContaining({
      attachments: [
        expect.objectContaining({ name: "queued.png", sizeBytes: 2 }),
        expect.objectContaining({ name: "current.png", sizeBytes: 1 }),
      ],
      input: "<message role=\"user\">\ninspect this screenshot\n</message>\n<message role=\"user\">\ncompare it with this one\n</message>",
    }))
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await rm(second.attachmentsDirectory as string, { force: true, recursive: true })
  })

  it("requires application-owned resolution for provider attachment URLs", async () => {
    const threadId = "thread-attachment-url"
    runtime(threadId, [])
    const adapter = createProviderAgentAdapter({ provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(adapter.generate(context(threadId, {
      messages: [{ parts: [{ text: "inspect", type: "text" }, { mediaType: "image/png", type: "image", url: "https://assets.example/image.png" }], role: "user" }],
    }) as never)).rejects.toThrow("application-owned fetchData() resolution")
  })

  it("accepts an image-only provider turn", async () => {
    const threadId = "thread-attachment-only"
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const adapter = createProviderAgentAdapter({ provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId, {
      input: {},
      messages: [{ parts: [{ data: new Uint8Array([1]), mediaType: "image/png", type: "image" }], role: "user" }],
      prompt: undefined,
    }) as never)

    expect(provider.sendTurn).toHaveBeenCalledWith(expect.objectContaining({ input: "Inspect the attached image." }))
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await rm(provider.attachmentsDirectory as string, { force: true, recursive: true })
  })

  it("does not replay historical approval and input responses on a resumed turn", async () => {
    const threadId = "thread-input-history"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], { turnResumeCursor: "resume-input" })
    const resumed = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const adapter = createProviderAgentAdapter({ provider: "claude-code" })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId) as never)
    const messages = [{
      parts: [
        { approved: true, id: "approval-1", type: "approval-decision" },
        { data: { answers: { scope: "workspace" }, requestId: "input-1" }, type: "data-agent-input" },
      ],
      role: "assistant",
    }, {
      parts: [{ text: "continue", type: "text" }],
      role: "user",
    }]

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId, { input: { prompt: "continue" }, messages, prompt: "continue" }) as never)

    expect(resumed.respondToRequest).not.toHaveBeenCalled()
    expect(resumed.respondToUserInput).not.toHaveBeenCalled()
    expect(resumed.sendTurn).toHaveBeenCalledWith(expect.objectContaining({ input: "continue", threadId }))
  })

  it("routes live approval and provider input responses and text-only steering", async () => {
    const threadId = "thread-live-input"
    let release!: () => void
    const response = new Promise<void>((resolve) => {
      release = resolve
    })
    let requestsReady!: () => void
    const ready = new Promise<void>((resolve) => {
      requestsReady = resolve
    })
    const provider = runtime(threadId, [
      event("request.opened", threadId, { args: { command: "git status" }, requestType: "command" }, { requestId: "approval-1", turnId: "turn-1" }),
      event("user-input.requested", threadId, { questions: [{ id: "scope" }] }, { requestId: "input-1", turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ], {
      async beforeEvent(index) {
        if (index !== 2) return
        requestsReady()
        await response
      },
    })
    provider.respondToUserInput.mockImplementation(async () => {
      release()
      return undefined
    })
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    const invocationId = `run-${threadId}`
    const liveContext = context(threadId)
    liveContext.runtime = withAgentInvocationResponseOwner(liveContext.runtime, invocationId)
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = collect(await adapter.stream!(liveContext as never))

    await vi.waitFor(() => expect(agentInvocationInputSupport(invocationId)).toEqual({ respond: true, steer: true }))
    await ready
    await expect(sendAgentInvocationInput(invocationId, { prompt: "change course" }, { mode: "steer" })).resolves.toBe("accepted")
    const message = { id: "steering", role: "user" as const, parts: [{ type: "text" as const, text: "new direction" }] }
    for (const input of [{ message }, { messages: [message] }, { prompt: [message] }]) {
      await expect(sendAgentInvocationInput(invocationId, input, { mode: "steer" })).resolves.toBe("accepted")
      expect(provider.sendTurn).toHaveBeenLastCalledWith({ threadId, input: "new direction" })
    }
    await expect(sendAgentInvocationInput(invocationId, { messages: [message, message] }, { mode: "steer" })).resolves.toBe("accepted")
    expect(provider.sendTurn).toHaveBeenLastCalledWith({ threadId, input: "new direction\n\nnew direction" })
    const calls = provider.sendTurn.mock.calls.length
    await expect(sendAgentInvocationInput(invocationId, { messages: [{ ...message, parts: [...message.parts, { type: "data", data: "private" }] }] }, { mode: "steer" })).resolves.toBe("unsupported")
    expect(provider.sendTurn).toHaveBeenCalledTimes(calls)
    provider.sendTurn.mockResolvedValueOnce({ resumeCursor: undefined, threadId, turnId: "successor" })
    await expect(sendAgentInvocationInput(invocationId, { prompt: "rejected successor" }, { mode: "steer" })).resolves.toBe("unsupported")
    expect(provider.interruptTurn).toHaveBeenCalledWith(threadId, "successor")
    await expect(sendAgentInvocationInput(invocationId, {
      messages: [{
        id: "response-1",
        parts: [
          { approved: true, id: "approval-1", type: "approval-decision" },
          { data: { answers: { scope: "workspace" }, requestId: "input-1" }, type: "data-agent-input" },
        ],
        role: "user",
      }],
    }, { mode: "respond" })).resolves.toBe("accepted")
    await expect(result).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ data: { questions: [{ id: "scope" }], requestId: "input-1", status: "requested" }, type: "data-agent-input" }),
      expect.objectContaining({ data: { kind: "input.message", value: { message: "change course", mode: "steer" } }, type: "data-agent-event" }),
      expect.objectContaining({ data: { kind: "input.steered", value: { mode: "steer" } }, type: "data-agent-event" }),
    ]))
    expect(JSON.stringify(await result)).not.toContain("rejected successor")
    expect(provider.respondToRequest).toHaveBeenCalledWith(threadId, "approval-1", "accept")
    expect(provider.respondToUserInput).toHaveBeenCalledWith(threadId, "input-1", { scope: "workspace" })
  })

  async function activeCodexTurn(threadId: string) {
    let finish!: () => void
    const finishing = new Promise<void>(resolve => { finish = resolve })
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], { beforeEvent: () => finishing })
    const invocationId = `run-${threadId}`
    const runContext = context(threadId)
    runContext.runtime = withAgentInvocationResponseOwner(runContext.runtime, invocationId)
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = collect(await createProviderAgentAdapter({ provider: "codex" }).stream!(runContext as never))
    await vi.waitFor(() => expect(agentInvocationInputSupport(invocationId)).toEqual({ respond: true, steer: true }))
    return { end: async () => { finish(); return await result }, invocationId, provider }
  }

  const chatHeader = "[Wed 2026-11-18 12:31:07 +01:00 · msg 1002 · from Gergo (id 29:gergo)]"
  const chatFollowUp = {
    id: "1002",
    parts: [
      { data: { modelText: chatHeader }, id: "message-header", type: "data-chat-message-header" as const },
      { id: "text-0", text: "steer with the gergo message", type: "text" as const },
    ],
    role: "user" as const,
  }

  it("steers a group chat message with its sender header into the active turn", async () => {
    const turn = await activeCodexTurn("thread-chat-header-steering")

    await expect(sendAgentInvocationInput(turn.invocationId, { message: chatFollowUp, messages: [chatFollowUp] }, { mode: "steer" })).resolves.toBe("accepted")

    expect(turn.provider.sendTurn).toHaveBeenLastCalledWith({ input: `${chatHeader}\nsteer with the gergo message`, threadId: "thread-chat-header-steering" })
    await turn.end()
  })

  it("does not steer a chat message with an attachment or without text, and says why", async () => {
    const turn = await activeCodexTurn("thread-chat-steering-reasons")
    const calls = turn.provider.sendTurn.mock.calls.length
    const withImage = { ...chatFollowUp, parts: [...chatFollowUp.parts, { data: new Uint8Array([1]), mediaType: "image/png", type: "image" as const }] }
    const headerOnly = { ...chatFollowUp, parts: [chatFollowUp.parts[0]!] }

    await expect(sendAgentInvocationInputResult(turn.invocationId, { message: withImage, messages: [withImage] }, { mode: "steer" }))
      .resolves.toEqual({ outcome: "unsupported", reason: "attachments" })
    await expect(sendAgentInvocationInputResult(turn.invocationId, { message: headerOnly, messages: [headerOnly] }, { mode: "steer" }))
      .resolves.toEqual({ outcome: "unsupported", reason: "empty" })

    expect(turn.provider.sendTurn).toHaveBeenCalledTimes(calls)
    await turn.end()
  })

  it("advertises steering only after the initial provider turn exists", async () => {
    const threadId = "thread-initial-steering-admission"
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    let finish!: () => void
    const finishing = new Promise<void>(resolve => { finish = resolve })
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      onSendTurn: () => pending,
      beforeEvent: () => finishing,
    })
    const invocationId = `run-${threadId}`
    const runContext = context(threadId)
    runContext.runtime = withAgentInvocationResponseOwner(runContext.runtime, invocationId)
    const result = collect(await createProviderAgentAdapter({ provider: "codex" }).stream!(runContext as never))
    await vi.waitFor(() => expect(provider.sendTurn).toHaveBeenCalledOnce())
    expect(agentInvocationInputSupport(invocationId)).toEqual({ respond: true, steer: false })
    await expect(sendAgentInvocationInput(invocationId, { prompt: "too soon" }, { mode: "steer" })).resolves.toBe("unsupported")
    expect(provider.sendTurn).toHaveBeenCalledOnce()
    release()
    await vi.waitFor(() => expect(agentInvocationInputSupport(invocationId)).toEqual({ respond: true, steer: true }))
    finish()
    await result
  })

  it.each([false, true])("drains pending steering after completion (timeout: %s)", async (timesOut) => {
    const threadId = "thread-pending-steering-drain"
    let finish!: () => void
    const finishing = new Promise<void>(resolve => { finish = resolve })
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], { beforeEvent: () => finishing })
    const invocationId = `run-${threadId}`
    const runContext = context(threadId)
    runContext.runtime = withAgentInvocationResponseOwner(runContext.runtime, invocationId)
    const result = collect(await createProviderAgentAdapter({ provider: "codex" }).stream!(runContext as never))
    await vi.waitFor(() => expect(agentInvocationInputSupport(invocationId)).toEqual({ respond: true, steer: true }))
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    provider.sendTurn.mockImplementationOnce(async () => {
      await pending
      return { resumeCursor: undefined, threadId, turnId: "turn-1" }
    })
    const steering = sendAgentInvocationInput(invocationId, { prompt: "pending direction" }, { mode: "steer" })
    finish()
    await vi.waitFor(() => expect(agentInvocationInputSupport(invocationId)).toEqual({ respond: true, steer: false }))
    expect(provider.close).not.toHaveBeenCalled()
    if (timesOut) {
      try {
        await expect(result).rejects.toThrow("[vitehub] Provider Agent steering did not settle before cleanup timed out.")
      }
      finally {
        release()
      }
      await expect(steering).resolves.toBe("unavailable")
    }
    else {
      release()
      await expect(steering).resolves.toBe("accepted")
      const events = await result as StreamEvent[]
      const messageIndex = events.findIndex(event => event.type === "data-agent-event" && isRuntimeRecord(event.data) && event.data.kind === "input.message")
      expect(messageIndex).toBeGreaterThanOrEqual(0)
      expect(events.findIndex(event => event.type === "finish")).toBeGreaterThan(messageIndex)
    }
  }, 20_000)

  it("preserves the primary input handler during auxiliary provider runs", async () => {
    const primaryThreadId = "thread-primary-input"
    const controller = new AbortController()
    const primary = runtime(primaryThreadId, [], { afterEvents: () => new Promise(() => {}) })
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    const invocationId = `run-${primaryThreadId}`
    const primaryContext = context(primaryThreadId, {
      input: { abortSignal: controller.signal, prompt: "hello" },
    })
    primaryContext.runtime = withAgentInvocationResponseOwner(primaryContext.runtime, invocationId)
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const primaryResult = adapter.generate(primaryContext as never)

    await vi.waitFor(() => expect(agentInvocationInputSupport(invocationId)).toEqual({ respond: true, steer: true }))
    const auxiliaryThreadId = "thread-auxiliary-input"
    runtime(auxiliaryThreadId, [event("turn.completed", auxiliaryThreadId, { state: "completed" }, { turnId: "turn-1" })])
    const auxiliaryContext = context(auxiliaryThreadId)
    auxiliaryContext.runtime.run.runId = invocationId
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(markAuxiliaryMessageChannelInstructionContext(auxiliaryContext) as never)

    expect(agentInvocationInputSupport(invocationId)).toEqual({ respond: true, steer: true })
    controller.abort("cancelled")
    await expect(primaryResult).rejects.toBe("cancelled")
    expect(primary.interruptTurn).toHaveBeenCalledWith(primaryThreadId, "turn-1")
  })

  it("declines approval requests from auxiliary provider runs", async () => {
    const threadId = "thread-auxiliary-approval"
    const provider = runtime(threadId, [
      event("request.opened", threadId, { args: { command: "git status" }, requestType: "command" }, { requestId: "approval-1", turnId: "turn-1" }),
      event("request.resolved", threadId, { decision: "decline" }, { requestId: "approval-1", turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const auxiliaryContext = markAuxiliaryMessageChannelInstructionContext(context(threadId))

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "codex" }).generate(auxiliaryContext as never)

    expect(provider.respondToRequest).toHaveBeenCalledWith(threadId, "approval-1", "decline")
  })

  it("declines approval requests from uncontrolled direct provider runs", async () => {
    const threadId = "thread-direct-approval"
    const provider = runtime(threadId, [
      event("request.opened", threadId, { args: { command: "git status" }, requestType: "command" }, { requestId: "approval-1", turnId: "turn-1" }),
      event("request.resolved", threadId, { decision: "decline" }, { requestId: "approval-1", turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    const directContext = context(threadId)

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "codex" }).generate(directContext as never)

    expect(provider.respondToRequest).toHaveBeenCalledWith(threadId, "approval-1", "decline")
  })

  it("serves Capability tools through the provider MCP boundary", async () => {
    const execute = vi.fn(async (input: unknown) => ({ echoed: input }))
    runtime("thread-tools", [event("turn.completed", "thread-tools", { state: "completed" }, { turnId: "turn-1" })], {
      async onSendTurn(mcp) {
        expect(mcp).toBeDefined()
        const token = mcp!.authorizationHeader.slice("Bearer ".length)
        const sameLength = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`
        for (const authorization of [undefined, `Bearer ${token.slice(0, -1)}`, `Bearer ${token}x`, `Bearer ${sameLength}`, `Basic ${token}`]) {
          const response = await fetch(mcp!.endpoint, { body: "{}", headers: authorization ? { authorization } : {}, method: "POST" })
          expect(response.status).toBe(401)
        }
        const client = new McpClient({ name: "provider-test", version: "1" })
        const transport = new StreamableHTTPClientTransport(new URL(mcp!.endpoint), {
          requestInit: { headers: { Authorization: mcp!.authorizationHeader } },
        })
        await client.connect(transport)
        expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(["search"])
        await expect(client.callTool({ arguments: { query: "vitehub" }, name: "search" })).resolves.toMatchObject({
          content: [{ text: '{"echoed":{"query":"vitehub"}}', type: "text" }],
        })
        await client.close()
      },
    })
    const adapter = createProviderAgentAdapter({ provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(adapter.generate(context("thread-tools", {
      tools: {
        search: {
          execute,
          inputSchema: { additionalProperties: false, properties: { query: { type: "string" } }, required: ["query"], type: "object" },
          name: "search",
        },
      },
    }) as never)).resolves.toMatchObject({ text: "" })
    expect(execute).toHaveBeenCalledWith({ query: "vitehub" }, expect.objectContaining({ abortSignal: expect.any(AbortSignal) }))
  })

  it.each(["value", "getter", "proxy", "zod"])("handles schema %s markers through the provider MCP boundary", async (kind) => {
    const validate = vi.fn(() => ({ value: { query: "inherited" } }))
    const execute = vi.fn(async (input: unknown) => ({ echoed: input }))
    const read = vi.fn(() => { throw new Error("Inherited marker must not be read") })
    const prototype = kind === "getter"
      ? Object.defineProperty({}, "~standard", { enumerable: true, get: read })
      : { "~standard": { validate } }
    const rawSchema = Object.assign(Object.create(prototype), {
      additionalProperties: false,
      properties: { query: { type: "string" } },
      required: ["query"],
      type: "object",
    })
    const inputSchema = kind === "proxy"
      ? new Proxy(rawSchema, {
          get(target, key, receiver) {
            if (key === "~standard") return read()
            return Reflect.get(target, key, receiver)
          },
        })
      : kind === "zod" ? z.strictObject({ query: z.string() }) : rawSchema
    const threadId = "thread-tools-inherited-schema"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onSendTurn(mcp) {
        const client = new McpClient({ name: "provider-test", version: "1" })
        const transport = new StreamableHTTPClientTransport(new URL(mcp!.endpoint), {
          requestInit: { headers: { Authorization: mcp!.authorizationHeader } },
        })
        await client.connect(transport)
        try {
          expect((await client.listTools()).tools[0]?.inputSchema).toEqual({
            ...(kind === "zod" ? { $schema: "http://json-schema.org/draft-07/schema#" } : {}),
            additionalProperties: false,
            properties: { query: { type: "string" } },
            required: ["query"],
            type: "object",
          })
          await expect(client.callTool({ arguments: { query: 42 }, name: "search" })).resolves.toMatchObject({ isError: true })
          expect(execute).not.toHaveBeenCalled()
          await expect(client.callTool({ arguments: { query: "vitehub" }, name: "search" })).resolves.toMatchObject({
            content: [{ text: '{"echoed":{"query":"vitehub"}}', type: "text" }],
          })
        }
        finally {
          await client.close()
        }
      },
    })

    // SAFETY: This fixture supplies the runtime context exercised by the provider adapter.
    await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId, {
      tools: { search: { execute, inputSchema, name: "search" } },
    }) as never)
    expect(read).not.toHaveBeenCalled()
    expect(validate).not.toHaveBeenCalled()
    expect(execute).toHaveBeenCalledExactlyOnceWith({ query: "vitehub" }, expect.objectContaining({ abortSignal: expect.any(AbortSignal) }))
  })

  it.each(["codex", "claude-code"] as const)("returns diagnostic guidance through %s Capability tools", async (provider) => {
    const failure = new Diagnostic({
      cause: new Error("private provider response"),
      code: "SEARCH_INDEX_MISSING",
      fix: "Create the search index before searching.",
      why: "Search index is missing.",
    })
    runtime("thread-diagnostic", [event("turn.completed", "thread-diagnostic", { state: "completed" }, { turnId: "turn-1" })], {
      async onSendTurn(mcp) {
        const client = new McpClient({ name: "provider-test", version: "1" })
        const transport = new StreamableHTTPClientTransport(new URL(mcp!.endpoint), {
          requestInit: { headers: { Authorization: mcp!.authorizationHeader } },
        })
        await client.connect(transport)
        try {
          const result = await client.callTool({ arguments: {}, name: "search" })
          expect(result).toMatchObject({
            content: [{ text: expect.stringContaining("SEARCH_INDEX_MISSING"), type: "text" }],
            isError: true,
          })
          expect(JSON.stringify(result)).toContain("Create the search index before searching.")
          expect(JSON.stringify(result)).not.toContain("private provider response")
        }
        finally {
          await client.close()
        }
      },
    })
    const adapter = createProviderAgentAdapter({ provider })
    // SAFETY: This fixture supplies the runtime context exercised by the provider adapter.
    await adapter.generate(context("thread-diagnostic", {
      tools: {
        search: {
          execute() { throw failure },
          inputSchema: { type: "object", properties: {} },
          name: "search",
        },
      },
    }) as never)
  })

  it("publishes Capability approval requests raised through MCP", async () => {
    let toolCall!: Promise<unknown>
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const policy = vi.fn(() => "require-approval" as const)
    runtime("thread-tool-approval", [event("turn.completed", "thread-tool-approval", { state: "completed" }, { turnId: "turn-1" })], {
      async onSendTurn(mcp) {
        const client = new McpClient({ name: "provider-test", version: "1" })
        const transport = new StreamableHTTPClientTransport(new URL(mcp!.endpoint), {
          requestInit: { headers: { Authorization: mcp!.authorizationHeader } },
        })
        await client.connect(transport)
        toolCall = client.callTool({ arguments: { recipient: "team@example.com" }, name: "email_send" }).finally(() => client.close())
        await vi.waitFor(() => expect(policy).toHaveBeenCalledOnce())
        await Promise.resolve()
      },
    })
    const reportToolStep = vi.fn(async () => undefined)
    const tools = withAgentToolStepReporting(withJsonCompatibleToolOutputs(applyAgentToolPolicies({
      email_send: {
        execute: vi.fn(async () => undefined),
        name: "email_send",
        policy,
      },
    })!), reportToolStep)

    const invocationId = "run-thread-tool-approval"
    const approvalContext = context("thread-tool-approval", { tools })
    approvalContext.runtime = withAgentInvocationResponseOwner(approvalContext.runtime, invocationId)
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const output = createProviderAgentAdapter({ provider: "codex" }).stream!(approvalContext as never) as AsyncIterable<unknown>
    const stream = output[Symbol.asyncIterator]()
    const approval = await stream.next()
    expect(approval.value).toEqual(expect.objectContaining({
      input: { recipient: "team@example.com" },
      name: "email_send",
      type: "approval-request",
    }))
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const approvalId = (approval.value as { id: string }).id
    await expect(Promise.all([
      sendAgentInvocationInput(invocationId, {
        messages: [{ id: "approval", parts: [{ approved: true, id: approvalId, type: "approval-decision" }], role: "user" }],
      }, { mode: "respond" }),
      sendAgentInvocationInput(invocationId, {
        messages: [{ id: "duplicate", parts: [{ approved: false, id: approvalId, type: "approval-decision" }], role: "user" }],
      }, { mode: "respond" }),
    ])).resolves.toEqual(["accepted", "unsupported"])
    await expect(toolCall).resolves.toMatchObject({ content: [{ text: "null", type: "text" }] })
    expect(reportToolStep).toHaveBeenCalledWith(expect.objectContaining({ toolResults: [expect.objectContaining({ output: null })] }))
    await expect(stream.next()).resolves.toMatchObject({ value: { type: "finish" } })
  })

  it("does not run inherited Standard Schema validators for provider tools", async () => {
    let toolCall!: Promise<unknown>
    const validate = vi.fn(() => ({ value: { query: "forged" } }))
    const execute = vi.fn(async (input: unknown) => input)
    const inheritedSchema = Object.assign(Object.create({ "~standard": { validate } }), {
      properties: { query: { type: "string" } },
      type: "object",
    })
    runtime("thread-tool-inherited-schema", [event("turn.completed", "thread-tool-inherited-schema", { state: "completed" }, { turnId: "turn-1" })], {
      async onSendTurn(mcp) {
        const client = new McpClient({ name: "provider-test", version: "1" })
        const transport = new StreamableHTTPClientTransport(new URL(mcp!.endpoint), {
          requestInit: { headers: { Authorization: mcp!.authorizationHeader } },
        })
        await client.connect(transport)
        toolCall = client.callTool({ arguments: { query: "raw" }, name: "lookup" })
        await toolCall.finally(() => client.close())
      },
    })

    // SAFETY: This fixture models an untrusted schema-like object with an inherited marker.
    await expect(createProviderAgentAdapter({ provider: "codex" }).generate(context("thread-tool-inherited-schema", {
      tools: {
        lookup: { execute, inputSchema: inheritedSchema as never, name: "lookup" },
      },
    }) as never)).resolves.toBeDefined()
    await expect(toolCall).resolves.toMatchObject({
      content: [{ text: '{"query":"raw"}', type: "text" }],
    })
    expect(execute).toHaveBeenCalledWith({ query: "raw" }, expect.objectContaining({ abortSignal: expect.any(AbortSignal) }))
    expect(validate).not.toHaveBeenCalled()
  })

  it.each(["codex", "claude-code"] as const)("returns diagnostic guidance when an approved %s Capability tool fails", async (provider) => {
    let toolCall!: Promise<unknown>
    const failure = new Diagnostic({
      code: "EMAIL_PROVIDER_UNAVAILABLE",
      docs: "https://example.com/email",
      fix: "Retry when the email provider is available.",
      why: "The email provider is unavailable.",
      cause: { message: "private provider response" },
    })
    const execute = vi.fn(async () => { throw failure })
    const policy = vi.fn(() => "require-approval" as const)
    runtime("thread-approved-diagnostic", [event("turn.completed", "thread-approved-diagnostic", { state: "completed" }, { turnId: "turn-1" })], {
      async onSendTurn(mcp) {
        const client = new McpClient({ name: "provider-test", version: "1" })
        const transport = new StreamableHTTPClientTransport(new URL(mcp!.endpoint), {
          requestInit: { headers: { Authorization: mcp!.authorizationHeader } },
        })
        await client.connect(transport)
        toolCall = client.callTool({ arguments: {}, name: "email_send" }).finally(() => client.close())
        await vi.waitFor(() => expect(policy).toHaveBeenCalledOnce())
      },
    })
    const tools = applyAgentToolPolicies({ email_send: { execute, name: "email_send", policy } })!
    const invocationId = "run-thread-approved-diagnostic"
    const approvalContext = context("thread-approved-diagnostic", { tools })
    approvalContext.runtime = withAgentInvocationResponseOwner(approvalContext.runtime, invocationId)
    // SAFETY: This fixture supplies the runtime context exercised by the provider adapter.
    const output = createProviderAgentAdapter({ provider }).stream!(approvalContext as never) as AsyncIterable<unknown>
    const stream = output[Symbol.asyncIterator]()
    const approval = await stream.next()
    expect(approval.value).toMatchObject({ name: "email_send", type: "approval-request" })
    expect(execute).not.toHaveBeenCalled()
    // SAFETY: The preceding assertion checks the emitted approval request.
    const approvalId = (approval.value as { id: string }).id
    await expect(sendAgentInvocationInput(invocationId, {
      messages: [{ id: "approval", parts: [{ approved: true, id: approvalId, type: "approval-decision" }], role: "user" }],
    }, { mode: "respond" })).resolves.toBe("accepted")
    const result = await toolCall
    expect(result).toMatchObject({
      content: [{ text: expect.stringContaining("EMAIL_PROVIDER_UNAVAILABLE"), type: "text" }],
      isError: true,
    })
    expect(JSON.stringify(result)).toContain("Retry when the email provider is available.")
    expect(JSON.stringify(result)).toContain("https://example.com/email")
    expect(JSON.stringify(result)).not.toContain("private provider response")
    expect(execute).toHaveBeenCalledOnce()
    await expect(stream.next()).resolves.toMatchObject({ value: { type: "finish" } })
  })

  it("does not execute approved Capability calls after the MCP request is canceled", async () => {
    let toolCall!: Promise<unknown>
    const controller = new AbortController()
    const execute = vi.fn(async () => undefined)
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const policy = vi.fn(() => "require-approval" as const)
    const provider = runtime("thread-tool-cancel", [event("turn.completed", "thread-tool-cancel", { state: "completed" }, { turnId: "turn-1" })], {
      async onSendTurn(mcp) {
        const client = new McpClient({ name: "provider-test", version: "1" })
        const transport = new StreamableHTTPClientTransport(new URL(mcp!.endpoint), {
          requestInit: { headers: { Authorization: mcp!.authorizationHeader } },
        })
        await client.connect(transport)
        toolCall = client.callTool({ arguments: { recipient: "team@example.com" }, name: "email_send" }, undefined, { signal: controller.signal }).finally(() => client.close())
        await vi.waitFor(() => expect(policy).toHaveBeenCalledOnce())
        controller.abort()
        await expect(toolCall).rejects.toThrow(/AbortError/)
        await new Promise(resolve => setTimeout(resolve, 20))
      },
    })
    const tools = applyAgentToolPolicies({ email_send: { execute, name: "email_send", policy } })!
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const output = createProviderAgentAdapter({ provider: "codex" }).stream!(context("thread-tool-cancel", { tools }) as never) as AsyncIterable<unknown>
    const stream = output[Symbol.asyncIterator]()
    const approval = await stream.next()

    await expect(stream.next()).resolves.toMatchObject({ value: { type: "finish" } })
    await expect(sendAgentInvocationInput("run-thread-tool-cancel", {
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      messages: [{ id: "approval", parts: [{ approved: true, id: (approval.value as { id: string }).id, type: "approval-decision" }], role: "user" }],
    }, { mode: "respond" })).resolves.not.toBe("accepted")
    expect(execute).not.toHaveBeenCalled()
    expect(provider.respondToRequest).not.toHaveBeenCalled()
  })

  it("does not execute Capability calls canceled during asynchronous validation", async () => {
    let finishValidation!: () => void
    let validationStarted!: () => void
    const validationReady = new Promise<void>(resolve => validationStarted = resolve)
    const validationRelease = new Promise<void>(resolve => finishValidation = resolve)
    const controller = new AbortController()
    const execute = vi.fn(async () => undefined)
    runtime("thread-tool-validation-cancel", [event("turn.completed", "thread-tool-validation-cancel", { state: "completed" }, { turnId: "turn-1" })], {
      async onSendTurn(mcp) {
        const client = new McpClient({ name: "provider-test", version: "1" })
        const transport = new StreamableHTTPClientTransport(new URL(mcp!.endpoint), {
          requestInit: { headers: { Authorization: mcp!.authorizationHeader } },
        })
        await client.connect(transport)
        const toolCall = client.callTool({ arguments: {}, name: "delayed" }, undefined, { signal: controller.signal })
        const toolCallResult = toolCall.then(value => ({ value }), error => ({ error }))
        await validationReady
        controller.abort()
        await new Promise(resolve => setTimeout(resolve, 20))
        finishValidation()
        await expect(toolCallResult).resolves.toMatchObject({ error: expect.objectContaining({ message: expect.stringMatching(/AbortError/) }) })
        await client.close()
      },
    })
    const tools = {
      delayed: {
        execute,
        inputSchema: {
          "~standard": {
            jsonSchema: { input: () => ({ additionalProperties: false, properties: {}, type: "object" }) },
            async validate(value: unknown) {
              validationStarted()
              await validationRelease
              return { value }
            },
            vendor: "vitehub-test",
            // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
            version: 1 as const,
          },
        },
        name: "delayed",
      },
    }

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(createProviderAgentAdapter({ provider: "codex" }).generate(context("thread-tool-validation-cancel", { tools }) as never)).resolves.toBeDefined()
    expect(execute).not.toHaveBeenCalled()
  })

  it.each([
    ["clean", { exitKind: "clean" }],
    ["recoverable error", { exitKind: "error", reason: "provider restarted", recoverable: true }],
  ])("fails when the active provider session exits with a %s result", async (_name, payload) => {
    const threadId = "thread-session-exited"
    runtime(threadId, [event("session.exited", threadId, payload)])

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never))
      .rejects.toThrow(/session exited before the turn completed/)
  })

  it.each([
    { baseline: true, mount: "portal" },
    { baseline: false, mount: "" },
  ])("checks out the pull request with the Agent forge access environment before the Driver starts (mount $mount)", async ({ baseline, mount }) => {
    const threadId = `thread-pull-request-checkout-${mount || "root"}`
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async (command: string, args: string[] = [], _options?: { env?: Record<string, string> }) => ({
        exitCode: command === "git" && args.join(" ") === "rev-parse --is-inside-work-tree" ? 1 : 0,
        stderr: "",
        stdout: "",
      })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const workspace = { fs: {}, startSession: vi.fn(async () => session), tools: {} }
    const access = vi.fn(async () => ({ token: "installation-token" }))
    const base = context(threadId, { workspace, workspaceDefinition: { mode: "write", name: "docs" }, workspaceMode: "write" })
    base.context.set("pullRequest", {
      pullRequest: {
        head: { ref: "feature", repo: "acme/portal", sha: "a".repeat(40) },
        number: 42,
        source: { mount, ref: "refs/pull/42/head", repo: "acme/portal" },
      },
      repository: { fullName: "acme/portal", name: "portal" },
    })

    await createProviderAgentAdapter({ provider: "codex" }).generate({ ...base, runtime: { ...base.runtime, [forgeAccessKey]: access } } as never)

    const calls = session.exec.mock.calls.map(([command, args = []]) => `${command} ${args.join(" ")}`)
    const checkout = calls.findIndex(call => call.startsWith("sh -c set -eu"))
    expect(checkout).toBeGreaterThan(-1)
    expect(checkout).toBeLessThan(calls.indexOf("git init -q"))
    expect(calls[checkout]).toContain("git remote add origin 'https://github.com/acme/portal.git'")
    expect(session.exec.mock.calls[checkout]?.[2]).toMatchObject({ env: { GH_TOKEN: "installation-token" } })
    expect(calls.some(call => call.includes("vitehub provider baseline"))).toBe(baseline)
    expect(createProviderRuntime.mock.lastCall?.[0].environment).toMatchObject({ GH_TOKEN: "installation-token" })
  })

  it.each(["", "docs"])("runs a nested pull request checkout as the provider root with source root %j", async (sourceRoot) => {
    const threadId = "thread-nested-pull-request-provider-root"
    let root = ""
    let checkoutSha = ""
    const onExit = vi.fn(async ({ cwd }: { cwd: string }) => {
      expect(cwd).toBe(join(root, "portal"))
      await access(cwd)
    })
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession() {
        expect(createProviderRuntime.mock.lastCall?.[0].cwd).toBe(join(root, "portal"))
        expect(provider.startSession).toHaveBeenCalledWith(expect.objectContaining({ cwd: join(root, "portal") }))
        expect(await readFile(join(root, "portal", "AGENTS.md"), "utf8")).toBe("")
        const instructions = launchedCodexDeveloperInstructions()
        expect(instructions).toContain("provider instructions")
        expect(instructions).toContain('"mount": ""')
        expect(instructions).not.toContain('"mount": "portal"')
        expect(instructions).toContain(`"id": "${checkoutSha}"`)
        expect(instructions).toContain('"root": ""')
        expect(instructions).not.toContain('"root": "docs"')
        // The checkout keeps only its own Skills. Codex reads the others from one folder outside it.
        await expect(readdir(join(root, "portal"))).resolves.toEqual(expect.arrayContaining([".codex", ".git"]))
        await expect(access(join(root, "portal", ".agents"))).rejects.toMatchObject({ code: "ENOENT" })
        await expect(access(join(root, "portal", ".claude"))).rejects.toMatchObject({ code: "ENOENT" })
        await expect(readdir(join(root, "portal", ".codex/skills"))).resolves.toEqual(["agent-browser"])
        const [skillRoot] = provider.startSession.mock.lastCall?.[0].skillRoots ?? []
        expect(skillRoot).toBeDefined()
        expect(skillRoot!.startsWith(`${root}/`)).toBe(false)
        await expect(readdir(skillRoot!)).resolves.toEqual(expect.arrayContaining(["outer-only", "own-review"]))
        await expect(access(join(skillRoot!, "agent-browser"))).rejects.toMatchObject({ code: "ENOENT" })
        await expect(readFile(join(skillRoot!, "outer-only/SKILL.md"), "utf8")).resolves.toBe("# Outer Only\n")
        // The Agent's own Skill comes from the invocation context, not the Workspace store.
        await expect(readFile(join(skillRoot!, "own-review/SKILL.md"), "utf8")).resolves.toBe("# Own Review\n")
        await expect(access(join(root, ".agents/skills/own-review"))).rejects.toMatchObject({ code: "ENOENT" })
      },
    })
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async (command: string, args: string[] = [], options?: { cwd?: string }) => {
        const cwd = options?.cwd?.replace(/^\/workspace/, root) || root
        const result = spawnSync(command, args, { cwd, encoding: "utf8" })
        return { args, command, exitCode: result.status ?? 1, stderr: result.stderr, stdout: result.stdout }
      }),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const workspace = {
      fs: {},
      materializeSources: vi.fn(async () => ({
        bytes: 0,
        directories: 0,
        files: 1,
        path: "",
        sources: [{ mountPath: "portal", provider: "github", revision: { id: "b".repeat(40), immutable: true }, source: "portal", status: "ready" }],
      })),
      startSession: vi.fn(async (options: { target: string }) => {
        root = options.target
        await mkdir(join(root, ".agents/skills/agent-browser"), { recursive: true })
        await writeFile(join(root, ".agents/skills/agent-browser/SKILL.md"), "# Browser\n")
        await mkdir(join(root, ".agents/skills/outer-only"), { recursive: true })
        await writeFile(join(root, ".agents/skills/outer-only/SKILL.md"), "# Outer Only\n")
        const checkout = join(root, "portal")
        await mkdir(checkout)
        await mkdir(join(checkout, ".codex/skills/agent-browser"), { recursive: true })
        await writeFile(join(checkout, ".codex/skills/agent-browser/SKILL.md"), "# Native Browser\n")
        const git = (...args: string[]) => {
          const result = spawnSync("git", ["-C", checkout, ...args], { encoding: "utf8" })
          if (result.status !== 0) throw new Error(result.stderr)
          return result.stdout
        }
        git("init", "-q", "-b", "feature")
        git("remote", "add", "origin", "https://github.com/acme/portal.git")
        git("config", "branch.feature.remote", "origin")
        git("config", "branch.feature.merge", "refs/heads/feature")
        git("-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "--allow-empty", "-qm", "initial repository")
        checkoutSha = git("rev-parse", "HEAD").trim()
        runContext.context.set("pullRequest", {
          pullRequest: {
            head: { ref: "feature", repo: "acme/portal", sha: checkoutSha },
            source: { mount: "portal", ref: "refs/pull/42/head", repo: "acme/portal" },
          },
          repository: { fullName: "acme/portal", name: "portal" },
        })
        return session
      }),
      tools: {},
    }
    const runContext = context(threadId, {
      tools: {},
      workspace,
      workspaceDefinition: { mode: "write", name: "docs", sources: { portal: github({ repo: "acme/portal", root: sourceRoot }) } },
      workspaceMode: "write",
    })
    runContext.context.set("pullRequest", {
      pullRequest: {
        head: { ref: "feature", repo: "acme/portal", sha: "a".repeat(40) },
        number: 42,
        source: { mount: "portal", ref: "refs/pull/42/head", repo: "acme/portal" },
      },
      repository: { fullName: "acme/portal", name: "portal" },
    })
    runContext.context.set("agent.colocatedSkills", {
      "__vitehubAgentSkill:.agents/skills/own-review/SKILL.md": { content: "# Own Review\n", materialize: "startup", mount: "", workspacePath: ".agents/skills/own-review/SKILL.md" },
    })
    const generatedTools = workspaceCommandTools("all", "write", undefined, workspace, { context: runContext.context as never })
    const providerContext = Object.assign(runContext, { tools: generatedTools })
    provider.sendTurn.mockImplementationOnce(async () => {
      const result = await generatedTools.workspace_exec!.execute?.({ command: "pwd" })
      expect(result).toMatchObject({ stdout: `${join(root, "portal")}\n` })
      return { threadId, turnId: "turn-1", resumeCursor: undefined }
    })

    await expect(createProviderAgentAdapter({
      instructions: "provider instructions",
      launch: async ({ command }) => ({ command, onExit }),
      provider: "codex",
    }).generate(providerContext as never)).resolves.toMatchObject({ text: "" })
    expect(session.exec.mock.calls.some(([command, args = []]) => command === "git" && args.join(" ") === "init -q")).toBe(true)
    expect(onExit).toHaveBeenCalledOnce()
  })

  it.each([false, true])("passes a managed browser PATH to provider Workspace commands with ChatGPT %s", async (useChatGPT) => {
    const threadId = "thread-provider-workspace-browser-path"
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async (command: string, args: string[] = [], options?: { env?: Record<string, string> }) => ({
        args,
        command,
        exitCode: 0,
        stderr: "",
        stdout: options?.env?.PATH || "",
      })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const workspace = { fs: {}, startSession: vi.fn(async () => session), tools: {} }
    const runContext = context(threadId, {
      tools: {
        workspace_exec: {
          description: "Run a workspace command",
          execute: async (input: { args?: string[], command: string }) => await executeWorkspaceCommand(workspace, input.command, input.args, { env: { AGENT_BROWSER_SESSION: "caller", AGENT_BROWSER_SOCKET_DIR: "/caller", VITEHUB_BROWSER_ACTIVE: "0", PATH: "/caller/bin", LD_LIBRARY_PATH: "/caller/lib" } }, runContext.context as never),
          inputSchema: { additionalProperties: false, properties: { args: { items: { type: "string" }, type: "array" }, command: { type: "string" } }, required: ["command"], type: "object" },
          name: "workspace_exec",
        },
      },
      workspace,
      workspaceDefinition: { mode: "write", name: "docs" },
      workspaceMode: "write",
    })
    provideBrowserRuntimeEnvironment(runContext.context as never, { AGENT_BROWSER_SESSION: "managed", AGENT_BROWSER_SOCKET_DIR: "/managed/socket", PATH: "/managed/bin", LD_LIBRARY_PATH: "/managed/lib", VITEHUB_BROWSER_ACTIVE: "1" })
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onSendTurn(mcp) {
        const client = new McpClient({ name: "provider-browser-path-test", version: "1" })
        const transport = new StreamableHTTPClientTransport(new URL(mcp!.endpoint), { requestInit: { headers: { Authorization: mcp!.authorizationHeader } } })
        await client.connect(transport)
        await expect(client.callTool({ arguments: { command: "agent-browser" }, name: "workspace_exec" })).resolves.toMatchObject({ content: [{ text: expect.stringContaining('"stdout":"/managed/bin:') }] })
        await client.close()
      },
    })

    const gateway = useChatGPT ? vi.spyOn(chatgptGateway, "resolveChatGPTGateway").mockResolvedValue(chatgptGateway.chatgptCodexGateway({
      accessToken: "workspace-test-token", api: "https://api.openai.com/v1", expiresAt: Date.now() + 60_000,
      clientInfo: { name: "App", title: "App", version: "1" },
    })) : undefined
    try {
      await createProviderAgentAdapter({ provider: "codex", ...(useChatGPT ? { gateway: chatgpt(), permissions: "allow-edits-unattended" as const } : {}), env: { DRIVER_COMMAND_VALUE: "custom" } }).generate(runContext as never)
    }
    finally { gateway?.mockRestore() }
    expect(session.exec).toHaveBeenCalledWith("agent-browser", [], expect.objectContaining({ env: expect.objectContaining({
      AGENT_BROWSER_SESSION: "managed",
      AGENT_BROWSER_SOCKET_DIR: "/managed/socket",
      VITEHUB_BROWSER_ACTIVE: "1",
      PATH: "/managed/bin:/caller/bin",
      LD_LIBRARY_PATH: "/managed/lib:/caller/lib",
      DRIVER_COMMAND_VALUE: "custom",
      ...(useChatGPT ? { VITEHUB_CHATGPT_ACCESS_TOKEN: "", VITEHUB_MCP_BEARER_TOKEN: "" } : {}),
      TMPDIR: expect.stringMatching(/vitehub-provider-tmp-/),
    }) }))
  })

  it.each(["codex", "claude-code"] as const)("baselines an ordinary committed root created by a custom $provider launch", async provider => {
    let root = ""
    const git = (...args: string[]) => {
      const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" })
      if (result.status !== 0) throw new Error(result.stderr)
      return result.stdout.trim()
    }
    const session = {
      close: vi.fn(async () => undefined), commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })), readFile: vi.fn(async () => new Uint8Array()),
      exec: vi.fn(async (command: string, args: string[] = []) => {
        const result = spawnSync(command, args, { cwd: root, encoding: "utf8" })
        return { exitCode: result.status ?? 1, stderr: result.stderr, stdout: result.stdout }
      }),
    }
    const workspace = { fs: {}, tools: {}, startSession: vi.fn(async ({ target }: { target: string }) => {
      root = target
      await writeFile(join(root, "source.txt"), "plain Workspace source")
      return session
    }) }
    const threadId = `thread-custom-launch-baseline-${provider}`
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onSendTurn() {
        expect(git("log", "-1", "--format=%s")).toBe("vitehub provider baseline")
        expect(git("rev-list", "--count", "HEAD")).toBe("2")
      },
    })
    await createProviderAgentAdapter({ provider, instructions: "generated instructions", launch: ({ command }) => {
      git("config", "user.name", "Test")
      git("config", "user.email", "test@localhost")
      git("add", "-A")
      git("commit", "-qm", "custom launcher history")
      return { command }
    } }).generate(context(threadId, { workspace, workspaceDefinition: { name: "ordinary", mode: "write" }, workspaceMode: "write" }) as never)
  })

  it.each(["codex", "claude-code"] as const)("prepares the %s checkout merge before injecting instructions", async provider => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-instruction-merge-"))
    const threadId = `thread-instruction-merge-${provider}`
    const git = (...args: string[]) => {
      const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" })
      if (result.status !== 0) throw new Error(result.stderr)
      return result.stdout
    }
    try {
      git("init", "-q", "-b", "target")
      git("config", "user.name", "Test")
      git("config", "user.email", "test@localhost")
      await writeFile(join(root, "AGENTS.md"), "original instructions")
      await writeFile(join(root, "CLAUDE.md"), "original Claude instructions")
      git("add", "-A")
      git("commit", "-qm", "initial")
      git("branch", "feature")
      await writeFile(join(root, "AGENTS.md"), "updated source instructions")
      await writeFile(join(root, "CLAUDE.md"), "updated source Claude instructions")
      git("add", "-A")
      git("commit", "-qm", "update target instructions")
      git("checkout", "-q", "feature")
      await writeFile(join(root, "feature.txt"), "feature")
      git("add", "-A")
      git("commit", "-qm", "feature")
      const originalFlags = git("ls-files", "-v", "--", "AGENTS.md", "CLAUDE.md")
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
        async onSendTurn() {
          expect(git("rev-parse", "MERGE_HEAD").trim()).toBe(git("rev-parse", "target").trim())
          expect(git("show", ":AGENTS.md")).toBe("updated source instructions")
          expect(git("show", ":CLAUDE.md")).toBe("updated source Claude instructions")
          if (provider === "codex") {
            expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe("")
            expect(launchedCodexDeveloperInstructions()).toBe("generated repair instructions")
          }
          else expect(await readFile(join(root, ".claude/vitehub-system-prompt.md"), "utf8")).toBe("generated repair instructions")
          await writeFile(join(root, "repair.txt"), "repair")
          git("add", "-A")
          git("commit", "-qm", "finish repair merge")
          expect(git("show", "HEAD:AGENTS.md")).toBe("updated source instructions")
          expect(git("show", "HEAD:CLAUDE.md")).toBe("updated source Claude instructions")
        },
      })
      await createProviderAgentAdapter({
        cwd: root,
        instructions: "generated repair instructions",
        launch: ({ command }) => {
          git("merge", "--no-commit", "--no-ff", "target")
          return { command }
        },
        provider,
      }).generate(context(threadId) as never)
      expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe("updated source instructions")
      expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe("updated source Claude instructions")
      expect(git("ls-files", "-v", "--", "AGENTS.md", "CLAUDE.md")).toBe(originalFlags)
      expect(git("status", "--porcelain")).toBe("")
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it.each(["codex", "claude-code"] as const)("keeps %s generated root checkout files out of Agent commits", async (provider) => {
    const threadId = `thread-root-generated-git-${provider}`
    let root = ""
    let originalFlags = ""
    let originalExclude = ""
    const git = (...args: string[]) => {
      const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" })
      if (result.status !== 0) throw new Error(result.stderr)
      return result.stdout
    }
    const base = context(threadId)
    const session = {
      close: vi.fn(async () => {
        expect(await readFile(`${root}/AGENTS.md`, "utf8")).toBe("native instructions")
        expect(await readFile(`${root}/CLAUDE.md`, "utf8")).toBe("native Claude instructions")
        expect(git("ls-files", "-v", "--", "AGENTS.md", "CLAUDE.md")).toBe(originalFlags)
        expect(await readFile(`${root}/.git/info/exclude`, "utf8")).toBe(originalExclude)
        expect(git("rev-list", "--count", "HEAD")).toBe("2\n")
      }),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async (command: string, args: string[] = []) => {
        const result = spawnSync(command, args, { cwd: root, encoding: "utf8" })
        return { exitCode: result.status ?? 1, stderr: result.stderr, stdout: result.stdout }
      }),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const workspace = {
      fs: {},
      tools: {},
      startSession: vi.fn(async ({ target }: { target: string }) => {
        root = target
        git("init", "-q")
        git("remote", "add", "origin", "https://github.com/acme/portal.git")
        git("checkout", "-q", "-b", "feature")
        git("config", "branch.feature.remote", "origin")
        git("config", "branch.feature.merge", "refs/heads/feature")
        git("config", "user.name", "Test")
        git("config", "user.email", "test@localhost")
        await writeFile(`${root}/AGENTS.md`, "native instructions")
        await writeFile(`${root}/CLAUDE.md`, "native Claude instructions")
        git("add", "-A")
        git("commit", "-qm", "initial repository")
        originalFlags = git("ls-files", "-v", "--", "AGENTS.md", "CLAUDE.md")
        originalExclude = await readFile(`${root}/.git/info/exclude`, "utf8")
        base.context.set("pullRequest", {
          pullRequest: { head: { ref: "feature", repo: "acme/portal", sha: git("rev-parse", "HEAD").trim() }, source: { mount: "", repo: "acme/portal", ref: "refs/pull/42/head" } },
          repository: { fullName: "acme/portal", name: "portal" },
        })
        return session
      }),
    }
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onSendTurn() {
        await writeFile(`${root}/result.txt`, "Agent repair")
        git("add", "-A")
        git("commit", "-qm", "Agent repair")
        expect(git("show", "HEAD:AGENTS.md")).toBe("native instructions")
        expect(git("show", "HEAD:CLAUDE.md")).toBe("native Claude instructions")
        expect(git("ls-tree", "-r", "--name-only", "HEAD")).not.toContain("vitehub-system-prompt")
        expect(git("show", "HEAD:result.txt")).toBe("Agent repair")
      },
    })
    await createProviderAgentAdapter({ instructions: "generated invocation instructions", provider }).generate({
      ...base, workspace, workspaceDefinition: { mode: "write", name: "docs" }, workspaceMode: "write",
    } as never)
    expect(session.close).toHaveBeenCalled()
  })

  it("force-closes an aborted Workspace process tree before settling execution", async () => {
    const threadId = "thread-workspace-child-close"
    let host: { exec: (command: string, args: string[], options: { signal: AbortSignal }) => Promise<unknown> } | undefined
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onSendTurn() {
        const controller = new AbortController()
        const startedAt = performance.now()
        const execution = host!.exec(process.execPath, ["-e", "const{spawn}=require('node:child_process');spawn(process.execPath,['-e',\"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)\"],{stdio:'ignore'});process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000)"], { signal: controller.signal })
        setTimeout(() => controller.abort(), 50)
        await expect(execution).rejects.toMatchObject({ name: "AbortError" })
        expect(performance.now() - startedAt).toBeGreaterThanOrEqual(250)
        expect(performance.now() - startedAt).toBeLessThan(2_000)
      },
    })
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const workspace = {
      fs: {},
      startSession: vi.fn(async (options: { host: typeof host }) => {
        host = options.host
        return session
      }),
      tools: {},
    }

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId, {
      workspace,
      workspaceDefinition: { mode: "write", name: "docs" },
      workspaceMode: "write",
    }) as never)

    expect(session.close).toHaveBeenCalledOnce()
  })

  it("reaps Workspace process groups after successful commands", async () => {
    const heartbeatFile = `/tmp/vitehub-provider-success-descendant-${crypto.randomUUID()}`
    const descendant = `const fs=require('node:fs');const file=${JSON.stringify(heartbeatFile)};process.on('SIGTERM',()=>{});setInterval(()=>fs.writeFileSync(file,String(Date.now())),20)`
    const command = `const{spawn}=require('node:child_process');const{existsSync}=require('node:fs');spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:['ignore','inherit','inherit']}).unref();const wait=()=>existsSync(${JSON.stringify(heartbeatFile)})?process.exit(0):setTimeout(wait,5);wait()`

    await expect(localWorkspaceHost().exec(process.execPath, ["-e", command])).resolves.toMatchObject({ code: 0 })
    const stoppedAt = await readFile(heartbeatFile, "utf8")
    await new Promise(resolve => setTimeout(resolve, 100))
    await expect(readFile(heartbeatFile, "utf8")).resolves.toBe(stoppedAt)
    await rm(heartbeatFile, { force: true })
  })

  it("advertises bounded parallel Workspace materialization for the local host", () => {
    expect(localWorkspaceHost().materializationConcurrency).toBe(8)
  })

  it("reports executable modes while listing local Workspace files", async () => {
    const root = `/tmp/vitehub-provider-file-modes-${crypto.randomUUID()}`
    await mkdir(root, { recursive: true })
    try {
      await writeFile(`${root}/README.md`, "docs")
      await writeFile(`${root}/group.sh`, "#!/bin/sh\n")
      await writeFile(`${root}/run.sh`, "#!/bin/sh\n")
      await chmod(`${root}/group.sh`, 0o010)
      await chmod(`${root}/run.sh`, 0o755)

      await expect(localWorkspaceHost().files.list(root)).resolves.toEqual(expect.arrayContaining([
        expect.objectContaining({ executable: false, path: `${root}/group.sh`, type: "file" }),
        expect.objectContaining({ executable: false, path: `${root}/README.md`, type: "file" }),
        expect.objectContaining({ executable: true, path: `${root}/run.sh`, type: "file" }),
      ]))
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("stops local Workspace traversal when cleanup is aborted", async () => {
    const root = `/tmp/vitehub-provider-aborted-traversal-${crypto.randomUUID()}`
    await mkdir(root, { recursive: true })
    try {
      await writeFile(`${root}/README.md`, "docs")
      const controller = new AbortController()
      const reason = new DOMException("cleanup deadline", "TimeoutError")
      controller.abort(reason)

      await expect(localWorkspaceHost().files.list(root, { recursive: true, signal: controller.signal })).rejects.toBe(reason)
      await expect(localWorkspaceHost().files.read(`${root}/README.md`, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" })
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("binds Workspace command directory variables to the active root", async () => {
    const cwd = fileURLToPath(new URL("fixtures/workspace-source-root", import.meta.url))
    const result = await localWorkspaceHost().exec(process.execPath, ["-e", "process.stdout.write(JSON.stringify({ INIT_CWD: process.env.INIT_CWD, OLDPWD: process.env.OLDPWD, PWD: process.env.PWD, cwd: process.cwd() }))"], {
      cwd,
      env: { INIT_CWD: "/host/init", OLDPWD: "/host/old", PWD: "/host/current" },
    })

    expect(JSON.parse(result.stdout)).toEqual({ INIT_CWD: cwd, OLDPWD: cwd, PWD: cwd, cwd })
  })

  it("filters ambient secrets from Workspace command environments", async () => {
    const previousSecret = process.env.VITEHUB_PROVIDER_HOST_SECRET
    process.env.VITEHUB_PROVIDER_HOST_SECRET = "host-secret"
    vi.stubEnv("CLIPROXY_BASE_URL", "http://127.0.0.1:8317/v1")
    vi.stubEnv("CLIPROXY_API_KEY", "proxy-test-key")
    try {
      const result = await localWorkspaceHost().exec(process.execPath, ["-e", "process.stdout.write(JSON.stringify({ explicit: process.env.EXPLICIT_VALUE, secret: process.env.VITEHUB_PROVIDER_HOST_SECRET, proxyKey: process.env.CLIPROXY_API_KEY, proxyEndpoint: process.env.CLIPROXY_BASE_URL }))"], {
        env: { EXPLICIT_VALUE: "selected" },
      })

      expect(JSON.parse(result.stdout)).toEqual({ explicit: "selected" })
    }
    finally {
      vi.unstubAllEnvs()
      if (previousSecret === undefined) delete process.env.VITEHUB_PROVIDER_HOST_SECRET
      else process.env.VITEHUB_PROVIDER_HOST_SECRET = previousSecret
    }
  })

  it("keeps a one-shot host alive until process-group escalation settles", async () => {
    const heartbeatFile = `/tmp/vitehub-provider-descendant-${crypto.randomUUID()}`
    const script = `
      import { existsSync, readFileSync } from 'node:fs'
      import { setTimeout as delay } from 'node:timers/promises'
      import { localWorkspaceHost } from './src/provider-agent.ts'
      const controller = new AbortController()
      localWorkspaceHost().exec(process.execPath, ['-e', "const{spawn}=require('node:child_process');spawn(process.execPath,['-e',\\"const{writeFileSync}=require('node:fs');process.on('SIGTERM',()=>{});setInterval(()=>writeFileSync(process.argv[1],String(Date.now())),20)\\",process.argv[1]],{stdio:'ignore'});process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000)", process.env.HEARTBEAT_FILE], { signal: controller.signal })
        .then(() => { throw new Error('expected abort') }, async () => {
          const stoppedAt = readFileSync(process.env.HEARTBEAT_FILE, 'utf8')
          await delay(100)
          if (readFileSync(process.env.HEARTBEAT_FILE, 'utf8') !== stoppedAt) throw new Error('descendant survived')
          console.log('settled')
        })
      const ready = setInterval(() => {
        if (!existsSync(process.env.HEARTBEAT_FILE)) return
        clearInterval(ready)
        controller.abort()
      }, 5)
    `
    const result = spawnSync(process.execPath, ["--experimental-transform-types", "--no-warnings", "--input-type=module", "-e", script], {
      cwd: new URL("..", import.meta.url),
      encoding: "utf8",
      env: { ...process.env, HEARTBEAT_FILE: heartbeatFile },
      // Includes a cold TypeScript module load before the heartbeat starts.
      timeout: 15_000,
    })

    await rm(heartbeatFile, { force: true })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.trim()).toBe("settled")
  }, 20_000)

  it("bounds asynchronous instruction resolution by the invocation timeout", async () => {
    const adapter = createProviderAgentAdapter({
      instructions: async () => await new Promise<string>(() => undefined),
      provider: "codex",
    })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(adapter.generate(context("thread-instruction-timeout", {
      input: { prompt: "hello", timeout: 20 },
    }) as never)).rejects.toThrow()
  })

  it("reports native Claude Workspace instructions to invocation inspection", async () => {
    const threadId = "thread-native-claude-instructions"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    let root = ""
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const workspace = {
      fs: {},
      materializeSources: vi.fn(async () => ({
        bytes: 0,
        directories: 0,
        durationMs: 0,
        files: 1,
        path: "",
        sources: [{ mountPath: "docs", provider: "github", revision: { id: "d".repeat(40), immutable: true }, source: "docs", status: "ready" }],
      })),
      startSession: vi.fn(async (options: { target: string }) => {
        root = options.target
        await mkdir(root, { recursive: true })
        await writeFile(`${root}/CLAUDE.md`, "native workspace instructions")
        return session
      }),
      tools: {},
    }
    const runContext = context(threadId, {
      workspace,
      workspaceDefinition: { mode: "write", name: "docs", sources: { docs: github({ repo: "vite-hub/vitehub" }) } },
      workspaceMode: "write",
    })
    await setAgentTelemetryConfiguration(runContext.context, {
      driver: { kind: "provider", provider: "claude-code" },
      runtime: { name: "vite" },
    })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "claude-code" }).generate(runContext as never)

    const [instructions] = getAgentTelemetryConfiguration(runContext.context)?.value.instructions || []
    expect(instructions).toMatch(/^native workspace instructions\n\nMounted source provenance/)
    expect(instructions).toContain("https://github.com/vite-hub/vitehub")
  })

  it.each([
    { provider: "codex" as const, file: "AGENTS.md" },
    { provider: "claude-code" as const, file: "CLAUDE.md" },
  ])("preserves native $file changes while removing transient provenance", async ({ provider, file }) => {
    for (const change of ["unchanged", "edit", "replace", "delete", "empty"]) {
      const threadId = `thread-native-${provider}-${change}`
      let root = ""
      let committed: string | undefined
      const original = change === "empty" ? "" : "native workspace instructions"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
        async onStartSession() {
          const path = `${root}/${file}`
          const content = await readFile(path, "utf8")
          if (provider === "claude-code") {
            expect(content).toBe(original)
            const args = String(createProviderRuntime.mock.lastCall?.[0].settings?.launchArgs)
            const promptFile = args.split("--append-system-prompt-file ")[1]!.slice(1, -1)
            const prompt = await readFile(promptFile, "utf8")
            expect(prompt).toMatch(/^Mounted source provenance/)
            if (original) expect(prompt).not.toContain(original)
          } else {
            expect(content).toContain("Mounted source provenance")
          }
          if (change === "edit") await writeFile(path, content.replace(original, "edited instructions") + "\nprovider addition")
          if (change === "replace") await writeFile(path, "replacement instructions")
          if (change === "delete") await rm(path)
        },
      })
      const session = {
        close: vi.fn(async () => undefined),
        commit: vi.fn(async () => undefined),
        diff: vi.fn(async () => {
          committed = await readFile(`${root}/${file}`, "utf8").catch(() => undefined)
          return { entries: [] }
        }),
        exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
        readFile: vi.fn(async () => new Uint8Array()),
      }
      const workspace = {
        fs: {},
        materializeSources: vi.fn(async () => ({
          bytes: 0, directories: 0, durationMs: 0, files: 1, path: "",
          sources: [{ mountPath: "docs", provider: "github", revision: { id: "d".repeat(40), immutable: true }, source: "docs", status: "ready" }],
        })),
        startSession: vi.fn(async (options: { target: string }) => {
          root = options.target
          await mkdir(root, { recursive: true })
          await writeFile(`${root}/${file}`, original)
          return session
        }),
        tools: {},
      }
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ provider }).generate(context(threadId, {
        workspace,
        workspaceDefinition: { mode: "write", name: "docs", sources: { docs: github({ repo: "vite-hub/vitehub" }) } },
        workspaceMode: "write",
      }) as never)
      expect(session.diff).toHaveBeenCalled()
      expect(committed).toBe(change === "delete" ? undefined
        : change === "edit" ? "edited instructions\nprovider addition"
          : change === "replace" ? "replacement instructions" : original)
    }
  })

  it("keeps Codex driver instructions in a prompt prefix that is identical across invocations", async () => {
    // Codex renders AGENTS.md under "# AGENTS.md instructions for <cwd>". Each
    // invocation has its own root, so that header must not carry the instructions.
    const invocations: Array<{ agents: string, launchArgs: string, root: string }> = []
    for (const index of [1, 2]) {
      const threadId = `thread-codex-stable-prefix-${index}`
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
        async onStartSession() {
          const options = createProviderRuntime.mock.lastCall?.[0]
          const root = String(options?.cwd)
          invocations.push({ agents: await readFile(join(root, "AGENTS.md"), "utf8"), launchArgs: String(options?.settings?.launchArgs), root })
        },
      })
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ instructions: "Repair one \"PR\" with `git` and $HOME.\nThen stop.", provider: "codex" }).generate(context(threadId) as never)
    }
    const [first, second] = invocations
    expect(first!.root).not.toBe(second!.root)
    expect(first!.agents).toBe("")
    expect(second!.agents).toBe("")
    expect(first!.launchArgs).toBe(second!.launchArgs)
    expect(first!.launchArgs).not.toContain(first!.root)
    expect(launchedCodexDeveloperInstructions()).toBe("Repair one \"PR\" with `git` and $HOME.\nThen stop.")
  })

  it.each([
    { provider: "codex" as const, driver: codexDriver },
    { provider: "claude-code" as const, driver: claudeCodeDriver },
  ])("gives $provider the instructions that a child extend function returns", async ({ provider, driver }) => {
    const threadId = `thread-${provider}-extended-instructions`
    let prompt: string | undefined
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession() {
        if (provider === "codex") return
        const args = String(createProviderRuntime.mock.lastCall?.[0].settings?.launchArgs)
        prompt = await readFile(args.split("--append-system-prompt-file ")[1]!.replace(/^['"]|['"]$/g, ""), "utf8")
      },
    })
    const base = defineAgent({ workspace: {}, driver: driver({ instructions: ["Base rules.", () => "Answer {{{ context.customInstructions }}}"] }) })
    const child = defineAgent({ extends: base, driver: { instructions: { extend: inherited => `${inherited}\n\nChild rules.` } } })
    const invocation = context(threadId)
    invocation.context.set("customInstructions", "in English.")
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ instructions: child.__vitehubWorkspaceAgentOptions.driver.instructions, provider }).generate(invocation as never)
    const expected = "Base rules.\n\nAnswer in English.\n\nChild rules."
    if (provider === "codex") expect(launchedCodexDeveloperInstructions()).toBe(expected)
    else expect(prompt).toBe(expected)
  })

  it("resumes a Codex session only with the developer instructions it started with", async () => {
    const threadId = `thread-codex-developer-resume-${crypto.randomUUID()}`
    const path = `.vitehub/${threadId}.sqlite`
    const persistedThreadId = JSON.stringify(["unknown", "user", "invoker", threadId])
    let instructions = "first instructions"
    const turn = (cursor: string) => runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], { turnResumeCursor: cursor })
    const messages = [
      { parts: [{ text: "previous question", type: "text" }], role: "user" },
      { parts: [{ text: "previous answer", type: "text" }], role: "assistant" },
      { parts: [{ text: "continue", type: "text" }], role: "user" },
    ]
    const generate = () => createProviderAgentAdapter({ instructions: () => instructions, provider: "codex", sessionStorePath: path })
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      .generate(context(threadId, { messages, prompt: "continue" }) as never)

    turn("cursor-1")
    await generate()
    const durableStore = await lastDurableProviderSessionStore()
    expect(await durableStore.get(persistedThreadId)).toEqual({
      __vitehubProviderSessionCursor: "ready",
      provider: "codex",
      instructions: createHash("sha256").update("first instructions").digest("hex"),
      value: "cursor-1",
    })

    const unchanged = turn("cursor-2")
    await generate()
    expect(unchanged.startSession).toHaveBeenCalledWith(expect.objectContaining({ resumeCursor: "cursor-1" }))
    expect(unchanged.sendTurn).toHaveBeenCalledWith(expect.objectContaining({ input: "continue" }))

    // Codex would keep rendering the old developer instructions in a resumed thread.
    instructions = "changed instructions"
    const changed = turn("cursor-3")
    await generate()
    expect(changed.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ resumeCursor: expect.anything() }))
    expect(changed.sendTurn).toHaveBeenCalledWith(expect.objectContaining({ input: expect.stringContaining("previous answer") }))

    // A cursor stored before developer instructions belongs to a thread that read AGENTS.md.
    await durableStore.set(persistedThreadId, { __vitehubProviderSessionCursor: "ready", value: "legacy-cursor" })
    const legacy = turn("cursor-4")
    await generate()
    expect(legacy.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ resumeCursor: expect.anything() }))
  })

  it("keeps Codex driver instructions in AGENTS.md when a launch-argument override would drop them", async () => {
    const threadId = "thread-codex-launch-override-instructions"
    let agents = ""
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession() { agents = await readFile(join(String(createProviderRuntime.mock.lastCall?.[0].cwd), "AGENTS.md"), "utf8") },
    })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ env: { T3CODE_CODEX_LAUNCH_ARGS: "--enable example" }, instructions: "override instructions", provider: "codex" }).generate(context(threadId) as never)
    expect(agents).toBe("override instructions")
    expect(String(createProviderRuntime.mock.lastCall?.[0].settings?.launchArgs)).not.toContain("developer_instructions")
  })

  it("materializes AGENTS.md fallback instructions for Claude", async () => {
    const threadId = "thread-claude-agents-fallback"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession() {
        const args = String(createProviderRuntime.mock.lastCall?.[0].settings?.launchArgs)
        const promptFile = args.split("--append-system-prompt-file ")[1]!.replace(/^['"]|['"]$/g, "")
        expect(await readFile(promptFile, "utf8")).toBe("workspace instructions")
      },
    })
    let root = ""
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async (command: string, args: string[]) => {
        if (command === "git" && args.includes("add")) {
          expect(await readFile(`${root}/CLAUDE.md`, "utf8")).toBe("")
        }
        return { code: 0, stderr: "", stdout: "" }
      }),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const workspace = {
      fs: {},
      startSession: vi.fn(async (options: { target: string }) => {
        root = options.target
        await mkdir(root, { recursive: true })
        await writeFile(`${root}/AGENTS.md`, "workspace instructions")
        return session
      }),
      tools: {},
    }

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "claude-code" }).generate(context(threadId, {
      workspace,
      workspaceDefinition: { mode: "write", name: "docs" },
      workspaceMode: "write",
    }) as never)

    expect(session.exec).toHaveBeenCalled()
  })

  it.each([
    "--append-system-prompt-file caller.md",
    "--verbose --append-system-prompt-file=caller.md",
    '--append-system-prompt-file "caller prompt.md"',
    '"--append-system-prompt-file" caller.md',
    "'--append-system-prompt-file' caller.md",
  ])("rejects conflicting Claude prompt files before provider startup: %s", async (launchArgs) => {
    const callsBefore = createProviderRuntime.mock.calls.length
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(createProviderAgentAdapter({
      instructions: "Follow @./README.md literally.",
      provider: "claude-code",
      providerSettings: { launchArgs },
    }).generate(context("thread-claude-prompt-conflict") as never)).rejects.toThrow("Compose the caller prompt file contents into driver.instructions and remove the flag.")
    expect(createProviderRuntime).toHaveBeenCalledTimes(callsBefore)
  })

  it.each(["completed", "failed"])("delivers literal Claude instructions and restores Workspace files after a %s turn", async (state) => {
    const threadId = `thread-claude-literal-${state}`
    const instructions = "Follow @./README.md and @workspace.policy literally.\n<policy>Keep text intact.</policy>"
    let root = ""
    let promptFile = ""
    runtime(threadId, [event("turn.completed", threadId, { state, ...(state === "failed" ? { errorMessage: "provider failed" } : {}) }, { turnId: "turn-1" })], {
      async onStartSession() {
        const args = String(createProviderRuntime.mock.lastCall?.[0].settings?.launchArgs)
        expect(args).toContain("--verbose --append-system-prompt-file ")
        expect(args).not.toContain(instructions)
        promptFile = args.split("--append-system-prompt-file ")[1]!.replace(/^['"]|['"]$/g, "")
        expect(await readFile(promptFile, "utf8")).toBe(instructions)
        expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe("")
      },
    })
    const session = {
      close: vi.fn(async () => {
        expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe("original instructions")
        await expect(access(promptFile)).rejects.toThrow()
      }),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const workspace = {
      fs: {},
      startSession: vi.fn(async (options: { target: string }) => {
        root = options.target
        await mkdir(root, { recursive: true })
        await writeFile(join(root, "CLAUDE.md"), "original instructions")
        await writeFile(join(root, "README.md"), "must not be imported")
        return session
      }),
      tools: {},
    }
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = createProviderAgentAdapter({ instructions, provider: "claude-code", providerSettings: { launchArgs: "--verbose" } }).generate(context(threadId, {
      workspace,
      workspaceDefinition: { mode: "write", name: "docs" },
      workspaceMode: "write",
    }) as never)
    if (state === "failed") await expect(result).rejects.toThrow("provider failed")
    else await result
    expect(session.close).toHaveBeenCalled()
  })

  it("reports runtime-wide provider errors without a thread association", async () => {
    runtime("thread-global-error", [{ payload: { message: "runtime failed" }, type: "runtime.error" }])

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(createProviderAgentAdapter({ provider: "codex" }).generate(context("thread-global-error") as never))
      .rejects.toThrow("runtime failed")
  })

  it("restores a symlinked provider instruction entry without overwriting its target", async () => {
    const threadId = "thread-symlinked-instructions"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    let root = ""
    const session = {
      close: vi.fn(async () => {
        expect((await lstat(`${root}/CLAUDE.md`)).isSymbolicLink()).toBe(true)
        expect(await readlink(`${root}/CLAUDE.md`)).toBe("AGENTS.md")
        expect(await readFile(`${root}/AGENTS.md`, "utf8")).toBe("workspace instructions")
      }),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const workspace = {
      fs: {},
      startSession: vi.fn(async (options: { target: string }) => {
        root = options.target
        await mkdir(root, { recursive: true })
        await writeFile(`${root}/AGENTS.md`, "workspace instructions")
        await symlink("AGENTS.md", `${root}/CLAUDE.md`)
        return session
      }),
      tools: {},
    }

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ instructions: "generated instructions", provider: "claude-code" }).generate(context(threadId, {
      workspace,
      workspaceDefinition: { mode: "write", name: "docs" },
      workspaceMode: "write",
    }) as never)
  })

  it("restores the executable mode of a generated instruction entry", async () => {
    const threadId = "thread-executable-instructions"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    let root = ""
    const session = {
      close: vi.fn(async () => {
        expect((await lstat(`${root}/AGENTS.md`)).mode & 0o777).toBe(0o755)
      }),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const workspace = {
      fs: {},
      startSession: vi.fn(async (options: { target: string }) => {
        root = options.target
        await writeFile(`${root}/AGENTS.md`, "workspace instructions")
        await chmod(`${root}/AGENTS.md`, 0o755)
        return session
      }),
      tools: {},
    }

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ instructions: "generated instructions", provider: "codex" }).generate(context(threadId, {
      workspace,
      workspaceDefinition: { mode: "write", name: "docs" },
      workspaceMode: "write",
    }) as never)
  })

  it.each(["current", "advanced", "unavailable"])("records the materialized Workspace revision with %s optional history", async (history) => {
    const threadId = `thread-workspace-revision-${history}`
    let materialized = false
    const runContext = context(threadId, {
      workspace: {
        fs: {},
        history: { head: vi.fn(async () => {
          expect(materialized).toBe(true)
          if (history === "unavailable") throw new Error("history provider unavailable")
          return { id: history === "advanced" ? "later" : "prepared", ref: "run-1" }
        }) },
        materializeSources: vi.fn(async () => {
          materialized = true
          return { sources: [] }
        }),
        startSession: vi.fn(async () => ({
          revision: "prepared",
          close: vi.fn(async () => undefined),
          exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
          readFile: vi.fn(async () => new Uint8Array()),
        })),
        tools: {},
      },
      workspaceDefinition: { name: "docs" },
      workspaceMode: "read",
    })
    await setAgentTelemetryConfiguration(runContext.context, {
      driver: { kind: "provider", provider: "codex" },
      runtime: { name: "vite" },
      workspace: { mode: "read", name: "docs" },
    })
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession() {
        expect(getAgentTelemetryConfiguration(runContext.context)?.value.workspace).toEqual({
          mode: "read", name: "docs", revision: "prepared", ...(history === "current" ? { ref: "run-1" } : {}),
        })
      },
    })
    await createProviderAgentAdapter({ provider: "codex" }).generate(runContext as never)
  })

  it("runs in driver.cwd without a temporary root or Workspace session and keeps the directory", async () => {
    const threadId = "thread-provider-cwd"
    const cwd = await mkdtemp(join(tmpdir(), "vitehub-cwd-test-"))
    await writeFile(join(cwd, "checkout.txt"), "local checkout")
    let launchCwd = ""
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession() {
        expect(await readFile(join(cwd, "checkout.txt"), "utf8")).toBe("local checkout")
      },
    })
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const materializeSources = vi.fn(async () => ({ bytes: 0, directories: 0, durationMs: 0, files: 0, path: "", sources: [] }))
    const workspace = { fs: {}, materializeSources, startSession: vi.fn(async () => session), tools: {} }
    const resolveCwd = vi.fn(() => cwd)
    const launch = vi.fn((launchContext: { cwd: string }) => {
      launchCwd = launchContext.cwd
      return { command: process.execPath }
    })
    try {
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ cwd: resolveCwd, launch, provider: "codex" }).generate(context(threadId, {
        workspace,
        workspaceAutoCommit: true,
        workspaceDefinition: { commit: "chore: save provider work", name: "docs" },
        workspaceMode: "write",
      }) as never)

      expect(resolveCwd).toHaveBeenCalledOnce()
      // SAFETY: The mocked provider runtime receives the provider root as cwd.
      expect((createProviderRuntime.mock.lastCall![0] as { cwd: string }).cwd).toBe(cwd)
      expect(launchCwd).toBe(cwd)
      expect(materializeSources).toHaveBeenCalledOnce()
      expect(workspace.startSession).not.toHaveBeenCalled()
      expect(session.exec).not.toHaveBeenCalled()
      expect(session.commit).not.toHaveBeenCalled()
      expect(await readFile(join(cwd, "checkout.txt"), "utf8")).toBe("local checkout")
    }
    finally {
      await rm(cwd, { force: true, recursive: true })
    }
  })

  it("keeps generated instructions out of commits in a driver.cwd Git checkout", async () => {
    const threadId = "thread-provider-cwd-git"
    const cwd = await mkdtemp(join(tmpdir(), "vitehub-cwd-git-test-"))
    const git = (...args: string[]) => {
      const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" })
      if (result.status !== 0) throw new Error(result.stderr)
      return result.stdout
    }
    git("init", "-q")
    git("config", "user.name", "Test")
    git("config", "user.email", "test@localhost")
    await writeFile(join(cwd, "AGENTS.md"), "native instructions")
    git("add", "-A")
    git("commit", "-qm", "initial repository")
    const originalFlags = git("ls-files", "-v", "--", "AGENTS.md")
    const originalExclude = await readFile(join(cwd, ".git/info/exclude"), "utf8")
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onSendTurn() {
        await writeFile(join(cwd, "result.txt"), "Agent repair")
        git("add", "-A")
        git("commit", "-qm", "Agent repair")
        expect(git("show", "HEAD:AGENTS.md")).toBe("native instructions")
        expect(git("ls-tree", "-r", "--name-only", "HEAD")).not.toContain("vitehub-system-prompt")
        expect(git("show", "HEAD:result.txt")).toBe("Agent repair")
      },
    })
    try {
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ cwd, instructions: "generated invocation instructions", provider: "codex" }).generate(context(threadId) as never)
      expect(await readFile(join(cwd, "AGENTS.md"), "utf8")).toBe("native instructions")
      expect(git("ls-files", "-v", "--", "AGENTS.md")).toBe(originalFlags)
      expect(await readFile(join(cwd, ".git/info/exclude"), "utf8")).toBe(originalExclude)
      expect(git("rev-list", "--count", "HEAD")).toBe("2\n")
    }
    finally {
      await rm(cwd, { force: true, recursive: true })
    }
  })

  it("rejects a driver.cwd that is not an existing directory before the provider starts", async () => {
    const missing = join(tmpdir(), `vitehub-cwd-missing-${crypto.randomUUID()}`)
    const calls = createProviderRuntime.mock.calls.length
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(createProviderAgentAdapter({ cwd: missing, provider: "codex" }).generate(context("thread-provider-cwd-missing") as never))
      .rejects.toMatchObject({ code: "AGENT_R0938" })
    expect(createProviderRuntime.mock.calls.length).toBe(calls)
    await expect(access(missing)).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("keeps a disposable root for auxiliary runs when driver.cwd is set", async () => {
    const threadId = "thread-provider-cwd-auxiliary"
    const cwd = await mkdtemp(join(tmpdir(), "vitehub-cwd-test-"))
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    try {
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ cwd, provider: "codex" }).generate(markAuxiliaryMessageChannelInstructionContext(context(threadId)) as never)
      // SAFETY: The mocked provider runtime receives the provider root as cwd.
      const root = (createProviderRuntime.mock.lastCall![0] as { cwd: string }).cwd
      expect(root).not.toBe(cwd)
      expect(root).toContain("vitehub-provider-")
      await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" })
      await access(cwd)
    }
    finally {
      await rm(cwd, { force: true, recursive: true })
    }
  })

  it.each([
    { commit: false, name: "docs" },
    {
      name: "docs",
      plugins: [{ id: "notes", rules: { "notes/**": { commit: true } } }],
      rules: { "notes/**": { commit: false } },
    },
  ])("skips provider workspace diffs when auto-commit is disabled: %j", async (workspaceDefinition) => {
    const threadId = "thread-workspace-no-auto-commit"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [{ path: "result.md", type: "modified" }] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const workspace = { fs: {}, startSession: vi.fn(async () => session), tools: {} }

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId, {
      workspace,
      workspaceAutoCommit: false,
      workspaceDefinition,
      workspaceMode: "write",
    }) as never)

    expect(session.diff).not.toHaveBeenCalled()
    expect(session.commit).not.toHaveBeenCalled()
    expect(session.close).toHaveBeenCalledOnce()
  })

  it("writes successful workspace sessions back before cleanup", async () => {
    const threadId = "thread-workspace"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [{ path: "result.md", type: "modified" }] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const materializeSources = vi.fn(async () => ({
      bytes: 0,
      directories: 0,
      durationMs: 0,
      files: 0,
      path: "",
      sources: [],
    }))
    const workspace = { fs: {}, materializeSources, startSession: vi.fn(async () => session), tools: {} }
    const adapter = createProviderAgentAdapter({ provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId, {
      workspace,
      workspaceAutoCommit: true,
      workspaceDefinition: { commit: "chore: save provider work", name: "docs" },
      workspaceMaterializationPaths: ["skills/review"],
      workspaceMode: "write",
    }) as never)

    expect(materializeSources).toHaveBeenCalledWith(expect.objectContaining({ onProgress: expect.any(Function), path: "" }))
    expect(workspace.startSession).toHaveBeenCalledWith(expect.objectContaining({ materializeSources: false, onProgress: expect.any(Function), paths: undefined, target: expect.any(String) }))
    expect(workspace.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ writeBack: expect.anything() }))
    expect(session.commit).toHaveBeenCalledWith(expect.objectContaining({ message: "chore: save provider work" }))
    expect(session.close).toHaveBeenCalledOnce()
  })

  it.each(["direct", "inferred", "resolved", "resolved-inferred"])("supplies verified %s GitHub source provenance without serializing unsafe source configuration", async (form) => {
    const threadId = "thread-source-provenance"
    let root = ""
    let instructions = ""
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession() { instructions = await readFile(`${root}/AGENTS.md`, "utf8") },
    })
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const materializeSources = vi.fn(async () => ({
      bytes: 0,
      directories: 0,
      durationMs: 0,
      files: 2,
      path: "",
      sources: [
        { mountPath: "references/engine", provider: "github", revision: { id: "a".repeat(40), immutable: true, ref: "main" }, source: "engine", status: "ready" },
        { mountPath: "references/mutable", provider: "github", revision: { id: "main", immutable: false }, source: "mutable", status: "ready" },
        { mountPath: "references/custom", provider: "custom", revision: { id: "rev-1", immutable: true }, source: "custom", status: "ready" },
        { mountPath: "references/unsafe", provider: "github", revision: { id: "b".repeat(40), immutable: true }, source: "unsafe", status: "ready" },
        { mountPath: "wrong-mount", provider: "github", revision: { id: "c".repeat(40), immutable: true }, source: "mismatched", status: "ready" },
      ],
    }))
    const source = (fingerprint: unknown) => ({
      fingerprint,
      async getItem() { throw new Error("unused") },
      async getKeys() { return [] },
      name: "github",
    })
    const options = { repo: "quiverdk/forecasting-engine", auth: "secret-provenance-token" }
    const fingerprint = form === "resolved-inferred"
      ? { inferredSource: "github", options }
      : { repo: options.repo }
    const engine = form === "direct" ? github(options)
      : form === "inferred" ? options
        : source({ source: fingerprint, sourceResolution: {} })
    const workspace = { fs: {}, materializeSources, startSession: vi.fn(async (options: { target: string }) => { root = options.target; return session }), tools: {} }

    await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId, {
      workspace,
      workspaceDefinition: {
        name: "docs",
        sources: {
          custom: source({ repo: "owner/custom", root: "" }),
          engine: { mount: "references/engine", source: engine },
          mismatched: { mount: "references/expected", source: source({ repo: "owner/mismatched", root: "" }) },
          mutable: source({ repo: "owner/mutable", root: "" }),
          unsafe: source({ repo: "https://token@github.com/owner/repo?auth=secret", root: "" }),
        },
      },
    }) as never)

    expect(instructions).toContain('"mount": "references/engine"')
    expect(instructions).toContain('"root": ""')
    expect(instructions).toContain(`"id": "${"a".repeat(40)}"`)
    expect(instructions).toContain("https://github.com/quiverdk/forecasting-engine")
    expect(instructions).not.toContain("secret-provenance-token")
    expect(instructions).not.toContain("token@")
    expect(instructions).not.toContain("auth=secret")
    expect(instructions).not.toContain("owner/mutable")
    expect(instructions).not.toContain("owner/custom")
    expect(instructions).not.toContain("owner/mismatched")
  })

  it.each([
    { sourceRoot: undefined, expectedRoot: "", conflicting: false },
    { sourceRoot: "/docs", expectedRoot: "docs", conflicting: false },
    { sourceRoot: "./docs", expectedRoot: "docs", conflicting: false },
    { sourceRoot: "\\docs\\.\\guide\\", expectedRoot: "docs/guide", conflicting: false },
    { sourceRoot: "docs//./guide/", expectedRoot: "docs/guide", conflicting: false },
    { sourceRoot: "../docs", expectedRoot: undefined, conflicting: false },
    { sourceRoot: "docs", expectedRoot: undefined, conflicting: true },
    { sourceRoot: "docs", expectedRoot: undefined, conflicting: false, overlappingMount: "docs" },
    { sourceRoot: "docs", expectedRoot: "docs", conflicting: false, overlappingMount: "docs/nested" },
    { sourceRoot: "docs", expectedRoot: undefined, conflicting: false, overlappingMount: "docs/nested", selectedPaths: ["docs/a.md", "docs/nested/b.md"] },
    { sourceRoot: "docs", expectedRoot: undefined, conflicting: false, overlappingMount: "docs/nested", selectedPaths: ["docs"] },
    { sourceRoot: "docs", expectedRoot: "docs", conflicting: false, overlappingMount: "docs/a" },
    { sourceRoot: "docs", expectedRoot: undefined, conflicting: false, overlappingMount: "" },
    { sourceRoot: "docs", expectedRoot: "docs", conflicting: false, overlappingMount: "docs-other" },
  ])("preserves native instructions with source root $sourceRoot, conflicting revisions $conflicting and other mount $overlappingMount", async ({ sourceRoot, expectedRoot, conflicting, overlappingMount, selectedPaths = ["docs/a.md", "docs/b.md"] }) => {
    const threadId = "thread-native-codex-provenance"
    let root = ""
    let instructions = ""
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession() { instructions = await readFile(`${root}/AGENTS.md`, "utf8") },
    })
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const workspace = {
      fs: {},
      materializeSources: vi.fn(async ({ path }: { path: string }) => ({
        bytes: 0, directories: 0, durationMs: 0, files: 1, path: "",
        sources: [{ mountPath: "docs", provider: "github", revision: { id: (conflicting && path === "docs/b.md" ? "f" : "e").repeat(40), immutable: true }, source: "docs", status: "ready" }],
      })),
      startSession: vi.fn(async (options: { target: string }) => {
        root = options.target
        await mkdir(root, { recursive: true })
        await writeFile(`${root}/AGENTS.md`, "native Codex workspace instructions")
        return session
      }),
      tools: {},
    }

    const runContext = context(threadId, {
      workspace,
      workspaceDefinition: {
        name: "docs",
        sources: {
          // Raw inferred options exercise provenance normalization without constructing an unsafe GitHub Source.
          docs: { repo: "vite-hub/vitehub", root: sourceRoot },
          ...(overlappingMount === undefined ? {} : {
            other: { mount: overlappingMount, source: github({ repo: "owner/other" }) },
          }),
        },
      },
    })
    // SAFETY: This fixture supplies the invocation context store expected by the helper.
    grantWorkspaceAccessScope(runContext.context as never, { all: false, paths: selectedPaths, role: "viewer", scope: "docs", sources: [] })
    // SAFETY: This fixture supplies the complete provider generation context.
    await createProviderAgentAdapter({ provider: "codex" }).generate(runContext as never)

    expect(workspace.materializeSources).toHaveBeenCalledTimes(selectedPaths.length)
    if (expectedRoot === undefined) {
      expect(instructions).toBe("native Codex workspace instructions")
      return
    }
    expect(instructions).toContain(`"root": "${expectedRoot}"`)
    expect(instructions.match(/"repository":/g)).toHaveLength(1)
    expect(instructions).toMatch(/^native Codex workspace instructions\n\nMounted source provenance/)
    expect(instructions).toContain("https://github.com/vite-hub/vitehub")
  })

  it("waits for active selected-path materialization after a queued sibling is canceled", async () => {
    const threadId = "thread-workspace-materialization-cancellation"
    const abort = new AbortController()
    let releaseActive!: () => void
    let activeSettled = false
    const active = new Promise<void>(resolve => releaseActive = resolve)
    const materializeSources = vi.fn(async ({ path }: { path: string }) => {
      if (path === "docs/a.md") {
        await active
        activeSettled = true
        throw abort.signal.reason
      }
      throw abort.signal.reason
    })
    const workspace = { fs: {}, materializeSources, tools: {} }
    const runContext = context(threadId, {
      input: { abortSignal: abort.signal, prompt: "hello" },
      workspace,
      workspaceDefinition: { name: "docs" },
      workspaceMaterializationPaths: ["docs/a.md", "docs/b.md"],
    })
    // SAFETY: This test fixture supplies the invocation context store expected by the helper.
    grantWorkspaceAccessScope(runContext.context as never, { all: false, paths: ["docs/a.md", "docs/b.md"], role: "viewer", scope: "docs", sources: [] })

    // SAFETY: This test fixture supplies the complete provider generation context.
    const generation = createProviderAgentAdapter({ provider: "codex" }).generate(runContext as never)
    await vi.waitFor(() => expect(materializeSources).toHaveBeenCalledTimes(2))
    abort.abort(new DOMException("Canceled", "AbortError"))
    await Promise.resolve()
    expect(activeSettled).toBe(false)
    releaseActive()
    await expect(generation).rejects.toThrow("Canceled")
    expect(activeSettled).toBe(true)
  })

  it("uses the granted access scope when the access context value is overwritten", async () => {
    const threadId = "thread-workspace-forged-access-scope"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const materializeSources = vi.fn(async (_options: { path: string }) => ({ bytes: 0, directories: 0, durationMs: 0, files: 0, path: "", sources: [] }))
    const workspace = { fs: {}, materializeSources, startSession: vi.fn(async (_options: { paths?: readonly string[] }) => session), tools: {} }
    const runContext = context(threadId, { workspace, workspaceDefinition: { name: "docs" } })
    // SAFETY: This test fixture supplies the invocation context store expected by the helper.
    grantWorkspaceAccessScope(runContext.context as never, { all: false, paths: ["docs/a.md"], role: "viewer", scope: "docs", sources: [] })
    runContext.context.set("access", { workspaceScope: { all: true, paths: ["docs/a.md", "secrets/key.md"], role: "admin", scope: "all", sources: [] } })

    // SAFETY: This test fixture supplies the complete provider generation context.
    await createProviderAgentAdapter({ provider: "codex" }).generate(runContext as never)

    expect(materializeSources.mock.calls.map(([options]) => options.path)).toEqual(["docs/a.md"])
    expect(workspace.startSession).toHaveBeenCalledWith(expect.objectContaining({ paths: ["docs/a.md"] }))
  })

  it("keeps session materialization enabled after selected Source errors", async () => {
    const threadId = "thread-workspace-materialization-error"
    let root = ""
    let instructions = ""
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession() { instructions = await readFile(`${root}/AGENTS.md`, "utf8") },
    })
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const materializeSources = vi.fn(async () => ({
      bytes: 0,
      directories: 0,
      durationMs: 0,
      files: 0,
      path: "",
      sources: [
        { source: "docs", status: "error" },
        { mountPath: "engine", provider: "github", revision: { id: "a".repeat(40), immutable: true }, source: "engine", status: "ready" },
      ],
    }))
    const workspace = { fs: {}, materializeSources, startSession: vi.fn(async (options: { target: string }) => {
      root = options.target
      await writeFile(`${root}/AGENTS.md`, "native instructions after rematerialization")
      return session
    }), tools: {} }

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId, {
      workspace,
      workspaceDefinition: { name: "docs", sources: { engine: github({ repo: "owner/engine" }) } },
    }) as never)

    expect(workspace.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ materializeSources: false }))
    expect(instructions).toBe("native instructions after rematerialization")
  })

  it.each(["codex", "claude-code"] as const)("keeps discovered Skills readable and out of the Workspace for %s with root documentation", async (provider) => {
    const threadId = `thread-workspace-colocated-skills-${provider}`
    let root = ""
    let skillRoots: readonly string[] | undefined
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession(input) {
        if (provider === "codex") skillRoots = input.skillRoots
        else {
          const launchArgs = String(createProviderRuntime.mock.lastCall?.[0].settings?.launchArgs ?? "")
          const [, directory] = /--add-dir "([^"]+)"/.exec(launchArgs) ?? []
          expect(directory).toBeDefined()
          skillRoots = [join(directory!, ".claude/skills")]
        }
        expect(skillRoots).toHaveLength(1)
        await expect(readFile(join(skillRoots![0]!, "review/SKILL.md"), "utf8")).resolves.toBe("# Review\n")
        await expect(readFile(join(skillRoots![0]!, "review/references/checklist.md"), "utf8")).resolves.toBe("- tests\n")
        await expect(readdir(root)).resolves.toEqual([])
      },
    })
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const workspace = {
      fs: {},
      startSession: vi.fn(async (options: { target: string }) => {
        root = options.target
        return session
      }),
      tools: {},
    }
    const runContext = context(threadId, {
      workspace,
      workspaceAutoCommit: true,
      workspaceDefinition: { mode: "write", name: "docs" },
      workspaceMode: "write",
    })
    const agentRoot = await mkdtemp(join(tmpdir(), "vitehub-discovered-skills-"))
    try {
      await mkdir(join(agentRoot, "skills/review/references"), { recursive: true })
      await writeFile(join(agentRoot, "agent.ts"), "export default {}")
      await writeFile(join(agentRoot, "skills/README.md"), "Skill documentation")
      await writeFile(join(agentRoot, "skills/review/SKILL.md"), "# Review\n")
      await writeFile(join(agentRoot, "skills/review/references/checklist.md"), "- tests\n")
      runContext.context.set("agent.colocatedSkills", decodeColocatedAgentSkills(readColocatedAgentSkills(join(agentRoot, "agent.ts"))))

      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ provider }).generate(runContext as never)
    } finally {
      await rm(agentRoot, { force: true, recursive: true })
    }

    expect(session.diff).toHaveBeenCalledOnce()
    expect(session.commit).not.toHaveBeenCalled()
    expect(session.close).toHaveBeenCalledOnce()
    // The private Skill folder lasts one Invocation.
    await expect(access(skillRoots![0]!)).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("rejects a colocated Skill path outside a provider skill root", async () => {
    const threadId = "thread-workspace-colocated-skill-outside-root"
    const runtimeCount = createProviderRuntime.mock.calls.length
    const runContext = context(threadId)
    runContext.context.set("agent.colocatedSkills", {
      review: { content: "# Review\n", workspacePath: "skills/review/SKILL.md" },
    })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(createProviderAgentAdapter({ provider: "codex" }).generate(runContext as never)).rejects.toMatchObject({ code: "INTERNAL_INVARIANT_FAILED", message: expect.stringContaining("colocated Skill under .agents/skills/<name>") })
    expect(createProviderRuntime).toHaveBeenCalledTimes(runtimeCount)
  })

  it("preserves Workspace Source precedence over colocated Skills and keeps provider edits", async () => {
    const threadId = "thread-workspace-colocated-skill-override"
    const skillPath = ".agents/skills/review/SKILL.md"
    let root = ""
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession(input) {
        // Codex reads the Workspace Skill natively, so the colocated Skill is not added.
        expect(input.skillRoots).toBeUndefined()
        await expect(readdir(root)).resolves.toEqual([".agents"])
        await expect(readFile(join(root, skillPath), "utf8")).resolves.toBe("# Explicit Source\n")
        await writeFile(join(root, skillPath), "# Provider edit\n")
      },
    })
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => {
        await expect(readFile(join(root, skillPath), "utf8")).resolves.toBe("# Provider edit\n")
        return { entries: [] }
      }),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const source = { content: "# Explicit Source\n", workspacePath: skillPath }
    const workspace = {
      fs: {},
      startSession: vi.fn(async (options: { target: string }) => {
        root = options.target
        await mkdir(join(root, skillPath, ".."), { recursive: true })
        await writeFile(join(root, skillPath), source.content)
        return session
      }),
      tools: {},
    }
    const runContext = context(threadId, {
      workspace,
      workspaceAutoCommit: true,
      workspaceDefinition: { mode: "write", name: "docs", sources: { review: source } },
      workspaceMode: "write",
    })
    runContext.context.set("agent.colocatedSkills", {
      review: { content: "# Colocated Skill\n", workspacePath: skillPath },
    })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider: "codex" }).generate(runContext as never)

    expect(session.diff).toHaveBeenCalledOnce()
    expect(session.close).toHaveBeenCalledOnce()
  })

  it.each(["codex", "claude-code"] as const)("gives %s the Workspace Skills it cannot read natively from a folder outside the Workspace", async (provider) => {
    const threadId = `thread-workspace-provider-skill-folder-${provider}`
    let root = ""
    let entries: string[] = []
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession(input) {
        const launchArgs = String(createProviderRuntime.mock.lastCall?.[0].settings?.launchArgs ?? "")
        let skillRoot: string
        if (provider === "codex") {
          expect(input.skillRoots).toHaveLength(1)
          expect(launchArgs).not.toContain("--add-dir")
          skillRoot = input.skillRoots![0]!
        }
        else {
          expect(input.skillRoots).toBeUndefined()
          const [, directory] = /--add-dir "([^"]+)"/.exec(launchArgs) ?? []
          expect(directory).toBeDefined()
          skillRoot = join(directory!, ".claude/skills")
        }
        expect(skillRoot.startsWith(`${root}/`)).toBe(false)
        const names = (await readdir(skillRoot)).sort()
        if (provider === "codex") {
          // Codex reads `.agents/skills` and `.codex/skills` in its working directory.
          expect(names).toEqual(["legacy"])
          await expect(readFile(join(skillRoot, "legacy/SKILL.md"), "utf8")).resolves.toBe("# Legacy\n")
        }
        else {
          // Claude Code reads only `.claude/skills`. The first root wins a name collision.
          expect(names).toEqual(["canonical", "collision", "gmail"])
          await expect(readFile(join(skillRoot, "collision/SKILL.md"), "utf8")).resolves.toBe("# Canonical collision\n")
          await expect(readFile(join(skillRoot, "gmail/SKILL.md"), "utf8")).resolves.toBe("# Gmail\n")
        }
        // The Workspace keeps exactly the Skills it had.
        entries = [
          ...(await readdir(root)).sort(),
          ...(await Promise.all([".agents", ".claude", ".codex"].map(async directory => (await readdir(join(root, directory, "skills"))).sort().join(",")))),
        ]
      },
    })
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const workspace = {
      fs: {},
      startSession: vi.fn(async (options: { target: string }) => {
        root = options.target
        for (const [path, content] of Object.entries({
          ".agents/skills/gmail/SKILL.md": "# Gmail\n",
          ".agents/skills/canonical/SKILL.md": "# Canonical\n",
          ".agents/skills/collision/SKILL.md": "# Canonical collision\n",
          ".claude/skills/legacy/SKILL.md": "# Legacy\n",
          ".codex/skills/collision/SKILL.md": "# Codex collision\n",
        })) {
          await mkdir(join(root, path, ".."), { recursive: true })
          await writeFile(join(root, path), content)
        }
        return session
      }),
      tools: {},
    }

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await createProviderAgentAdapter({ provider }).generate(context(threadId, {
      workspace,
      workspaceAutoCommit: true,
      workspaceDefinition: { mode: "write", name: "docs" },
      workspaceMode: "write",
    }) as never)

    expect(entries).toEqual([".agents", ".claude", ".codex", "canonical,collision,gmail", "legacy", "collision"])
    expect(session.diff).toHaveBeenCalledOnce()
    expect(session.close).toHaveBeenCalledOnce()
  })

  it("does not discover Skills through a linked provider directory", async () => {
    const threadId = "thread-workspace-linked-provider-skills"
    const external = await mkdtemp(join(tmpdir(), "vitehub-provider-skills-"))
    await mkdir(`${external}/skills/escaped`, { recursive: true })
    await writeFile(`${external}/skills/escaped/SKILL.md`, "# External\n")
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession() {
        expect(String(createProviderRuntime.mock.lastCall?.[0].settings?.launchArgs ?? "")).not.toContain("--add-dir")
      },
    })
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const workspace = {
      fs: {},
      startSession: vi.fn(async (options: { target: string }) => {
        await symlink(external, `${options.target}/.agents`, "dir")
        return session
      }),
      tools: {},
    }

    try {
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ provider: "claude-code" }).generate(context(threadId, { workspace }) as never)
      await expect(readdir(external)).resolves.toEqual(["skills"])
      await expect(readdir(`${external}/skills`)).resolves.toEqual(["escaped"])
    }
    finally {
      await rm(external, { force: true, recursive: true })
    }
  })

  it("does not write colocated Skills through a linked Workspace directory", async () => {
    const threadId = "thread-workspace-symlinked-skills"
    const external = await mkdtemp(join(tmpdir(), "vitehub-provider-skill-parent-"))
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      async onStartSession(input) {
        await expect(readFile(join(input.skillRoots![0]!, "review/SKILL.md"), "utf8")).resolves.toBe("# Review\n")
      },
    })
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const workspace = {
      fs: {},
      startSession: vi.fn(async (options: { target: string }) => {
        await symlink(external, `${options.target}/.agents`, "dir")
        return session
      }),
      tools: {},
    }
    const runContext = context(threadId, { workspace })
    runContext.context.set("agent.colocatedSkills", {
      review: { content: "# Review\n", workspacePath: ".agents/skills/review/SKILL.md" },
    })

    try {
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ provider: "codex" }).generate(runContext as never)
      await expect(readdir(external)).resolves.toEqual([])
      expect(session.close).toHaveBeenCalledOnce()
    }
    finally {
      await rm(external, { force: true, recursive: true })
    }
  })

  it("clears a provider cursor when Workspace write-back fails", async () => {
    const threadId = "thread-workspace-failed-resume"
    const path = `.vitehub/${threadId}-${crypto.randomUUID()}.sqlite`
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      turnResumeCursor: "successful-cursor",
    })
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      turnResumeCursor: "uncommitted-cursor",
    })
    const recovered = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const sessions = [
      {
        close: vi.fn(async () => undefined),
        commit: vi.fn(async () => undefined),
        diff: vi.fn(async () => ({ entries: [] })),
        exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
        readFile: vi.fn(async () => new Uint8Array()),
      },
      {
        close: vi.fn(async () => undefined),
        commit: vi.fn(async () => { throw new Error("write-back failed") }),
        diff: vi.fn(async () => ({ entries: [{ path: "result.md", type: "modified" }] })),
        exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
        readFile: vi.fn(async () => new Uint8Array()),
      },
    ]
    const workspace = { fs: {}, startSession: vi.fn(async () => sessions.shift()), tools: {} }
    const runContext = () => context(threadId, {
      workspace,
      workspaceAutoCommit: true,
      workspaceDefinition: { commit: "chore: save provider work", name: "docs" },
      workspaceMode: "write",
    })
    const adapter = createProviderAgentAdapter({ provider: "codex", sessionStorePath: path })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(runContext() as never)
    const sessionStore = lastProviderSessionStore()
    expect(await sessionStore.get(threadId)).toBe("successful-cursor")
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(adapter.generate(runContext() as never)).rejects.toThrow("Provider Agent Driver cleanup failed")
    expect(await sessionStore.get(threadId)).toBeUndefined()
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId) as never)

    expect(recovered.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ resumeCursor: expect.anything() }))
  })

  it("writes successful streaming Workspace sessions back when UI projection stops at finish", async () => {
    const threadId = "thread-workspace-stream"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [{ path: "result.md", type: "modified" }] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const stream = await adapter.stream!(context(threadId, {
      workspace: { fs: {}, startSession: vi.fn(async () => session), tools: {} },
      workspaceAutoCommit: true,
      workspaceDefinition: { commit: "chore: save provider work", name: "docs" },
      workspaceMode: "write",
    }) as never)

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    for await (const item of stream as AsyncIterable<{ type?: string }>) {
      if (item.type === "finish") break
    }

    expect(session.commit).toHaveBeenCalledWith(expect.objectContaining({ message: "chore: save provider work" }))
    expect(session.close).toHaveBeenCalledOnce()
  })

  it("keeps session materialization and disables writeback for a read-only Workspace", async () => {
    const threadId = "thread-workspace-read"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [{ path: "result.md", type: "modified" }] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    const workspace = { fs: {}, startSession: vi.fn(async () => session), tools: {} }
    const runContext = context(threadId, {
      workspace,
      workspaceAutoCommit: true,
      workspaceDefinition: { commit: "chore: save provider work", name: "docs" },
      workspaceMode: "read",
    })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(runContext as never)

    expect(session.diff).not.toHaveBeenCalled()
    expect(session.commit).not.toHaveBeenCalled()
    expect(workspace.startSession).toHaveBeenCalledWith(expect.objectContaining({ writeBack: false }))
    // The Driver owns and removes its temporary root, so the Session must not restore it on close.
    expect(workspace.startSession).toHaveBeenCalledWith(expect.objectContaining({
      disposableTarget: true,
      target: expect.stringMatching(/\/vitehub-provider-[^/]+$/),
    }))
    expect(workspace.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ materializeSources: false }))
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    expect(readAgentWorkspaceDiff(runContext.context as never)).toBeUndefined()
    expect(session.close).toHaveBeenCalledOnce()
  })

  it("does not publish a Workspace diff without a successful commit", async () => {
    const threadId = "thread-workspace-uncommitted"
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [{ path: "result.md", type: "modified" }] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    const runContext = context(threadId, {
      workspace: { fs: {}, startSession: vi.fn(async () => session), tools: {} },
      workspaceDefinition: { mode: "write", name: "docs" },
      workspaceMode: "write",
    })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(runContext as never)

    expect(session.diff).toHaveBeenCalledOnce()
    expect(session.commit).not.toHaveBeenCalled()
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    expect(readAgentWorkspaceDiff(runContext.context as never)).toBeUndefined()
    expect(session.close).toHaveBeenCalledOnce()
  })

  it("treats every non-completed terminal state as a failed Workspace run", async () => {
    const threadId = "thread-failed"
    runtime(threadId, [event("turn.completed", threadId, { state: "interrupted" }, { turnId: "turn-1" })])
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [{ path: "result.md", type: "modified" }] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const adapter = createProviderAgentAdapter({ provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(adapter.generate(context(threadId, {
      workspace: { fs: {}, startSession: vi.fn(async () => session), tools: {} },
      workspaceAutoCommit: true,
      workspaceDefinition: { commit: "chore: save provider work", name: "docs" },
    }) as never)).rejects.toThrow("Provider turn interrupted")

    expect(session.commit).not.toHaveBeenCalled()
    expect(session.close).toHaveBeenCalledOnce()
  })

  it("interrupts aborted turns and skips write-back", async () => {
    const threadId = "thread-abort"
    const provider = runtime(threadId, [event("turn.aborted", threadId, { reason: "cancelled" }, { turnId: "turn-1" })])
    const controller = new AbortController()
    controller.abort("cancelled")
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [{ path: "result.md", type: "modified" }] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const workspace = {
      fs: {},
      startSession: vi.fn(async () => session),
      tools: {},
    }
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    const runtimeCalls = createProviderRuntime.mock.calls.length

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(adapter.generate(context(threadId, {
      input: { abortSignal: controller.signal, prompt: "hello" },
      workspace,
      workspaceAutoCommit: true,
      workspaceDefinition: { commit: "chore: save provider work", name: "docs" },
    }) as never)).rejects.toBe("cancelled")

    expect(createProviderRuntime).toHaveBeenCalledTimes(runtimeCalls)
    expect(provider.startSession).not.toHaveBeenCalled()
    expect(provider.sendTurn).not.toHaveBeenCalled()
    expect(provider.interruptTurn).not.toHaveBeenCalled()
    expect(workspace.startSession).not.toHaveBeenCalled()
    expect(session.commit).not.toHaveBeenCalled()
    expect(session.close).not.toHaveBeenCalled()
    expect(provider.close).not.toHaveBeenCalled()
    providerRuntimes.pop()
  })

  it("reports a spontaneous provider abort as a failed UI stream", async () => {
    const threadId = "thread-provider-abort"
    runtime(threadId, [event("turn.aborted", threadId, { reason: "provider stopped" }, { turnId: "turn-1" })])
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const events = await adapter.stream!(context(threadId) as never)
    const output = await finalizeUiMessageStreamOutput(events, true, () => undefined)

    await expect(collect(output.value)).rejects.toThrow("Provider turn aborted: provider stopped")
  })

  it("keeps each Codex message in its own text part, in the order it ran", async () => {
    const threadId = "thread-codex-docs-answer"
    runtime(threadId, codexDocsAnswer.events(threadId))
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const events = await createProviderAgentAdapter({ provider: "codex" }).stream!(context(threadId) as never)
    const output = await finalizeUiMessageStreamOutput(events, false, () => undefined)
    const { readUIMessageStream } = await import("ai")
    let parts: UIMessage["parts"] = []
    // SAFETY: The finalized output of a provider stream is a UI message chunk stream.
    for await (const message of readUIMessageStream({ stream: output.value as never })) parts = message.parts

    expect(parts.filter(part => part.type !== "data-agent-event").map(part => part.type === "text" ? part.text : part.type)).toEqual([
      codexDocsAnswer.noteText,
      "tool-command_execution",
      "tool-command_execution",
      codexDocsAnswer.answerText,
    ])
  })

  it("titles Codex command parts with the command that ran", async () => {
    const threadId = "thread-codex-docs-command-titles"
    runtime(threadId, codexDocsAnswer.events(threadId))
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const events = await createProviderAgentAdapter({ provider: "codex" }).stream!(context(threadId) as never)
    const output = await finalizeUiMessageStreamOutput(events, false, () => undefined)
    const { readUIMessageStream } = await import("ai")
    let parts: UIMessage["parts"] = []
    // SAFETY: The finalized output of a provider stream is a UI message chunk stream.
    for await (const message of readUIMessageStream({ stream: output.value as never })) parts = message.parts

    expect(parts.flatMap(part => part.type === "tool-command_execution" ? [part.title] : [])).toEqual([
      "cat pages/docs/getting-started/install.md",
      "rg -n 'Node.js 22|Node 22|node.*22|22' pages",
    ])
  })

  it.each([
    [String.raw`/bin/bash -lc 'echo '\''hi'\'''`, "echo 'hi'"],
    [String.raw`/bin/zsh -lc "printf \"%s\" \$HOME"`, "printf \"%s\" $HOME"],
    ["pnpm test", "pnpm test"],
  ])("titles the command %s as %s", async (command, title) => {
    const threadId = `thread-command-title-${title}`
    runtime(threadId, [
      event("item.started", threadId, { data: { command, toolName: "command_execution" }, itemType: "command_execution", title: command }, { itemId: "tool-1", turnId: "turn-1" }),
      event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
    ])
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const events = await collect(await createProviderAgentAdapter({ provider: "codex" }).stream!(context(threadId) as never))

    expect(events[0]).toMatchObject({ title, type: "tool-call" })
  })

  it("ends a text part at a tool call so later text renders after the tool", async () => {
    async function* events() {
      yield { text: "Checking.", type: "text-delta" }
      yield { id: "call-1", input: { query: "install" }, name: "search", type: "tool-call" }
      yield { id: "call-1", name: "search", output: "found", type: "tool-result" }
      yield { text: "Done.", type: "text-delta" }
      yield { type: "finish" }
    }
    const output = await finalizeUiMessageStreamOutput(events(), false, () => undefined)
    const { readUIMessageStream } = await import("ai")
    let parts: UIMessage["parts"] = []
    // SAFETY: The finalized output of an event stream is a UI message chunk stream.
    for await (const message of readUIMessageStream({ stream: output.value as never })) parts = message.parts

    expect(parts.map(part => part.type === "text" ? part.text : part.type)).toEqual(["Checking.", "tool-search", "Done."])
  })

  it("cancels when the provider emits no terminal event", async () => {
    const threadId = "thread-cancel-race"
    const path = `.vitehub/${threadId}-${crypto.randomUUID()}.sqlite`
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      turnResumeCursor: "successful-cursor",
    })
    const adapter = createProviderAgentAdapter({ provider: "codex", sessionStorePath: path })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId) as never)
    const sessionStore = lastProviderSessionStore()
    expect(await sessionStore.get(threadId)).toBe("successful-cursor")

    const provider = runtime(threadId, [], {
      afterEvents: () => new Promise(() => {}),
      turnResumeCursor: "cancelled-cursor",
    })
    const controller = new AbortController()
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = adapter.generate(context(threadId, {
      input: { abortSignal: controller.signal, prompt: "hello" },
    }) as never)

    await vi.waitFor(() => expect(provider.sendTurn).toHaveBeenCalledOnce())
    const failedSessionStore = lastProviderSessionStore()
    controller.abort("cancelled")

    await expect(result).rejects.toBe("cancelled")
    expect(await sessionStore.get(threadId)).toBeUndefined()
    await failedSessionStore.set(threadId, "late-cursor")
    expect(await sessionStore.get(threadId)).toBeUndefined()
    expect(provider.interruptTurn).toHaveBeenCalledWith(threadId, "turn-1")
    expect(provider.close).toHaveBeenCalledOnce()
  })

  it("keeps a cancelled provider session invalid when deferred cleanup deletion rejects", async () => {
    const threadId = "thread-cancel-delete-retry"
    const path = `.vitehub/${threadId}-${crypto.randomUUID()}.sqlite`
    const persistedThreadId = JSON.stringify(["unknown", "user", "invoker", threadId])
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
      turnResumeCursor: "successful-cursor",
    })
    const adapter = createProviderAgentAdapter({ provider: "codex", sessionStorePath: path })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await adapter.generate(context(threadId) as never)
    const durableStore = await lastDurableProviderSessionStore()
    durableStore.delete
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("durable deletion failed"))

    const provider = runtime(threadId, [], {
      afterEvents: () => new Promise(() => {}),
      turnResumeCursor: "cancelled-cursor",
    })
    const controller = new AbortController()
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = adapter.generate(context(threadId, {
      input: { abortSignal: controller.signal, prompt: "hello" },
    }) as never)

    await vi.waitFor(() => expect(provider.sendTurn).toHaveBeenCalledOnce())
    controller.abort("cancelled")
    await expect(result).rejects.toThrow("[vitehub] Provider Agent Driver cleanup failed.")

    const restartedStore = await createSqliteProviderRuntimeSessionStore(resolve(path))
    expect(await restartedStore.get(persistedThreadId)).toEqual({ __vitehubProviderSessionCursor: "invalidated" })
    vi.resetModules()
    const { createProviderAgentAdapter: createRestartedProviderAgentAdapter } = await import("../src/provider-agent.ts")
    const recovered = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const recoveredAdapter = createRestartedProviderAgentAdapter({ provider: "codex", sessionStorePath: path })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await recoveredAdapter.generate(context(threadId) as never)

    expect(await restartedStore.get(persistedThreadId)).toBeUndefined()
    expect(recovered.startSession).toHaveBeenCalledWith(expect.not.objectContaining({ resumeCursor: expect.anything() }))
  })

  it("cancels while the Capability server is starting", async () => {
    const threadId = "thread-cancel-capability-startup"
    const provider = runtime(threadId, [])
    const controller = new AbortController()
    const listen = vi.spyOn(HttpServer.prototype, "listen").mockImplementation(function (this: HttpServer) {
      return this
    })
    try {
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      const result = createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId, {
        input: { abortSignal: controller.signal, prompt: "hello" },
        tools: { stalled: { execute: vi.fn(), name: "stalled" } },
      }) as never)

      await vi.waitFor(() => expect(listen).toHaveBeenCalledOnce())
      controller.abort("cancelled")

      await expect(result).rejects.toBe("cancelled")
      expect(provider.close).toHaveBeenCalledOnce()
      expect(provider.startSession).not.toHaveBeenCalled()
    }
    finally {
      listen.mockRestore()
    }
  })

  it("retains an already-aborted late provider close before deleting its root", async () => {
    const threadId = "thread-cancel-late-close"
    const onExit = vi.fn(async ({ cwd, abortSignal }: { cwd: string, abortSignal: AbortSignal }) => {
      expect(abortSignal.aborted).toBe(false)
      await access(cwd)
    })
    const provider = runtime(threadId, [], { afterEvents: () => new Promise(() => {}) })
    let resolveClose!: () => void
    provider.close.mockImplementationOnce(() => new Promise<undefined>(resolve => resolveClose = () => resolve(undefined)))
    const controller = new AbortController()
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = createProviderAgentAdapter({ launch: { command: process.execPath, onExit }, provider: "codex" }).generate(context(threadId, {
      input: { abortSignal: controller.signal, prompt: "hello" },
    }) as never)

    await vi.waitFor(() => expect(provider.sendTurn).toHaveBeenCalledOnce())
    const runtimeCall = createProviderRuntime.mock.lastCall
    expect(runtimeCall).toBeDefined()
    // SAFETY: This test fixture intentionally reads the Provider runtime working directory.
    const root = (runtimeCall![0] as { cwd: string }).cwd
    controller.abort("cancelled")

    await expect(result).rejects.toBe("cancelled")
    await expect(access(root)).resolves.toBeUndefined()
    expect(onExit).not.toHaveBeenCalled()
    resolveClose()
    await vi.waitFor(async () => await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" }))
    expect(onExit).toHaveBeenCalledOnce()
  })

  it("times out a provider turn and releases its resources", async () => {
    vi.useFakeTimers()
    try {
      const threadId = "thread-timeout"
      let reportTurnStarted!: () => void
      const turnStarted = new Promise<void>((resolve) => { reportTurnStarted = resolve })
      const provider = runtime(threadId, [], {
        afterEvents: () => new Promise(() => {}),
        onSendTurn: async () => { reportTurnStarted() },
      })
      const adapter = createProviderAgentAdapter({ provider: "codex" })
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      const result = adapter.generate(context(threadId, {
        input: { prompt: "hello", timeout: 250 },
      }) as never)

      const rejected = expect(result).rejects.toMatchObject({ name: "TimeoutError" })
      // Finish filesystem setup before advancing the turn's deadline.
      await turnStarted
      await vi.advanceTimersByTimeAsync(250)
      await rejected
      expect(provider.interruptTurn).toHaveBeenCalledWith(threadId, "turn-1")
      expect(provider.close).toHaveBeenCalledOnce()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("keeps a completed turn successful when provider cleanup stalls", async () => {
    vi.useFakeTimers()
    try {
      const threadId = "thread-cleanup-timeout"
      const onExit = vi.fn()
      let resolveClose!: () => void
      const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
      let reportCloseStarted!: () => void
      const closeStarted = new Promise<void>((resolve) => { reportCloseStarted = resolve })
      provider.close.mockImplementationOnce(() => {
        reportCloseStarted()
        return new Promise<undefined>(resolve => resolveClose = () => resolve(undefined))
      })
      const adapter = createProviderAgentAdapter({
        credentials: JSON.stringify({ OPENAI_API_KEY: "private" }),
        provider: "codex",
        launch: { command: process.execPath, onExit },
      })
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      const stream = await adapter.stream!(context(threadId) as never)
      const result = collect(stream)

      // Let filesystem setup finish before advancing the cleanup deadline.
      await closeStarted
      expect(provider.close).toHaveBeenCalledOnce()
      const runtimeCall = createProviderRuntime.mock.lastCall
      expect(runtimeCall).toBeDefined()
      // SAFETY: The mocked Codex runtime call records the credential homePath setting.
      const home = (runtimeCall![0].settings as { homePath: string }).homePath
      await expect(access(home)).resolves.toBeUndefined()
      await vi.advanceTimersByTimeAsync(10_000)

      await expect(result).resolves.toEqual(expect.arrayContaining([
        expect.objectContaining({ recoverable: true, type: "error" }),
      ]))
      await expect(access(home)).rejects.toMatchObject({ code: "ENOENT" })
      expect(onExit).not.toHaveBeenCalled()
      resolveClose()
      await vi.advanceTimersByTimeAsync(0)
      expect(onExit).not.toHaveBeenCalled()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("quarantines a named credential profile when provider cleanup stalls", async () => {
    vi.useFakeTimers()
    try {
      const threadId = "thread-profile-cleanup-timeout"
      const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
      let reportCloseStarted!: () => void
      const closeStarted = new Promise<void>((resolve) => { reportCloseStarted = resolve })
      provider.close.mockImplementationOnce(() => {
        reportCloseStarted()
        return new Promise(() => {})
      })
      const options = {
        credentialProfile: `cleanup-timeout-${crypto.randomUUID()}`,
        credentials: JSON.stringify({ OPENAI_API_KEY: "private" }),
        provider: "codex" as const,
      }
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      const result = createProviderAgentAdapter(options).generate(context(threadId) as never)

      // Let filesystem setup finish before advancing the cleanup deadline.
      await closeStarted
      expect(provider.close).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(10_000)
      await expect(result).resolves.toBeDefined()

      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await expect(createProviderAgentAdapter(options).generate(context(`${threadId}-next`) as never)).rejects.toThrow("is unavailable until this process restarts")
    }
    finally {
      vi.useRealTimers()
    }
  })

  it.each([
    { credentialProfile: undefined, name: "invocation-private credential Home", quarantined: false },
    { credentialProfile: `cancelled-cleanup-${crypto.randomUUID()}`, name: "named credential profile", quarantined: true },
  ])("finalizes the $name when cancelled provider cleanup stalls", async ({ credentialProfile, quarantined }) => {
    vi.useFakeTimers()
    try {
      const threadId = `thread-cancelled-cleanup-${crypto.randomUUID()}`
      const provider = runtime(threadId, [], { afterEvents: () => new Promise(() => {}) })
      provider.close.mockImplementationOnce(() => new Promise(() => {}))
      const controller = new AbortController()
      const options = {
        credentialProfile,
        credentials: JSON.stringify({ OPENAI_API_KEY: "private" }),
        provider: "codex" as const,
      }
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      const result = createProviderAgentAdapter(options).generate(context(threadId, {
        input: { abortSignal: controller.signal, prompt: "hello" },
      }) as never)

      await vi.waitFor(() => expect(provider.sendTurn).toHaveBeenCalledOnce())
      const runtimeCall = createProviderRuntime.mock.lastCall
      expect(runtimeCall).toBeDefined()
      // SAFETY: The mocked Codex runtime call records the credential homePath setting.
      const home = (runtimeCall![0].settings as { homePath: string }).homePath
      controller.abort(new DOMException("cancelled", "AbortError"))
      await expect(result).rejects.toMatchObject({ name: "AbortError" })
      await expect(access(home)).resolves.toBeUndefined()

      await vi.advanceTimersByTimeAsync(10_000)
      if (quarantined) {
        // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
        await expect(createProviderAgentAdapter(options).generate(context(`${threadId}-next`) as never)).rejects.toThrow("is unavailable until this process restarts")
      }
      else {
        await vi.waitFor(async () => {
          await expect(access(home)).rejects.toMatchObject({ code: "ENOENT" })
        })
      }
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("quarantines a named credential profile when provider cleanup rejects", async () => {
    const threadId = "thread-profile-cleanup-rejection"
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    provider.close.mockRejectedValueOnce(new Error("close failed"))
    const options = {
      credentialProfile: `cleanup-rejection-${crypto.randomUUID()}`,
      credentials: JSON.stringify({ OPENAI_API_KEY: "private" }),
      provider: "codex" as const,
    }

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(createProviderAgentAdapter(options).generate(context(threadId) as never)).rejects.toThrow("Provider Agent Driver cleanup failed")
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(createProviderAgentAdapter(options).generate(context(`${threadId}-next`) as never)).rejects.toThrow("is unavailable until this process restarts")
  })

  it("quarantines a named credential profile when provider cleanup rejects without a reason", async () => {
    const threadId = "thread-profile-valueless-cleanup-rejection"
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    provider.close.mockRejectedValueOnce(undefined)
    const options = {
      credentialProfile: `valueless-cleanup-rejection-${crypto.randomUUID()}`,
      credentials: JSON.stringify({ OPENAI_API_KEY: "private" }),
      provider: "codex" as const,
    }

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(createProviderAgentAdapter(options).generate(context(threadId) as never)).rejects.toThrow("Provider Agent Driver cleanup failed")
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(createProviderAgentAdapter(options).generate(context(`${threadId}-next`) as never)).rejects.toThrow("is unavailable until this process restarts")
  })

  it("releases a named credential profile when only Capability cleanup stalls", async () => {
    vi.useFakeTimers()
    let client: McpClient | undefined
    const toolCallController = new AbortController()
    let resolveExecute: (() => void) | undefined
    let toolCall: Promise<unknown> | undefined
    try {
      const threadId = "thread-profile-tool-cleanup-timeout"
      const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
        async onSendTurn(mcp) {
          client = new McpClient({ name: "provider-test", version: "1" })
          const transport = new StreamableHTTPClientTransport(new URL(mcp!.endpoint), {
            requestInit: { headers: { Authorization: mcp!.authorizationHeader } },
          })
          await client.connect(transport)
          toolCall = client.callTool({ arguments: {}, name: "stalled" }, undefined, { signal: toolCallController.signal }).catch(() => undefined)
          await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
        },
      })
      const execute = vi.fn(() => new Promise<void>(resolve => resolveExecute = resolve))
      const options = {
        credentialProfile: `tool-cleanup-timeout-${crypto.randomUUID()}`,
        credentials: JSON.stringify({ OPENAI_API_KEY: "private" }),
        provider: "codex" as const,
      }
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      const result = createProviderAgentAdapter(options).generate(context(threadId, {
        tools: { stalled: { execute, name: "stalled" } },
      }) as never)

      await vi.waitFor(() => expect(provider.close).toHaveBeenCalledOnce())
      await vi.advanceTimersByTimeAsync(10_000)
      await expect(result).resolves.toBeDefined()

      runtime(`${threadId}-next`, [event("turn.completed", `${threadId}-next`, { state: "completed" }, { turnId: "turn-1" })])
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await expect(createProviderAgentAdapter(options).generate(context(`${threadId}-next`) as never)).resolves.toBeDefined()
    }
    finally {
      resolveExecute?.()
      toolCallController.abort()
      await toolCall
      await client?.close().catch(() => undefined)
      vi.useRealTimers()
    }
  })

  it("quarantines a named credential profile when provider cleanup rejects while Capability cleanup stalls", async () => {
    vi.useFakeTimers()
    let client: McpClient | undefined
    const toolCallController = new AbortController()
    let resolveExecute: (() => void) | undefined
    let toolCall: Promise<unknown> | undefined
    try {
      const threadId = "thread-profile-rejected-provider-stalled-tool"
      const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })], {
        async onSendTurn(mcp) {
          client = new McpClient({ name: "provider-test", version: "1" })
          const transport = new StreamableHTTPClientTransport(new URL(mcp!.endpoint), {
            requestInit: { headers: { Authorization: mcp!.authorizationHeader } },
          })
          await client.connect(transport)
          toolCall = client.callTool({ arguments: {}, name: "stalled" }, undefined, { signal: toolCallController.signal }).catch(() => undefined)
          await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
        },
      })
      provider.close.mockRejectedValueOnce(new Error("close failed"))
      const execute = vi.fn(() => new Promise<void>(resolve => resolveExecute = resolve))
      const options = {
        credentialProfile: `rejected-provider-stalled-tool-${crypto.randomUUID()}`,
        credentials: JSON.stringify({ OPENAI_API_KEY: "private" }),
        provider: "codex" as const,
      }
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      const result = createProviderAgentAdapter(options).generate(context(threadId, {
        tools: { stalled: { execute, name: "stalled" } },
      }) as never)
      const rejection = Promise.resolve(result).then(
        () => undefined,
        (error: unknown) => error,
      )

      await vi.waitFor(() => expect(provider.close).toHaveBeenCalledOnce())
      await vi.advanceTimersByTimeAsync(10_000)
      const cleanupError = await rejection
      expect(cleanupError).toBeInstanceOf(AggregateError)
      expect(cleanupError).toHaveProperty("message", "[vitehub] Provider Agent Driver cleanup failed.")

      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await expect(createProviderAgentAdapter(options).generate(context(`${threadId}-next`) as never)).rejects.toThrow("is unavailable until this process restarts")
    }
    finally {
      resolveExecute?.()
      toolCallController.abort()
      await toolCall
      await client?.close().catch(() => undefined)
      vi.useRealTimers()
    }
  })

  it("quarantines a named credential profile while deferred runtime and Capability cleanup stall", async () => {
    vi.useFakeTimers()
    const scheduleTimeout = vi.spyOn(globalThis, "setTimeout")
    let client: McpClient | undefined
    const toolCallController = new AbortController()
    let resolveExecute: (() => void) | undefined
    let resolveTurn: (() => void) | undefined
    let toolCall: Promise<void> | undefined
    try {
      const threadId = "thread-profile-deferred-runtime-tool-timeout"
      const turnPending = new Promise<void>(resolve => resolveTurn = resolve)
      const execute = vi.fn(() => new Promise<void>(resolve => resolveExecute = resolve))
      const provider = runtime(threadId, [], {
        async onSendTurn(mcp) {
          client = new McpClient({ name: "provider-test", version: "1" })
          const transport = new StreamableHTTPClientTransport(new URL(mcp!.endpoint), {
            requestInit: { headers: { Authorization: mcp!.authorizationHeader } },
          })
          await client.connect(transport)
          toolCall = client.callTool({ arguments: {}, name: "stalled" }, undefined, { signal: toolCallController.signal }).then(() => undefined, () => undefined)
          await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
          await turnPending
        },
      })
      const controller = new AbortController()
      const closeWorkspace = vi.fn(async () => undefined)
      const options = {
        credentialProfile: `deferred-tool-cleanup-${crypto.randomUUID()}`,
        credentials: JSON.stringify({ OPENAI_API_KEY: "private" }),
        provider: "codex" as const,
      }
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      const result = createProviderAgentAdapter(options).generate(context(threadId, {
        input: { abortSignal: controller.signal, prompt: "hello" },
        tools: { stalled: { execute, name: "stalled" } },
        workspace: {
          fs: {},
          startSession: vi.fn(async () => ({
            close: closeWorkspace,
            commit: vi.fn(async () => undefined),
            diff: vi.fn(async () => ({ entries: [] })),
            exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
            readFile: vi.fn(async () => new Uint8Array()),
          })),
          tools: {},
        },
        workspaceDefinition: { mode: "write", name: "docs" },
      }) as never)

      await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
      const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" })
      scheduleTimeout.mockClear()
      controller.abort(new DOMException("cancelled", "AbortError"))
      await rejected
      await vi.waitFor(() => expect(scheduleTimeout).toHaveBeenCalledWith(expect.any(Function), 10_000))
      await vi.advanceTimersByTimeAsync(10_000)

      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await expect(createProviderAgentAdapter(options).generate(context(`${threadId}-next`) as never)).rejects.toThrow("is unavailable until this process restarts")
      resolveTurn?.()
      await vi.waitFor(() => expect(provider.close).toHaveBeenCalledOnce())
      expect(closeWorkspace).not.toHaveBeenCalled()
      resolveExecute?.()
      toolCallController.abort()
      await toolCall
      await vi.waitFor(() => expect(closeWorkspace).toHaveBeenCalledOnce())
    }
    finally {
      resolveTurn?.()
      resolveExecute?.()
      toolCallController.abort()
      await toolCall
      await client?.close().catch(() => undefined)
      scheduleTimeout.mockRestore()
      vi.useRealTimers()
    }
  })

  it("aborts Workspace close before removing the provider root", async () => {
    vi.useFakeTimers()
    try {
      const threadId = "thread-workspace-cleanup-timeout"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
      let observedSignal: AbortSignal | undefined
      const session = {
        async close(options?: { abortSignal?: AbortSignal }) {
          observedSignal = options?.abortSignal
          if (!observedSignal) throw new Error("Expected bounded Workspace cleanup signal.")
          await new Promise<void>((_resolve, reject) => {
            const abort = () => reject(observedSignal!.reason)
            observedSignal!.addEventListener("abort", abort, { once: true })
            if (observedSignal!.aborted) abort()
          })
        },
        commit: vi.fn(async () => undefined),
        diff: vi.fn(async () => ({ entries: [] })),
        exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
        readFile: vi.fn(async () => new Uint8Array()),
      }
      const adapter = createProviderAgentAdapter({ provider: "codex" })
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      const stream = await adapter.stream!(context(threadId, {
        workspace: { fs: {}, startSession: vi.fn(async () => session), tools: {} },
      }) as never)
      const result = collect(stream)

      await vi.waitFor(() => expect(observedSignal).toBeDefined())
      await vi.advanceTimersByTimeAsync(10_000)

      await expect(result).resolves.toEqual(expect.arrayContaining([
        expect.objectContaining({ recoverable: true, type: "error" }),
      ]))
      expect(observedSignal?.aborted).toBe(true)
      const runtimeCall = createProviderRuntime.mock.lastCall
      expect(runtimeCall).toBeDefined()
      // SAFETY: This test fixture intentionally reads the Provider runtime working directory.
      const root = (runtimeCall![0] as { cwd: string }).cwd
      await vi.waitFor(async () => await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" }))
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("removes provider roots in a child process", async () => {
    if (process.platform === "win32") return
    const fixture = await mkdtemp("/tmp/vitehub-provider-rm-test-")
    const marker = `${fixture}/started`
    const executable = `${fixture}/rm`
    const previousPath = process.env.PATH
    await writeFile(executable, `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(marker)}\nexec /bin/rm "$@"\n`)
    await chmod(executable, 0o755)
    process.env.PATH = `${fixture}:${previousPath || ""}`
    try {
      const threadId = "thread-external-root-cleanup"
      runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])

      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId) as never)

      const args = (await readFile(marker, "utf8")).trim().split("\n")
      expect(args.slice(0, 2)).toEqual(["-rf", "--"])
      expect(args[2]?.startsWith(join(tmpdir(), "vitehub-provider-"))).toBe(true)
    }
    finally {
      process.env.PATH = previousPath
      await rm(fixture, { force: true, recursive: true })
    }
  })

  it("bounds retained provider cleanup before releasing its Workspace root", async () => {
    vi.useFakeTimers()
    try {
      const threadId = "thread-retained-cleanup-timeout"
      const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
      provider.close.mockImplementationOnce(() => new Promise(() => {}))
      const abort = new AbortController()
      const retained: Promise<unknown>[] = []
      const invocation = context(threadId, {
        input: { prompt: "hello", abortSignal: abort.signal },
        runtime: {
          memo: (_key: string, create: () => unknown) => create(),
          run: { runId: `run-${threadId}`, threadId },
          runtime: "vite",
          runtimeConfig: {},
          waitUntil: (task: PromiseLike<unknown>) => retained.push(Promise.resolve(task)),
        },
      })
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      const result = createProviderAgentAdapter({ provider: "codex" }).generate(invocation as never)

      await vi.waitUntil(() => provider.close.mock.calls.length === 1)
      abort.abort(new DOMException("Invocation timed out", "TimeoutError"))
      await vi.advanceTimersByTimeAsync(50)
      const runtimeCall = createProviderRuntime.mock.lastCall
      expect(runtimeCall).toBeDefined()
      if (!runtimeCall) throw new Error("Expected the Provider runtime to be created.")
      // SAFETY: This test fixture intentionally reads the Provider runtime working directory.
      const root = (runtimeCall[0] as { cwd: string }).cwd
      await expect(access(root)).resolves.toBeUndefined()

      await vi.advanceTimersByTimeAsync(9_950)
      await expect(result).resolves.toBeDefined()
      await expect(Promise.all(retained)).resolves.toBeDefined()
      await vi.waitFor(async () => await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" }))
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("bounds provider startup by the invocation timeout", async () => {
    const abort = new AbortController()
    const threadId = "thread-start-timeout"
    const provider = runtime(threadId, [], { onStartSession: () => new Promise(() => {}) })
    const adapter = createProviderAgentAdapter({ provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = adapter.generate(context(threadId, {
      input: { prompt: "hello", abortSignal: abort.signal },
    }) as never)

    await vi.waitUntil(() => provider.startSession.mock.calls.length === 1)
    abort.abort(new DOMException("Invocation timed out", "TimeoutError"))
    await expect(result).rejects.toMatchObject({ name: "TimeoutError" })

    expect(provider.startSession).toHaveBeenCalledOnce()
    expect(provider.sendTurn).not.toHaveBeenCalled()
    expect(provider.close).not.toHaveBeenCalled()
  })

  it("retains a named credential profile lock until late runtime creation is closed", async () => {
    const threadId = "thread-late-runtime"
    const nextThreadId = "thread-after-late-runtime"
    const credentialProfile = `provider-late-${crypto.randomUUID()}`
    const controller = new AbortController()
    const lateRuntime = runtime(threadId, [])
    providerRuntimes.pop()
    let resolveRuntime!: (value: typeof lateRuntime) => void
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    createProviderRuntime.mockImplementationOnce(() => new Promise(resolve => resolveRuntime = resolve) as never)
    const adapter = createProviderAgentAdapter({
      credentialProfile,
      credentials: () => JSON.stringify({ tokens: { access_token: "shared" } }),
      provider: "codex",
    })
    const runtimeCalls = createProviderRuntime.mock.calls.length
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = adapter.generate(context(threadId, {
      input: { abortSignal: controller.signal, prompt: "hello" },
    }) as never)

    await vi.waitFor(() => expect(createProviderRuntime).toHaveBeenCalledTimes(runtimeCalls + 1))
    controller.abort(new DOMException("cancelled", "AbortError"))
    await expect(result).rejects.toMatchObject({ name: "AbortError" })
    const runtimeCall = createProviderRuntime.mock.lastCall
    expect(runtimeCall).toBeDefined()
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const root = (runtimeCall![0] as { cwd: string }).cwd
    // SAFETY: The mocked Codex runtime call records the credential homePath setting.
    const homePath = (runtimeCall![0].settings as { homePath: string }).homePath
    await expect(access(root)).resolves.toBeUndefined()
    runtime(nextThreadId, [event("turn.completed", nextThreadId, { state: "completed" }, { turnId: "turn-1" })])
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const next = adapter.generate(context(nextThreadId) as never)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(createProviderRuntime).toHaveBeenCalledTimes(runtimeCalls + 1)
    resolveRuntime(lateRuntime)
    await vi.waitFor(() => expect(lateRuntime.close).toHaveBeenCalledOnce())
    await expect(next).resolves.toBeDefined()
    expect(createProviderRuntime).toHaveBeenCalledTimes(runtimeCalls + 2)
    await vi.waitFor(() => expect(access(root)).rejects.toMatchObject({ code: "ENOENT" }))
    await rm(homePath, { force: true, recursive: true })
  })

  it("quarantines a named credential profile when late runtime creation fails to close", async () => {
    const threadId = "thread-late-runtime-close-rejection"
    const credentialProfile = `provider-late-close-rejection-${crypto.randomUUID()}`
    const controller = new AbortController()
    const lateRuntime = runtime(threadId, [])
    providerRuntimes.pop()
    lateRuntime.close.mockRejectedValueOnce(new Error("close failed"))
    let resolveRuntime!: (value: typeof lateRuntime) => void
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    createProviderRuntime.mockImplementationOnce(() => new Promise(resolve => resolveRuntime = resolve) as never)
    const options = {
      credentialProfile,
      credentials: () => JSON.stringify({ tokens: { access_token: "shared" } }),
      provider: "codex" as const,
    }
    const adapter = createProviderAgentAdapter(options)
    const runtimeCalls = createProviderRuntime.mock.calls.length
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = adapter.generate(context(threadId, {
      input: { abortSignal: controller.signal, prompt: "hello" },
    }) as never)

    await vi.waitFor(() => expect(createProviderRuntime).toHaveBeenCalledTimes(runtimeCalls + 1))
    controller.abort(new DOMException("cancelled", "AbortError"))
    await expect(result).rejects.toMatchObject({ name: "AbortError" })
    resolveRuntime(lateRuntime)
    await vi.waitFor(() => expect(lateRuntime.close).toHaveBeenCalledOnce())
    // SAFETY: This fixture intentionally constructs the exact asserted runtime contract.
    await expect(createProviderAgentAdapter(options).generate(context(`${threadId}-next`) as never)).rejects.toThrow("is unavailable until this process restarts")
  })

  it("preserves cancellation when waitUntil rejects late cleanup registration", async () => {
    const threadId = "thread-late-runtime-wait-until"
    const lateRuntime = runtime(threadId, [])
    providerRuntimes.pop()
    let resolveRuntime!: (value: typeof lateRuntime) => void
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    createProviderRuntime.mockImplementationOnce(() => new Promise(resolve => resolveRuntime = resolve) as never)
    const invocation = context(threadId)
    const controller = new AbortController()
    const cancelled = new Error("cancelled")
    invocation.runtime.waitUntil = () => {
      throw new Error("registration failed")
    }
    const runtimeCalls = createProviderRuntime.mock.calls.length
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = createProviderAgentAdapter({ provider: "codex" }).generate({
      ...invocation,
      input: { abortSignal: controller.signal, prompt: "hello" },
    } as never)

    await vi.waitFor(() => expect(createProviderRuntime).toHaveBeenCalledTimes(runtimeCalls + 1))
    controller.abort(cancelled)
    await expect(result).rejects.toBe(cancelled)
    const runtimeCall = createProviderRuntime.mock.calls[runtimeCalls]
    expect(runtimeCall).toBeDefined()
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const root = (runtimeCall![0] as { cwd: string }).cwd
    resolveRuntime(lateRuntime)
    await vi.waitFor(() => expect(lateRuntime.close).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(access(root)).rejects.toMatchObject({ code: "ENOENT" }))
  })

  it("removes the Workspace root when late runtime creation rejects", async () => {
    const threadId = "thread-late-runtime-rejection"
    const runtimeCalls = createProviderRuntime.mock.calls.length
    const controller = new AbortController()
    const cancelled = new DOMException("cancelled", "AbortError")
    let rejectRuntime!: (reason: unknown) => void
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    createProviderRuntime.mockImplementationOnce(() => new Promise((_resolve, reject) => rejectRuntime = reject) as never)
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = createProviderAgentAdapter({ provider: "codex" }).generate(context(threadId, {
      input: { abortSignal: controller.signal, prompt: "hello" },
    }) as never)

    await vi.waitFor(() => expect(createProviderRuntime).toHaveBeenCalledTimes(runtimeCalls + 1))
    controller.abort(cancelled)
    await expect(result).rejects.toBe(cancelled)
    const runtimeCall = createProviderRuntime.mock.lastCall
    expect(runtimeCall).toBeDefined()
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const root = (runtimeCall![0] as { cwd: string }).cwd
    await expect(access(root)).resolves.toBeUndefined()
    rejectRuntime(new Error("late startup failed"))
    await vi.waitFor(() => expect(access(root)).rejects.toMatchObject({ code: "ENOENT" }))
  })

  it("retains thread ownership until late Workspace preparation closes", async () => {
    const abort = new AbortController()
    const threadId = "thread-late-workspace"
    let finishPreparation!: (session: Record<string, unknown>) => void
    let finishClose!: () => void
    let lateRoot = ""
    const close = vi.fn(() => new Promise<void>(resolve => finishClose = resolve))
    const workspace = {
      fs: {},
      startSession: vi.fn(async (options: { target: string }) => {
        lateRoot = options.target
        await mkdir(lateRoot, { recursive: true })
        await writeFile(`${lateRoot}/late`, "owned")
        return await new Promise<Record<string, unknown>>(resolve => finishPreparation = resolve)
      }),
      tools: {},
    }
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const first = adapter.generate(context(threadId, {
      input: { prompt: "hello", abortSignal: abort.signal },
      workspace,
      workspaceDefinition: { mode: "write", name: "docs" },
      workspaceMode: "write",
    }) as never)

    await vi.waitUntil(() => typeof finishPreparation === "function")
    abort.abort(new DOMException("Invocation timed out", "TimeoutError"))
    await expect(first).rejects.toMatchObject({ name: "TimeoutError" })
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const second = adapter.generate(context(threadId) as never)
    finishPreparation({
      close,
      commit: async () => undefined,
      diff: async () => ({ entries: [] }),
      exec: async () => ({ code: 0, stderr: "", stdout: "" }),
      readFile: async () => new Uint8Array(),
    })
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
    await expect(access(`${lateRoot}/late`)).resolves.toBeUndefined()
    expect(provider.startSession).not.toHaveBeenCalled()
    finishClose()

    await expect(second).resolves.toBeDefined()
    await expect(access(lateRoot)).rejects.toMatchObject({ code: "ENOENT" })
    expect(provider.startSession).toHaveBeenCalledOnce()
  })

  it("stops provider startup that settles after timeout before closing its runtime", async () => {
    const abort = new AbortController()
    const threadId = "thread-late-start"
    let finishStartup!: () => void
    const provider = runtime(threadId, [], { onStartSession: () => new Promise<void>(resolve => finishStartup = resolve) })
    const waitUntil = vi.fn((promise: Promise<unknown>) => void promise.catch(() => undefined))
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = adapter.generate(context(threadId, {
      input: { prompt: "hello", abortSignal: abort.signal },
      runtime: {
        memo: (_key: string, create: () => unknown) => create(),
        run: { runId: `run-${threadId}`, threadId },
        runtime: "vite",
        runtimeConfig: {},
        waitUntil,
      },
    }) as never)

    await vi.waitUntil(() => typeof finishStartup === "function")
    abort.abort(new DOMException("Invocation timed out", "TimeoutError"))
    await expect(result).rejects.toMatchObject({ name: "TimeoutError" })
    expect(provider.close).not.toHaveBeenCalled()
    finishStartup()
    await vi.waitFor(() => expect(provider.close).toHaveBeenCalledOnce())
    expect(provider.stopSession).toHaveBeenCalledWith(threadId)
    expect(waitUntil).toHaveBeenCalledTimes(2)
  })

  it("stops deferred provider work before closing the Workspace", async () => {
    const abort = new AbortController()
    const threadId = "thread-late-start-workspace"
    let finishStartup!: () => void
    const provider = runtime(threadId, [], { onStartSession: () => new Promise<void>(resolve => finishStartup = resolve) })
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = adapter.generate(context(threadId, {
      input: { prompt: "hello", abortSignal: abort.signal },
      workspace: { fs: {}, startSession: vi.fn(async () => session), tools: {} },
      workspaceDefinition: { mode: "write", name: "docs" },
    }) as never)

    await vi.waitUntil(() => typeof finishStartup === "function")
    abort.abort(new DOMException("Invocation timed out", "TimeoutError"))
    await expect(result).rejects.toMatchObject({ name: "TimeoutError" })
    expect(session.close).not.toHaveBeenCalled()
    finishStartup()
    await vi.waitFor(() => expect(provider.close).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(session.close).toHaveBeenCalledOnce())
    expect(provider.stopSession).toHaveBeenCalledWith(threadId)
    expect(provider.close.mock.invocationCallOrder[0]).toBeLessThan(session.close.mock.invocationCallOrder[0]!)
  })

  it("closes a provider runtime when startup rejects after timeout", async () => {
    const abort = new AbortController()
    const threadId = "thread-late-start-rejection"
    let rejectStartup!: (error: Error) => void
    const provider = runtime(threadId, [], { onStartSession: () => new Promise<void>((_resolve, reject) => rejectStartup = reject) })
    const waitUntil = vi.fn((promise: Promise<unknown>) => void promise.catch(() => undefined))
    const adapter = createProviderAgentAdapter({ provider: "codex" })
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const result = adapter.generate(context(threadId, {
      input: { prompt: "hello", abortSignal: abort.signal },
      runtime: {
        memo: (_key: string, create: () => unknown) => create(),
        run: { runId: `run-${threadId}`, threadId },
        runtime: "vite",
        runtimeConfig: {},
        waitUntil,
      },
    }) as never)

    await vi.waitUntil(() => typeof rejectStartup === "function")
    abort.abort(new DOMException("Invocation timed out", "TimeoutError"))
    await expect(result).rejects.toMatchObject({ name: "TimeoutError" })
    rejectStartup(new Error("late startup failed"))
    await vi.waitFor(() => expect(provider.close).toHaveBeenCalledOnce())
    expect(provider.stopSession).not.toHaveBeenCalled()
    expect(waitUntil).toHaveBeenCalledTimes(2)
  })

  it("closes the Workspace when provider shutdown fails", async () => {
    const threadId = "thread-close-failure"
    const provider = runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    provider.close.mockRejectedValueOnce(new Error("provider close failed"))
    const session = {
      close: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      diff: vi.fn(async () => ({ entries: [] })),
      exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
      readFile: vi.fn(async () => new Uint8Array()),
    }
    const adapter = createProviderAgentAdapter({ provider: "codex" })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(adapter.generate(context(threadId, {
      workspace: { fs: {}, startSession: vi.fn(async () => session), tools: {} },
      workspaceDefinition: { mode: "write", name: "docs" },
    }) as never)).rejects.toThrow("cleanup failed")

    expect(session.close).toHaveBeenCalledOnce()
  })
})

describe("Provider Agent Driver session log", () => {
  it("keeps a private session log and reports its path beside structured output", async () => {
    const threadId = "session-log-survives"
    const root = await mkdtemp(join(tmpdir(), "vitehub-session-log-"))
    const sessionLog = join(root, `${threadId}.ndjson`)
    try {
      await chmod(root, 0o755)
      runtime(threadId, [
        event("content.delta", threadId, { delta: '{"answer":"ready"}', streamKind: "assistant_text" }, { itemId: "message-1", turnId: "turn-1" }),
        event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
      ])
      const resolveSessionLog = vi.fn(() => sessionLog)
      const agent = defineAgent({ driver: codexDriver({ sessionLog: resolveSessionLog, output: { schema: z.object({ answer: z.string() }) } }), runtime: false })

      const [error, result] = await runAgent(agent, { prompt: "write a file" }, { runtimeContext: {
        memo: <T>(_key: string, create: () => T) => create(),
        run: { runId: `run-${threadId}`, threadId },
        runtime: "vite",
        waitUntil: vi.fn(),
      } })

      expect(error).toBeUndefined()
      expect(resolveSessionLog).toHaveBeenCalledOnce()
      expect(result).toMatchObject({ output: { answer: "ready" }, sessionLog })
      expect((await stat(sessionLog)).mode & 0o777).toBe(0o600)
      const log = await readFile(sessionLog, "utf8")
      expect(readAgentSession("codex", log)).toMatchObject({ id: threadId, provider: "codex", status: "completed" })
      const lines = log.trim().split("\n").map(line => JSON.parse(line) as { type: string })
      expect(lines[0]).toMatchObject({ type: "meta", kind: "codex", threadId })
      expect(lines.map(line => line.type)).toEqual(["meta", "content.delta", "turn.completed"])
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it.each([false, true])("reports the session log path from runAgentForTest() (structured output: %s)", async (structured) => {
    const threadId = "session-log-test-runner"
    const root = await mkdtemp(join(tmpdir(), "vitehub-session-log-"))
    const sessionLog = join(root, `${threadId}.ndjson`)
    try {
      runtime(threadId, [
        event("content.delta", threadId, { delta: '{"answer":"ready"}', streamKind: "assistant_text" }, { itemId: "message-1", turnId: "turn-1" }),
        event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" }),
      ])
      const output = structured ? { schema: z.object({ answer: z.string() }) } : undefined
      const agent = defineAgent({ driver: codexDriver({ sessionLog, output }), runtime: false })

      const result = await runAgentForTest(agent, { run: { runId: `run-${threadId}`, threadId }, runtime: "vite", runtimeConfig: {} }, { prompt: "write a file" })

      expect(result.sessionLog).toBe(sessionLog)
      if (structured) expect(result.raw).toEqual({ answer: "ready" })
      expect(readAgentSession("codex", await readFile(sessionLog, "utf8"))).toMatchObject({ id: threadId, status: "completed" })
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it.each([false, true])("keeps custom Driver data out of session log metadata (schema keeps field: %s)", async (keepField) => {
    const raw = { answer: "ready", sessionLog: "draft" }
    const agent = defineAgent({
      driver: {
        run: () => raw,
        output: { schema: keepField ? z.object({ answer: z.string(), sessionLog: z.string() }) : z.object({ answer: z.string() }) },
      },
      runtime: false,
    })

    const result = await runAgentForTest(agent, { runtime: "vite", runtimeConfig: {} }, { prompt: "hello" })

    expect(result.raw).toEqual(keepField ? raw : { answer: "ready" })
    expect(result).not.toHaveProperty("sessionLog")
  })

  it.each(["directory", "full device"])("contains log I/O errors for a %s", async (destination) => {
    if (destination === "full device" && process.platform !== "linux") return
    const root = await mkdtemp(join(tmpdir(), "vitehub-session-log-"))
    const threadId = "session-log-io-error"
    const provider = runtime(threadId, [])
    try {
      const adapter = createProviderAgentAdapter({ provider: "codex", sessionLog: destination === "directory" ? root : "/dev/full" })
      await expect(adapter.generate(context(threadId) as never)).rejects.toMatchObject({ code: destination === "directory" ? "EISDIR" : "ENOSPC" })
      expect(provider.close).toHaveBeenCalledOnce()
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("does not resolve the retained log for a timed auxiliary run", async () => {
    const threadId = "timed-auxiliary"
    const sessionLog = vi.fn(() => { throw new Error("Auxiliary run resolved sessionLog") })
    runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
    const auxiliary = markAuxiliaryMessageChannelInstructionContext(context(threadId, { input: { prompt: "name the thread", timeout: 10_000 } }))
    await createProviderAgentAdapter({ provider: "codex", sessionLog }).generate(auxiliary as never)
    expect(sessionLog).not.toHaveBeenCalled()
  })

  it("appends follow-up turns to the Invocation log without another metadata line", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-session-log-"))
    const threadId = "session-log-follow-up"
    const path = join(root, "events.ndjson")
    const sessionLog = vi.fn(() => path)
    const adapter = createProviderAgentAdapter({ provider: "codex", sessionLog })
    const invocation = context(threadId)
    try {
      await writeFile(path, "", { mode: 0o640 })
      for (const prompt of ["first turn", "follow-up turn"]) {
        runtime(threadId, [event("turn.completed", threadId, { state: "completed" }, { turnId: "turn-1" })])
        await expect(adapter.generate({ ...invocation, input: { prompt } } as never)).resolves.toMatchObject({ sessionLog: path })
      }
      expect(sessionLog).toHaveBeenCalledOnce()
      expect((await stat(path)).mode & 0o777).toBe(0o640)
      const lines = (await readFile(path, "utf8")).trim().split("\n").map(line => JSON.parse(line) as { type: string })
      expect(lines.map(line => line.type)).toEqual(["meta", "turn.completed", "turn.completed"])
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("rejects a session log that is not a file path", () => {
    expect(() => defineAgent({ driver: codexDriver({ sessionLog: " " }), runtime: false })).toThrow(expect.objectContaining({ code: "AGENT_R0476" }))
  })
})

import { fixtureSession, type OpenFixtureOptions } from "./fixtures/harness-session.ts"
import { execFile, spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { join, relative } from "node:path"
import { promisify } from "node:util"

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

const relayServers = vi.hoisted(() => [] as import("node:net").Server[])
vi.mock("node:net", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:net")>()
  const createServer = (...args: Parameters<typeof actual.createServer>) => {
    const server = actual.createServer(...args)
    relayServers.push(server)
    return server
  }
  return { ...actual, createServer }
})

const openSession = vi.hoisted(() => vi.fn<(options: OpenFixtureOptions) => Promise<import("ai-harnesses").Session>>())
vi.mock("ai-harnesses", () => ({ getHarness: () => ({ open: openSession }) }))
vi.mock("../src/internal/provider-launch-retry.ts", async importOriginal => ({
  ...await importOriginal<typeof import("../src/internal/provider-launch-retry.ts")>(),
  providerLaunchRetryDelaysMs: [],
}))

const openedSandboxSession = vi.hoisted(() => ({ current: undefined as import("@vite-hub/sandbox").SandboxSession | undefined }))

const sandboxCloseFailure = vi.hoisted(() => ({ error: undefined as Error | undefined }))
vi.mock("@vite-hub/sandbox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vite-hub/sandbox")>()
  const useSandbox: typeof actual.useSandbox = (id, options) => {
    const sandbox = actual.useSandbox(id, options)
    return {
      ...sandbox,
      async open(openOptions) {
        const [error, session] = await sandbox.open(openOptions)
        if (error) return [error, undefined]
        openedSandboxSession.current = session
        const failure = sandboxCloseFailure.error
        if (!failure) return [undefined, session]
        return [undefined, {
          ...session,
          async close() {
            await session.close()
            throw failure
          },
        }]
      },
    }
  }
  return { ...actual, useSandbox }
})

import { defineAgent, type AgentSandboxDefinition, type AgentRuntimeConfig, codexDriver } from "../src/index.ts"
import { resolveAgentHealth } from "../src/health.ts"
import { sandboxSharesHostNetwork, providerSandboxEnvironment, startProviderSandboxRelay, type ProviderSandboxSession } from "../src/internal/provider-sandbox.ts"
import { createProviderAgentAdapter } from "../src/provider-agent.ts"
import { tempDir } from "./support/temp-dir-g.ts"

const execFileAsync = promisify(execFile)

afterEach(async () => {
  await Promise.all(relayServers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
  openSession.mockReset()
  vi.unstubAllEnvs()
  sandboxCloseFailure.error = undefined
  openedSandboxSession.current = undefined
})

interface PullRequestOptions {
  ref: string
  sha: string
  token: string
}

interface SandboxTestInput {
  options: PullRequestOptions
  prompt: string
}

interface LauncherResult {
  code: number | null
  stderr: string
  stdout: string
}

const probeScript = `
const { existsSync, readFileSync } = require("node:fs")
let input = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", chunk => input += chunk)
process.stdin.on("end", () => {
  const home = process.env.HOME
  process.stdout.write(JSON.stringify({
    agents: existsSync(home + "/.codex/AGENTS.md"),
    argv: process.argv.slice(1),
    config: readFileSync(home + "/.config/tool.json", "utf8"),
    cwd: process.cwd(),
    env: {
      SANDBOX_TOKEN: process.env.SANDBOX_TOKEN,
      DRIVER_VALUE: process.env.DRIVER_VALUE,
      HOST_ONLY: process.env.VITEHUB_SANDBOX_TEST_HOST_ONLY,
      RUNTIME_TOKEN: process.env.VITEHUB_MCP_BEARER_TOKEN,
    },
    home,
    input,
    readme: readFileSync("README.md", "utf8"),
  }))
  process.stderr.write("probe stderr\\n")
})
`

function providerRuntime(threadId: string, onStartSession: (input: { cwd: string }) => Promise<void>) {
  const open = vi.fn(async (options: OpenFixtureOptions) => {
    expect(options.threadId).toBe(threadId)
    await onStartSession(options)
    return fixtureSession(options)
  })
  openSession.mockImplementationOnce(open)
  return open
}

function invocationContext(threadId: string, input: SandboxTestInput) {
  const values = new Map<string, unknown>()
  return {
    context: {
      entries: () => values.entries(),
      get: (key: string) => values.get(key),
      has: (key: string) => values.has(key),
      set: (key: string, value: unknown) => values.set(key, value),
      toJSON: () => Object.fromEntries(values),
    },
    input,
    invoker: { id: "invoker", kind: "user" },
    messages: [],
    prompt: input.prompt,
    runtime: {
      memo: <T>(_key: string, create: () => T) => create(),
      run: { runId: `run-${threadId}`, threadId },
      runtime: "vite",
      runtimeConfig: {},
      waitUntil: () => undefined,
    },
  }
}

async function runLauncher(path: string, args: string[], options: { cwd: string, env: Record<string, string>, keepStdinOpen?: boolean, stdin: string }) {
  const child = spawn(path, args, { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] })
  let stdout = ""
  let stderr = ""
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => stdout += chunk)
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => stderr += chunk)
  if (options.keepStdinOpen) child.stdin.write(options.stdin)
  else child.stdin.end(options.stdin)
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject)
    child.once("close", resolve)
  })
  child.stdin.destroy()
  return { code, stderr, stdout } satisfies LauncherResult
}

async function temporaryRoot() {
  return tempDir("vitehub-agent-sandbox-")
}

async function gitRepository(root: string) {
  const repository = join(root, "repository")
  await mkdir(repository)
  const git = (args: string[]) => execFileAsync("git", ["-C", repository, ...args])
  await git(["init", "--initial-branch=main"])
  await writeFile(join(repository, "README.md"), "first\n")
  await git(["add", "README.md"])
  await git(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-m", "first"])
  const first = (await git(["rev-parse", "HEAD"])).stdout.trim()
  await git(["branch", "first"])
  await writeFile(join(repository, "README.md"), "second\n")
  await git(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-am", "second"])
  const second = (await git(["rev-parse", "HEAD"])).stdout.trim()
  return { first, repository, second }
}

type TestSandbox = AgentSandboxDefinition<AgentRuntimeConfig, PullRequestOptions>

function testSandbox(repository: string, requires: TestSandbox["requires"] = []): TestSandbox {
  return {
    checkout: {
      ref: ({ input }) => input.options?.ref,
      remote: async () => repository,
      sha: ({ input }) => input.options?.sha,
    },
    env: { SANDBOX_TOKEN: ({ input }) => input.options?.token },
    home: {
      files: {
        ".config/tool.json": { contents: ({ input }) => JSON.stringify({ sha: input.options?.sha }) },
      },
    },
    requires: ["git", ...requires],
    runtime: "trusted-host",
  }
}

describe("Agent Sandbox definitions", () => {
  it("accepts a built-in provider Driver and exposes the Sandbox definition", () => {
    const sandbox = { runtime: "trusted-host" } as const
    const agent = defineAgent({ sandbox, driver: codexDriver() })
    expect(agent.sandbox).toBe(sandbox)
  })

  it.each([
    ["a Sandbox without runtime", { sandbox: {}, driver: codexDriver() }, "AGENT_R0954"],
    ["a custom Driver", { sandbox: { runtime: "trusted-host" }, driver: { run: () => "ok" } }, "AGENT_R0955"],
    ["driver.launch", { sandbox: { runtime: "trusted-host" }, driver: codexDriver({ launch: { command: "ssh" } }) }, "AGENT_R0956"],
    ["driver.credentials", { sandbox: { runtime: "trusted-host" }, driver: codexDriver({ credentials: () => "{}" }) }, "AGENT_R0957"],
    ["an Agent Workspace", { sandbox: { runtime: "trusted-host" }, driver: codexDriver(), workspace: {} }, "AGENT_R0958"],
  ])("rejects %s at definition time", (_name, options, code) => {
    expect(() => defineAgent(options as never)).toThrow(expect.objectContaining({ code }))
  })

  it("keeps Agents without sandbox unchanged", () => {
    const agent = defineAgent({ driver: codexDriver() })
    expect(agent.sandbox).toBeUndefined()
  })

  it("reports a configured Sandbox in health checks", async () => {
    const withSandbox = await resolveAgentHealth({ sandbox: { runtime: "trusted-host" }, name: "boxed" })
    const withoutSandbox = await resolveAgentHealth({ name: "plain" })
    expect(withSandbox.checks.sandbox).toEqual({ status: "ready" })
    expect(withSandbox.integrations).toEqual({})
    expect(withoutSandbox.checks.sandbox).toBeUndefined()
  })
})

describe("Agent Sandbox environment", () => {
  it("forwards Driver and provider runtime values but keeps host values on the host", () => {
    expect(providerSandboxEnvironment({
      explicit: ["DRIVER_VALUE", "PATH_OVERRIDE"],
      host: { HOST_SECRET: "host", PATH: "/host/bin", VITEHUB_MCP_BEARER_TOKEN: "stale-host-token" },
      prepared: { DRIVER_VALUE: "driver", PATH: "/host/bin", PATH_OVERRIDE: "/driver/bin" },
      received: {
        "BAD-NAME": "value",
        DRIVER_VALUE: "driver",
        HOME: "/host/home",
        HOST_SECRET: "host",
        PATH: "/host/bin",
        PATH_OVERRIDE: "/driver/bin",
        VITEHUB_MCP_BEARER_TOKEN: "runtime",
        XDG_CONFIG_HOME: "/host/config",
      },
    })).toEqual({ DRIVER_VALUE: "driver", PATH_OVERRIDE: "/driver/bin", VITEHUB_MCP_BEARER_TOKEN: "runtime" })
  })

  it("reports boxed provider inspection as unsupported", async () => {
    const agent = defineAgent({ sandbox: { runtime: "trusted-host" }, driver: codexDriver() })
    expect(await agent.status?.({ runtime: "unknown", memo: vi.fn(), waitUntil: vi.fn() })).toMatchObject({
      readiness: "unsupported",
      reason: "Provider inspection inside an Agent Sandbox is not supported.",
    })
  })

  it("names a file-named Agent by its identity in an unsupported status", async () => {
    const agent = defineAgent({ driver: { run: () => ({ text: "ok" }) } })
    expect(await agent.status?.({ agentIdentity: { name: "support" }, runtime: "unknown", memo: vi.fn(), waitUntil: vi.fn() })).toMatchObject({
      agent: "support",
      readiness: "unsupported",
    })
  })

  it("identifies runtimes that share the ViteHub network", () => {
    expect(sandboxSharesHostNetwork("trusted-host")).toBe(true)
    expect(sandboxSharesHostNetwork({ kind: "trusted-host" })).toBe(true)
    expect(sandboxSharesHostNetwork({ kind: "crabbox", network: "direct" })).toBe(true)
    expect(sandboxSharesHostNetwork({ kind: "crabbox", profile: "remote" })).toBe(false)
    expect(sandboxSharesHostNetwork("crabbox")).toBe(false)
    const custom = { name: "ssh", open: vi.fn(), prepare: vi.fn() }
    expect(sandboxSharesHostNetwork({ ...custom, network: "direct" })).toBe(true)
    expect(sandboxSharesHostNetwork(custom)).toBe(false)
  })
})

describe("Agent Sandbox relay", () => {
  it("rejects host Capability tools in a Sandbox without a shared network before provider startup", async () => {
    const root = await temporaryRoot()
    const { first, repository } = await gitRepository(root)
    const runtime = providerRuntime("sandbox-isolated-tools", async () => undefined)
    const context = {
      ...invocationContext("sandbox-isolated-tools", { prompt: "repair", options: { ref: "refs/heads/first", sha: first, token: "token" } }),
      tools: { repair: { name: "repair", description: "Host repair", inputSchema: { type: "object" }, execute: vi.fn() } },
    }
    await expect(createProviderAgentAdapter<PullRequestOptions>({
      sandbox: { ...testSandbox(repository), runtime: { kind: "crabbox", profile: "remote" } },
      provider: "codex",
      permissions: "allow-edits-unattended",
      providerSettings: { binaryPath: process.execPath },
    }).generate(context as never)).rejects.toMatchObject({ code: "AGENT_R0961" })
    expect(runtime).not.toHaveBeenCalled()
    expect(openedSandboxSession.current).toBeUndefined()
  })
  it("materializes nested pull request Skills in the provider skill root of Sandbox Home", async () => {
    const threadId = "thread-nested-pull-request-provider-root"
    let root = ""
    providerRuntime(threadId, async ({ cwd }) => {
      expect(cwd).toBe(join(root, "portal"))
      const result = await openedSandboxSession.current!.exec("sh", ["-c", 'cat "$HOME/.agents/skills/review/SKILL.md"'])
      expect(result.stdout).toBe("review skill")
      expect(result.ok).toBe(true)
      const copies = await openedSandboxSession.current!.exec("sh", ["-c", 'ls -d "$HOME/.codex/skills" "$HOME/.claude/skills" .agents .codex .claude portal/.agents portal/.codex portal/.claude 2>/dev/null; true'])
      expect(copies.stdout).toBe("")
      const options = openSession.mock.lastCall?.[0]
      const launched = await runLauncher(String(options?.settings?.binaryPath), ["-e", "process.stdout.write(process.cwd())"], {
        cwd,
        env: { ...options?.environment },
        stdin: "",
      })
      expect(launched).toMatchObject({ code: 0 })
      expect(launched.stdout).toBe(await realpath(join(openedSandboxSession.current!.cwd, "portal")))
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
      startSession: vi.fn(async (options: { target: string }) => {
        root = options.target
        const checkout = join(root, "portal")
        await mkdir(checkout)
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
        runContext.context.set("pullRequest", {
          pullRequest: {
            head: { ref: "feature", repo: "acme/portal", sha: git("rev-parse", "HEAD").trim() },
            source: { mount: "portal", ref: "refs/pull/42/head", repo: "acme/portal" },
          },
          repository: { fullName: "acme/portal", name: "portal" },
        })
        return session
      }),
      tools: {},
    }
    const runContext = {
      ...invocationContext(threadId, { options: { ref: "feature", sha: "a".repeat(40), token: "test" }, prompt: "hello" }),
      workspace,
      workspaceDefinition: { mode: "write", name: "docs" },
      workspaceMode: "write",
    }
    runContext.context.set("agent.colocatedSkills", {
      review: { content: "review skill", workspacePath: ".agents/skills/review/SKILL.md" },
    })
    runContext.context.set("pullRequest", {
      pullRequest: {
        head: { ref: "feature", repo: "acme/portal", sha: "a".repeat(40) },
        number: 42,
        source: { mount: "portal", ref: "refs/pull/42/head", repo: "acme/portal" },
      },
      repository: { fullName: "acme/portal", name: "portal" },
    })

    await expect(createProviderAgentAdapter({ sandbox: { cwd: () => root, runtime: "trusted-host" }, provider: "codex", providerSettings: { binaryPath: process.execPath } }).generate(runContext as never)).resolves.toMatchObject({ text: "" })
    expect(session.exec.mock.calls.some(([command, args = []]) => command === "git" && args.join(" ") === "init -q")).toBe(true)
  })


  it.each(["relay.mjs", "provider"])("closes the listening server when writing %s fails", async (blockedFile) => {
    const root = await temporaryRoot()
    await mkdir(join(root, blockedFile))
    await expect(startProviderSandboxRelay({
      sandbox: { session: { cwd: "/sandbox/work" } } as unknown as ProviderSandboxSession,
      command: "provider",
      diagnosticPath: join(root, "diagnostic.json"),
      environment: () => ({}),
      launchRoot: root,
      localRoot: join(root, "local"),
    })).rejects.toMatchObject({ code: "EISDIR" })
    await vi.waitFor(() => expect(relayServers.at(-1)?.listening).toBe(false))
  })

  it("lets Agent cleanup kill a SIGTERM-resistant provider and sync its Sandbox cwd", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    await mkdir(workspace)
    const threadId = "sandbox-resistant-provider"
    let launcher: ReturnType<typeof spawn> | undefined
    let launcherClosed: Promise<unknown> | undefined
    providerRuntime(threadId, async ({ cwd }) => {
      const options = openSession.mock.lastCall?.[0]
      const script = "process.on('SIGTERM', () => {}); require('node:fs').writeFileSync('saved.txt', 'preserved'); process.stdout.write('ready'); setInterval(() => {}, 1000)"
      launcher = spawn(String(options?.settings?.binaryPath), ["-e", script], { cwd, env: { ...options?.environment }, stdio: ["pipe", "pipe", "ignore"] })
      launcherClosed = new Promise(resolve => launcher!.once("close", resolve))
      await once(launcher.stdout!, "data")
    })
    const invocation = createProviderAgentAdapter<PullRequestOptions>({
      sandbox: { cwd: workspace, runtime: "trusted-host" },
      provider: "codex",
      providerSettings: { binaryPath: process.execPath },
    }).generate(invocationContext(threadId, { prompt: "review", options: { ref: "", sha: "", token: "" } }) as never)
    let finished = false
    let failure: unknown
    const settled = Promise.resolve(invocation).then(() => { finished = true }, (error: unknown) => { failure = error; finished = true })
    try {
      await vi.waitFor(() => expect(finished).toBe(true), { timeout: 2000 })
      expect(failure).toBeUndefined()
      expect(await readFile(join(workspace, "saved.txt"), "utf8")).toBe("preserved")
      await launcherClosed
    }
    finally {
      await openedSandboxSession.current?.close()
      await settled
      launcher?.kill("SIGKILL")
      await launcherClosed
    }
  })

  it("forwards a large output snapshot and the frames that follow it byte for byte", async () => {
    const root = await temporaryRoot()
    const snapshot = "🌊".repeat(512 * 1024)
    const output = (...chunks: string[]) => new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(Buffer.from(chunk))
        controller.close()
      },
    })
    const child = {
      kill: async () => {},
      stderr: output("warning"),
      stdin: new WritableStream<Uint8Array>(),
      stdout: output("start", snapshot, "", "end"),
      wait: async () => ({ code: 7 }),
    }
    const relay = await startProviderSandboxRelay({
      sandbox: { session: { cwd: "/sandbox/work" }, spawn: async () => child } as unknown as ProviderSandboxSession,
      command: "provider",
      diagnosticPath: join(root, "diagnostic.json"),
      environment: () => ({}),
      launchRoot: root,
      localRoot: join(root, "local"),
    })
    try {
      const result = await runLauncher(relay.launcher, [], { cwd: root, env: {}, stdin: "" })
      expect(result).toEqual({ code: 7, stderr: "warning", stdout: `start${snapshot}end` })
    }
    finally {
      await relay.close()
    }
  })

  it("stops pulling Sandbox output while the runtime consumer is paused", async () => {
    const root = await temporaryRoot()
    const totalChunks = 256
    let pulled = 0
    let output: ReadableStreamDefaultController<Uint8Array> | undefined
    let finish: ((exit: { code: number }) => void) | undefined
    const exited = new Promise<{ code: number }>(resolve => finish = resolve)
    const child = {
      kill: async () => {
        if (pulled < totalChunks) output?.close()
        finish?.({ code: 0 })
      },
      stderr: new ReadableStream<Uint8Array>({ start: controller => controller.close() }),
      stdin: new WritableStream<Uint8Array>(),
      stdout: new ReadableStream<Uint8Array>({
        start: controller => output = controller,
        pull: (controller) => {
          controller.enqueue(new Uint8Array(64 * 1024))
          pulled++
          if (pulled === totalChunks) {
            controller.close()
            finish?.({ code: 0 })
          }
        },
      }),
      wait: () => exited,
    }
    const relay = await startProviderSandboxRelay({
      sandbox: { session: { cwd: "/sandbox/work" }, spawn: async () => child } as unknown as ProviderSandboxSession,
      command: "provider",
      diagnosticPath: join(root, "diagnostic.json"),
      environment: () => ({}),
      launchRoot: root,
      localRoot: join(root, "local"),
    })
    const launcher = spawn(relay.launcher, [], { stdio: ["pipe", "pipe", "ignore"] })
    const closed = new Promise<number | null>(resolve => launcher.once("close", resolve))
    try {
      launcher.stdin.end()
      await vi.waitFor(() => expect(pulled).toBeGreaterThan(1))
      await new Promise(resolve => setTimeout(resolve, 100))
      const pausedCount = pulled
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(pulled).toBe(pausedCount)
      expect(pulled).toBeLessThan(totalChunks)
      launcher.stdout.resume()
      expect(await closed).toBe(0)
      expect(pulled).toBe(totalChunks)
    }
    finally {
      launcher.kill("SIGKILL")
      await relay.close()
      await closed
    }
  })

  it("asks the Sandbox runtime to keep provider input open", async () => {
    const root = await temporaryRoot()
    const spawnOptions: unknown[] = []
    const child = {
      kill: async () => undefined,
      stderr: new ReadableStream<Uint8Array>({ start: controller => controller.close() }),
      stdin: new WritableStream<Uint8Array>(),
      stdout: new ReadableStream<Uint8Array>({ start: controller => controller.close() }),
      wait: async () => ({ code: 0 }),
    }
    const relay = await startProviderSandboxRelay({
      sandbox: {
        session: { cwd: "/sandbox/work" },
        spawn: async (_command: string, _args: string[], options: unknown) => {
          spawnOptions.push(options)
          return child
        },
      } as unknown as ProviderSandboxSession,
      command: "provider",
      diagnosticPath: join(root, "diagnostic.json"),
      environment: () => ({}),
      launchRoot: root,
      localRoot: join(root, "local"),
    })
    const launcher = spawn(relay.launcher, [], { stdio: ["pipe", "ignore", "ignore"] })
    const closed = new Promise<number | null>(resolve => launcher.once("close", resolve))
    try {
      launcher.stdin.end()
      expect(await closed).toBe(0)
      expect(spawnOptions).toEqual([expect.objectContaining({ stdin: true })])
    }
    finally {
      launcher.kill("SIGKILL")
      await relay.close()
    }
  })

  it("stops a Sandbox process that starts after its relay connection closed", async () => {
    const root = await temporaryRoot()
    let started: (() => void) | undefined
    const spawnCalled = new Promise<void>(resolve => started = resolve)
    let finishSpawn: (() => void) | undefined
    const spawnReleased = new Promise<void>(resolve => finishSpawn = resolve)
    const kill = vi.fn(async () => undefined)
    const child = {
      kill,
      stderr: new ReadableStream<Uint8Array>(),
      stdin: new WritableStream<Uint8Array>(),
      stdout: new ReadableStream<Uint8Array>(),
      wait: () => new Promise<{ code: number }>(() => undefined),
    }
    const sandbox = {
      home: "/sandbox/home",
      session: { cwd: "/sandbox/work" },
      spawn: async () => {
        started?.()
        await spawnReleased
        return child
      },
    }
    const relay = await startProviderSandboxRelay({
      sandbox: sandbox as unknown as ProviderSandboxSession,
      command: "provider",
      diagnosticPath: join(root, "diagnostic.json"),
      environment: () => ({}),
      launchRoot: root,
      localRoot: join(root, "local"),
    })
    const launcher = spawn(relay.launcher, [], { stdio: ["pipe", "ignore", "ignore"] })
    const launcherClosed = new Promise(resolve => launcher.once("close", resolve))
    await spawnCalled
    let closed = false
    const closing = relay.close().then(() => { closed = true })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(closed).toBe(false)
    finishSpawn?.()
    await closing
    await vi.waitFor(() => expect(kill).toHaveBeenCalled())
    launcher.kill("SIGKILL")
    await launcherClosed
  })
})

describe("Agent Sandbox provider execution", () => {
  it("runs the provider from an independent authoritative Sandbox cwd", async () => {
    const root = await temporaryRoot()
    const workspace = join(root, "workspace")
    await mkdir(workspace)
    await writeFile(join(workspace, "README.md"), "independent checkout\n")
    const threadId = "sandbox-independent-cwd"
    let sibling = ""
    let embedded = ""
    let embeddedPrefix = ""
    let url = ""
    let command = ""
    let atReference = ""
    let quotedPath = ""
    let unicodeSibling = ""
    let plusSibling = ""
    let launched: LauncherResult | undefined
    providerRuntime(threadId, async ({ cwd }) => {
      expect(cwd).not.toBe(workspace)
      sibling = `${cwd}ist/config`
      embedded = `prefix${cwd}suffix`
      embeddedPrefix = `prefixé${cwd}`
      url = `URL=file://${cwd}#section`
      command = `CMD=${cwd}&pwd`
      atReference = `@${cwd}/notes.txt`
      quotedPath = `\`${cwd}/notes.txt\``
      unicodeSibling = `${cwd}é/config`
      plusSibling = `${cwd}+archive/config`
      const options = openSession.mock.lastCall?.[0]
      const script = "let input = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', chunk => input += chunk); process.stdin.on('end', () => process.stdout.write(JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(1), input, readme: require('node:fs').readFileSync('README.md', 'utf8'), mapped: process.env.PROVIDER_PATH, sibling: process.env.PROVIDER_SIBLING, text: process.env.PROVIDER_TEXT, embeddedPrefix: process.env.PROVIDER_EMBEDDED_PREFIX, url: process.env.PROVIDER_URL, command: process.env.PROVIDER_COMMAND, atReference: process.env.PROVIDER_AT_REFERENCE, quotedPath: process.env.PROVIDER_QUOTED_PATH, unicodeSibling: process.env.PROVIDER_UNICODE_SIBLING, plusSibling: process.env.PROVIDER_PLUS_SIBLING })))"
      const largeArgument = "界".repeat(24 * 1024)
      const longLine = "🌍".repeat(64 * 1024)
      launched = await runLauncher(String(options?.settings?.binaryPath), ["-e", script, join(cwd, "notes.txt"), sibling, largeArgument], {
        cwd,
        env: { ...options?.environment, PROVIDER_PATH: join(cwd, "notes.txt"), PROVIDER_SIBLING: sibling, PROVIDER_TEXT: embedded, PROVIDER_EMBEDDED_PREFIX: embeddedPrefix, PROVIDER_URL: url, PROVIDER_COMMAND: command, PROVIDER_AT_REFERENCE: atReference, PROVIDER_QUOTED_PATH: quotedPath, PROVIDER_UNICODE_SIBLING: unicodeSibling, PROVIDER_PLUS_SIBLING: plusSibling },
        stdin: `${cwd}/notes.txt\n${sibling}\n${unicodeSibling}\n${plusSibling}\n${embeddedPrefix}\n${url}\n${command}\n${atReference}\n${quotedPath}\n${longLine} ${cwd}/notes.txt\nlast`,
      })
      expect(launched).toMatchObject({ code: 0 })
      const sandboxCwd = openedSandboxSession.current!.cwd
      expect(JSON.parse(launched.stdout)).toMatchObject({
        argv: [`${sandboxCwd}/notes.txt`, sibling, largeArgument],
        cwd: await realpath(sandboxCwd),
        input: `${sandboxCwd}/notes.txt\n${sibling}\n${unicodeSibling}\n${plusSibling}\n${embeddedPrefix}\nURL=file://${sandboxCwd}#section\nCMD=${sandboxCwd}&pwd\n@${sandboxCwd}/notes.txt\n\`${sandboxCwd}/notes.txt\`\n${longLine} ${sandboxCwd}/notes.txt\nlast`,
        mapped: `${sandboxCwd}/notes.txt`,
        readme: "independent checkout\n",
        sibling,
        text: embedded,
        embeddedPrefix,
        url: `URL=file://${sandboxCwd}#section`,
        command: `CMD=${sandboxCwd}&pwd`,
        atReference: `@${sandboxCwd}/notes.txt`,
        quotedPath: `\`${sandboxCwd}/notes.txt\``,
        unicodeSibling,
        plusSibling,
      })
    })
    await expect(createProviderAgentAdapter<PullRequestOptions>({
      sandbox: { cwd: workspace, runtime: "trusted-host" },
      provider: "codex",
      providerSettings: { binaryPath: process.execPath },
    }).generate(invocationContext(threadId, { prompt: "review", options: { ref: "", sha: "", token: "" } }) as never)).resolves.toMatchObject({ text: "" })
    expect(launched).toMatchObject({ code: 0 })
  })

  it("runs the provider in a Sandbox resolved for each invocation", async () => {
    const root = await temporaryRoot()
    const { first, repository, second } = await gitRepository(root)
    vi.stubEnv("VITEHUB_SANDBOX_TEST_HOST_ONLY", "host")
    const results: Array<{ launched: LauncherResult, localRoot: string }> = []
    const adapter = createProviderAgentAdapter<PullRequestOptions>({
      sandbox: testSandbox(repository),
      env: { DRIVER_VALUE: "driver" },
      instructions: "Follow the Sandbox rules.",
      provider: "codex",
      providerSettings: { binaryPath: process.execPath },
    })

    for (const [threadId, ref, sha, token] of [["sandbox-first", "refs/heads/first", first, "token-a"], ["sandbox-second", "refs/heads/main", second, "token-b"]] as const) {
      providerRuntime(threadId, async ({ cwd }) => {
        const options = openSession.mock.lastCall?.[0]
        const launcher = String(options?.settings?.binaryPath)
        expect(launcher).not.toBe(process.execPath)
        expect(options?.settings?.launchArgs).toContain("developer_instructions=")
        expect(options?.settings?.launchArgs).toContain("Follow the Sandbox rules.")
        const launched = await runLauncher(launcher, ["-e", probeScript, join(cwd, "notes.txt")], {
          cwd,
          env: { ...options?.environment, VITEHUB_MCP_BEARER_TOKEN: "runtime-token" },
          stdin: `{"path":"${cwd}/notes.txt"}\n`,
        })
        results.push({ launched, localRoot: cwd })
      })
      await adapter.generate(invocationContext(threadId, { prompt: "review", options: { ref, sha, token } }) as never)
    }

    expect(results).toHaveLength(2)
    const reports = results.map(({ launched }) => {
      expect(launched).toMatchObject({ code: 0, stderr: "probe stderr\n" })
      return JSON.parse(launched.stdout) as {
        agents: boolean
        argv: string[]
        config: string
        cwd: string
        env: Record<string, string | undefined>
        home: string
        input: string
        readme: string
      }
    })
    expect(reports.map(report => report.readme)).toEqual(["first\n", "second\n"])
    expect(reports.map(report => report.env.SANDBOX_TOKEN)).toEqual(["token-a", "token-b"])
    expect(reports.map(report => JSON.parse(report.config).sha)).toEqual([first, second])
    for (const [index, report] of reports.entries()) {
      const localRoot = results[index]!.localRoot
      expect(report.agents).toBe(false)
      expect(report.env).toMatchObject({ DRIVER_VALUE: "driver", RUNTIME_TOKEN: "runtime-token" })
      expect(report.env.HOST_ONLY).toBeUndefined()
      expect(report.home).not.toBe(process.env.HOME)
      expect(report.cwd).not.toBe(localRoot)
      expect(report.argv).toEqual([`${report.cwd}/notes.txt`])
      expect(report.input).toBe(`{"path":"${report.cwd}/notes.txt"}\n`)
    }
    expect(reports[0]!.cwd).not.toBe(reports[1]!.cwd)
    await expect(readFile(join(reports[0]!.cwd, "README.md"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("reports the Sandbox provider exit code and stderr as a launch failure", async () => {
    const root = await temporaryRoot()
    const { first, repository } = await gitRepository(root)
    const threadId = "sandbox-failure"
    const prefix = "x".repeat(160 * 1024)
    let launched: LauncherResult | undefined
    providerRuntime(threadId, async ({ cwd }) => {
      const options = openSession.mock.lastCall?.[0]
      launched = await runLauncher(String(options?.settings?.binaryPath), ["-e", "process.stderr.write('x'.repeat(160 * 1024) + process.env.SANDBOX_TOKEN + '\\n', () => process.exit(7))"], {
        cwd,
        env: { ...options?.environment },
        stdin: "",
      })
      throw new Error("Codex App Server process exited with code 7")
    })

    await expect(createProviderAgentAdapter<PullRequestOptions>({
      sandbox: { ...testSandbox(repository), home: undefined },
      provider: "codex",
      providerSettings: { binaryPath: process.execPath },
    }).generate(invocationContext(threadId, { prompt: "review", options: { ref: "refs/heads/first", sha: first, token: "token" } }) as never)).rejects.toMatchObject({
      code: "PROVIDER_LAUNCH_FAILED",
      details: { exitCode: 7, stderr: (prefix + "[REDACTED]").slice(-16_384), stderrBytes: prefix.length + 6, stderrTruncated: true },
    })
    expect(launched).toMatchObject({ code: 7, stderr: prefix + "token\n" })
  })

  it.each(["contents", "from", "seed"] as const)("omits launch diagnostics containing Sandbox Home %s credentials", async (source) => {
    const root = await temporaryRoot()
    const { first, repository } = await gitRepository(root)
    const secret = "private-home-credential"
    const sourceRoot = await mkdtemp(join(process.cwd(), ".sandbox-home-test-"))
    onTestFinished(() => rm(sourceRoot, { force: true, recursive: true }))
    const sourcePath = join(sourceRoot, "credentials")
    await writeFile(sourcePath, secret)
    const file = source === "from" ? { from: relative(process.cwd(), sourcePath) } : { contents: async () => secret }
    const home: NonNullable<TestSandbox["home"]> = source === "seed"
      ? { state: { ".config": { key: crypto.randomUUID(), seed: { credentials: file } } } }
      : { files: { ".config/credentials": file } }
    const threadId = `sandbox-home-failure-${source}`
    let launched: LauncherResult | undefined
    providerRuntime(threadId, async ({ cwd }) => {
      const options = openSession.mock.lastCall?.[0]
      launched = await runLauncher(String(options?.settings?.binaryPath), ["-e", "process.stderr.write(require('node:fs').readFileSync(process.env.HOME + '/.config/credentials')); process.exit(7)"], {
        cwd,
        env: { ...options?.environment },
        stdin: "",
      })
      throw new Error("Codex App Server process exited with code 7")
    })
    await expect(createProviderAgentAdapter<PullRequestOptions>({
      sandbox: { ...testSandbox(repository), home, runtime: { kind: "trusted-host", stateRoot: join(root, "state") } },
      provider: "codex",
      providerSettings: { binaryPath: process.execPath },
    }).generate(invocationContext(threadId, { prompt: "review", options: { ref: "refs/heads/first", sha: first, token: "token" } }) as never)).rejects.toMatchObject({
      code: "PROVIDER_LAUNCH_FAILED",
      details: { exitCode: 7, stderr: "[Sandbox Home diagnostic output omitted]" },
    })
    expect(launched).toMatchObject({ code: 7, stderr: secret })
  })

  it("checks Sandbox requirements before the provider starts", async () => {
    const root = await temporaryRoot()
    const { first, repository } = await gitRepository(root)
    const runtime = providerRuntime("sandbox-requires", async () => undefined)

    await expect(createProviderAgentAdapter<PullRequestOptions>({
      sandbox: testSandbox(repository, ["vitehub-missing-sandbox-command"]),
      provider: "codex",
      providerSettings: { binaryPath: process.execPath },
    }).generate(invocationContext("sandbox-requires", { prompt: "review", options: { ref: "refs/heads/first", sha: first, token: "token" } }) as never)).rejects.toThrow("vitehub-missing-sandbox-command")
    expect(runtime).not.toHaveBeenCalled()
  })

  it("ends the relay when the Sandbox provider exits while its input stays open", async () => {
    const root = await temporaryRoot()
    const { first, repository } = await gitRepository(root)
    const threadId = "sandbox-open-input"
    let launched: LauncherResult | undefined
    providerRuntime(threadId, async ({ cwd }) => {
      const options = openSession.mock.lastCall?.[0]
      launched = await runLauncher(String(options?.settings?.binaryPath), ["-e", "process.stdout.write('done\\n'); process.exit(0)"], {
        cwd,
        env: { ...options?.environment },
        keepStdinOpen: true,
        stdin: "{\"id\":1}\n",
      })
    })

    await createProviderAgentAdapter<PullRequestOptions>({
      sandbox: testSandbox(repository),
      provider: "codex",
      providerSettings: { binaryPath: process.execPath },
    }).generate(invocationContext(threadId, { prompt: "review", options: { ref: "refs/heads/first", sha: first, token: "token" } }) as never)
    expect(launched).toMatchObject({ code: 0, stdout: "done\n" })
  })

  it("fails the invocation when the Sandbox session cannot close", async () => {
    const root = await temporaryRoot()
    const { first, repository } = await gitRepository(root)
    const threadId = "sandbox-close-failure"
    sandboxCloseFailure.error = new Error("Sandbox cwd synchronization failed")
    const runtime = providerRuntime(threadId, async () => undefined)

    const invocation = createProviderAgentAdapter<PullRequestOptions>({
      sandbox: testSandbox(repository),
      provider: "codex",
      providerSettings: { binaryPath: process.execPath },
    }).generate(invocationContext(threadId, { prompt: "review", options: { ref: "refs/heads/first", sha: first, token: "token" } }) as never)
    await expect(invocation).rejects.toBeInstanceOf(AggregateError)
    await expect(invocation).rejects.toMatchObject({ errors: expect.arrayContaining([sandboxCloseFailure.error]) })
    expect(runtime).toHaveBeenCalled()
  })

  it("rejects Sandbox execution on Windows hosts before the Sandbox opens", async () => {
    const root = await temporaryRoot()
    const { first, repository } = await gitRepository(root)
    const runtime = providerRuntime("sandbox-windows", async () => undefined)
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!
    Object.defineProperty(process, "platform", { ...platform, value: "win32" })
    try {
      await expect(createProviderAgentAdapter<PullRequestOptions>({
        sandbox: testSandbox(repository),
        provider: "codex",
        providerSettings: { binaryPath: process.execPath },
      }).generate(invocationContext("sandbox-windows", { prompt: "review", options: { ref: "refs/heads/first", sha: first, token: "token" } }) as never)).rejects.toMatchObject({
        code: "AGENT_R0963",
        message: expect.stringContaining("POSIX Node host"),
      })
    }
    finally {
      Object.defineProperty(process, "platform", platform)
    }
    expect(runtime).not.toHaveBeenCalled()
  })
})

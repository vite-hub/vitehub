import { execFileSync, spawnSync } from "node:child_process"
import * as childProcess from "node:child_process"
import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import { access, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { promisify } from "node:util"
import { cliproxy, google } from "@vite-hub/gateways"
import { serveSsh, sshLaunch } from "@vite-hub/sandbox/ssh"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("#vitehub/agent/registry", () => ({ default: {}, loadAgentHost: async () => {} }))
vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:child_process")>()
  return { ...original, spawn: vi.fn(original.spawn) }
})

const inspectProvider = vi.hoisted(() => vi.fn())
vi.mock("ai-harnesses", () => ({ getHarness: () => ({ inspect: inspectProvider }) }))
vi.mock("../src/internal/provider-runtime-packages.ts", () => ({ resolveInstalledProviderExecutable: () => "/fake/codex" }))

import { inspectAgentProvider } from "../src/provider-agent.ts"
import { createAgentInvocationContextStore } from "../src/invocation-context.ts"
import type { AgentProviderCredentialContext } from "../src/types.ts"

const context = (): AgentProviderCredentialContext => ({
  runtime: "unknown", capabilities: {}, agentIdentity: { name: "bot" },
  memo: (_key, create) => create(), waitUntil: () => undefined,
  context: createAgentInvocationContextStore(), purpose: "inspection",
})
const ready = () => ({
  enabled: true, installed: true, status: "ready", version: "1", checkedAt: new Date().toISOString(),
  auth: { status: "authenticated" }, usageLimits: { checkedAt: new Date().toISOString(), windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 25 }] },
})
afterEach(() => {
  vi.resetAllMocks()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("provider inspection", () => {
  it("checks native Claude plugins with a temporary home and no Invocation plugins", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", "/host")
    inspectProvider.mockResolvedValue(ready())
    await inspectAgentProvider({ provider: "claude-code", plugins: ["release"], providerSettings: { homePath: "/host" } }, context())
    const { environment, settings } = inspectProvider.mock.calls[0]![0]
    expect(environment.CLAUDE_CONFIG_DIR).toContain("vitehub-provider-inspection-")
    expect(settings.homePath).toBe(environment.CLAUDE_CONFIG_DIR)
    expect(settings.launchArgs).toContain("--settings")
    expect(settings.launchArgs).not.toContain("--plugin-dir")
    await expect(access(settings.homePath)).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("rejects custom launches that cannot guarantee access to local Claude plugins", async () => {
    await expect(inspectAgentProvider({ provider: "claude-code", plugins: ["release"], launch: { command: "ssh" } }, context())).rejects.toThrow("custom launch")
    expect(inspectProvider).not.toHaveBeenCalled()
  })

  it.each(['--model "unfinished', "value\\", "--"])("rejects Claude arguments that hide generated flags: %s", async (launchArgs) => {
    await expect(inspectAgentProvider({ provider: "claude-code", plugins: ["release"], providerSettings: { launchArgs } }, context())).rejects.toThrow("Close quoted")
    expect(inspectProvider).not.toHaveBeenCalled()
  })

  it("rejects non-string launch arguments before probing Claude", async () => {
    await expect(inspectAgentProvider({ provider: "claude-code", plugins: ["release"], providerSettings: { launchArgs: ["--plugin-dir=/extra"] } }, context())).rejects.toThrow("launchArgs must be a string")
    expect(inspectProvider).not.toHaveBeenCalled()
  })

  it.each([
    [google({ apiKey: "probe-key" }), "https://generativelanguage.googleapis.com"],
    [cliproxy({ url: "https://proxy.example", apiKey: "probe-key" }), "https://proxy.example"],
  ] as const)("forwards and redacts Antigravity gateway values when inspecting $name", async (gateway, baseURL) => {
    vi.stubEnv("GEMINI_API_KEY", undefined)
    vi.stubEnv("GOOGLE_GEMINI_BASE_URL", undefined)
    inspectProvider.mockImplementation(async options => {
      expect(JSON.stringify(options.settings)).not.toContain("probe-key")
      expect(options.environment.GEMINI_API_KEY).toBe("probe-key")
      expect(options.environment.GOOGLE_GEMINI_BASE_URL).toBe(baseURL)
      return { ...ready(), status: "error", message: ["Rejected", "probe-key", baseURL].filter(Boolean).join(" ") }
    })
    const result = await inspectAgentProvider({ provider: "antigravity", gateway }, context())
    expect(result.reason).toBe("Provider status check failed: Rejected [REDACTED] [REDACTED]")
  })

  it.each(["codex", "claude-code"] as const)("prepares SSH before the %s probe deadline starts", async provider => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-provider-ssh-"))
    const hostKeyFile = join(root, "host")
    const identityFile = join(root, "identity")
    for (const path of [hostKeyFile, identityFile]) execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path])
    const serverOptions = { hostKeyFile, authorizedKeyFile: `${identityFile}.pub`, user: "agent", cwd: root, host: "127.0.0.1" }
    const server = await serveSsh({ ...serverOptions, port: 0 })
    const events: string[] = []
    inspectProvider.mockImplementation(async options => {
      events.push("probe started")
      const result = await promisify(childProcess.execFile)(options.settings.binaryPath, ["--version"], {
        env: options.environment, timeout: 20_000,
      })
      expect(result.stdout).toBe("ssh-provider-1\n")
      return ready()
    })
    try {
      const executable = join(root, "provider")
      await writeFile(executable, '#!/bin/sh\necho ssh-provider-1\n', { mode: 0o700 })
      const launch = sshLaunch({ host: "127.0.0.1", port: server.port, user: "agent", identityFile, hostKeyFile: `${hostKeyFile}.pub` })
      const result = await inspectAgentProvider({
        provider, providerSettings: { binaryPath: executable },
        launch: context => {
          const command = launch(context)
          return {
            ...command,
            async prepare(options: { abortSignal?: AbortSignal }) {
              await command.prepare(options)
              events.push("SSH ready")
            },
          }
        },
      }, context())
      expect(events).toEqual(["SSH ready", "probe started"])
      expect(result.readiness).toBe("ready")
    }
    finally {
      await server.close()
      await rm(root, { recursive: true, force: true })
    }
  }, 40_000)

  it("cancels transport preparation before starting a provider probe", async () => {
    const controller = new AbortController()
    const prepare = vi.fn(async ({ abortSignal }: { abortSignal?: AbortSignal }) => {
      expect(abortSignal).toBe(controller.signal)
      controller.abort(new Error("cancel transport"))
      abortSignal?.throwIfAborted()
    })
    await expect(inspectAgentProvider({ provider: "codex", launch: { command: "codex", prepare } }, {
      ...context(), abortSignal: controller.signal,
    })).rejects.toThrow("cancel transport")
    expect(prepare).toHaveBeenCalledOnce()
    expect(inspectProvider).not.toHaveBeenCalled()
  })

  it("groups identical credentials without disclosing them and caches only that scope", async () => {
    inspectProvider.mockResolvedValue(ready())
    const options = { provider: "codex" as const, credentials: '{"OPENAI_API_KEY":"fake-same-account"}' }
    const first = await inspectAgentProvider(options, context())
    const second = await inspectAgentProvider(options, { ...context(), agentIdentity: { name: "other" } })
    const preflight = await inspectAgentProvider(options, context(), { checkRequirements: false })
    expect(preflight.account).toEqual(first.account)
    expect(second.account).toEqual(first.account)
    expect(second.agent).toBe("other")
    expect(JSON.stringify(second)).not.toContain("fake-same-account")
    expect(inspectProvider).toHaveBeenCalledTimes(1)
    const different = await inspectAgentProvider({ ...options, credentials: '{"OPENAI_API_KEY":"another"}' }, context())
    expect(different.account?.id).not.toBe(first.account?.id)
  })

  it("caches host-account status without driver.credentials for 30 seconds", async () => {
    inspectProvider.mockResolvedValue(ready())
    const options = { provider: "codex" as const }
    const first = await inspectAgentProvider(options, context())
    const second = await inspectAgentProvider(options, { ...context(), agentIdentity: { name: "other" } })
    expect(inspectProvider).toHaveBeenCalledTimes(1)
    expect(second).toEqual({ ...first, agent: "other" })
    expect(first).not.toHaveProperty("account")
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse(first.checkedAt) + 30_000)
    try {
      await inspectAgentProvider(options, context())
      expect(inspectProvider).toHaveBeenCalledTimes(2)
    }
    finally {
      now.mockRestore()
    }
    await inspectAgentProvider({ provider: "codex" }, context())
    expect(inspectProvider).toHaveBeenCalledTimes(3)
  })

  it("resolves invocation credentials and environment, without starting a session, then removes temporary credentials", async () => {
    let home = ""
    inspectProvider.mockImplementation(async options => {
      home = options.settings.homePath
      expect(JSON.parse(await readFile(join(home, "auth.json"), "utf8"))).toEqual({ OPENAI_API_KEY: "synthetic-key" })
      expect(options.environment.GH_TOKEN).toBe("synthetic-token")
      return ready()
    })
    const credentials = vi.fn((_context: unknown) => JSON.stringify({ OPENAI_API_KEY: "synthetic-key" }))
    const launch = vi.fn(() => ({ command: process.execPath }))
    const result = await inspectAgentProvider({ provider: "codex", credentials, launch, env: () => ({ GH_TOKEN: "synthetic-token" }) }, context())
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ requiredEnvironment: ["CODEX_HOME"] }))
    expect(credentials.mock.calls[0]?.[0]).toMatchObject({ purpose: "inspection" })
    expect(result).toMatchObject({ agent: "bot", readiness: "ready", authenticated: true, stale: false })
    expect(JSON.stringify(result)).not.toContain("synthetic")
    await expect(access(home)).rejects.toThrow()
  })

  it.each([
    ["signed out", { auth: { status: "unauthenticated" } }, "unavailable"],
    ["missing executable", { installed: false }, "unavailable"],
    ["exhausted", { usageLimits: { checkedAt: new Date().toISOString(), windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 100 }] } }, "unavailable"],
    ["unsupported quota", { usageLimits: { checkedAt: new Date().toISOString(), windows: [], unavailable: { reason: "unsupported" } } }, "unknown"],
    ["failed quota", { usageLimits: { checkedAt: new Date().toISOString(), windows: [], unavailable: { reason: "probeFailed", message: "secret diagnostic" } } }, "unknown"],
  ])("represents %s honestly", async (_, override, readiness) => {
    inspectProvider.mockResolvedValue({ ...ready(), ...override })
    const result = await inspectAgentProvider({ provider: "codex" }, context())
    expect(result.readiness).toBe(readiness)
    expect(JSON.stringify(result)).not.toContain("secret diagnostic")
  })

  it.each([
    ["another model", "claude-sonnet-5-5", "seven_day_fable", "unknown"],
    ["its own model", "claude-fable-5-2", "seven_day_fable", "unavailable"],
    ["no configured model", undefined, "seven_day_fable", "unavailable"],
    ["an account-wide window", "claude-sonnet-5-5", "seven_day", "unavailable"],
  ] as const)("counts a full weekly window of %s", async (_, model, id, readiness) => {
    inspectProvider.mockResolvedValue({ ...ready(), usageLimits: { checkedAt: new Date().toISOString(), windows: [{ id, kind: "weekly", label: "Weekly", usedPercent: 100 }] } })
    const result = await inspectAgentProvider({ provider: "claude-code", ...(model ? { model } : {}) }, context())
    expect(result.readiness).toBe(readiness)
    expect(result.reason === "Subscription quota is exhausted.").toBe(readiness === "unavailable")
  })

  it("checks the resolved model quota for a configured alias", async () => {
    inspectProvider.mockResolvedValue({
      ...ready(),
      models: [{ slug: "claude-fable-5-2", aliases: ["default"] }],
      usageLimits: { checkedAt: new Date().toISOString(), windows: [{ id: "seven_day_fable", kind: "weekly", label: "Weekly", usedPercent: 100 }] },
    })
    const result = await inspectAgentProvider({ provider: "claude-code", model: "default" }, context())
    expect(result.reason).toBe("Subscription quota is exhausted.")
    expect(result.usageLimits?.windows[0]?.model).toBe("fable")
  })

  it("rejects a configured model before preparation when the provider model catalogue excludes it", async () => {
    inspectProvider.mockResolvedValue({ ...ready(), models: [{ slug: "gpt-5", aliases: ["latest"] }] })
    const result = await inspectAgentProvider({ provider: "codex", model: "gpt-6-astra" }, context())
    expect(result).toMatchObject({
      readiness: "unavailable",
      modelCompatibility: { status: "unavailable" },
      reason: "Provider does not support configured model gpt-6-astra.",
    })
  })

  it("keeps model compatibility unknown when the provider does not expose a catalogue", async () => {
    inspectProvider.mockResolvedValue(ready())
    const result = await inspectAgentProvider({ provider: "codex", model: "gpt-6-astra" }, context())
    expect(result).toMatchObject({ readiness: "unknown", modelCompatibility: { status: "unknown" } })
  })

  it("rejects an authoritative workspace capacity failure before preparation", async () => {
    inspectProvider.mockResolvedValue({ ...ready(), workspaceCapacity: { status: "unavailable", reason: "Workspace spending limit reached." } })
    const result = await inspectAgentProvider({ provider: "codex" }, context())
    expect(result).toMatchObject({
      readiness: "unavailable",
      workspaceCapacity: { status: "unavailable" },
      reason: "Workspace spending limit reached.",
    })
  })

  it("reports the provider message when the status check fails", async () => {
    inspectProvider.mockResolvedValue({ ...ready(), status: "error", message: "Codex App Server process exited with code 1" })
    expect(await inspectAgentProvider({ provider: "codex" }, context())).toMatchObject({
      readiness: "unavailable",
      reason: "Provider status check failed: Codex App Server process exited with code 1",
    })
    inspectProvider.mockResolvedValue({ ...ready(), status: "error", message: undefined })
    expect(await inspectAgentProvider({ provider: "codex" }, context())).toMatchObject({
      readiness: "unavailable",
      reason: "Provider status check failed.",
    })
  })

  it("adds the redacted launcher stderr when the status check fails", async () => {
    const secret = "probe-secret-value"
    inspectProvider.mockImplementation(async options => {
      const launched = spawnSync(options.settings.binaryPath, [], { encoding: "utf8", env: options.environment })
      expect(launched.status).toBe(1)
      return { ...ready(), status: "error", message: "Codex App Server process exited with code 1" }
    })
    const result = await inspectAgentProvider({
      provider: "codex",
      env: { RUNNER_SECRET: secret },
      launch: { command: "sh", args: ["-c", 'echo "CODEX_HOME does not exist value=$RUNNER_SECRET" >&2; exit 1'] },
      requirements: ["sh"],
    }, context())
    expect(result).toMatchObject({
      readiness: "unavailable",
      reason: "Provider status check failed: Codex App Server process exited with code 1 Launch stderr: CODEX_HOME does not exist value=[REDACTED]",
    })
    expect(JSON.stringify(result)).not.toContain(secret)
  })

  it("redacts runtime launch arguments from launcher stderr", async () => {
    const runtimeSecret = "runtime-launch-secret"
    inspectProvider.mockImplementation(async options => {
      const launched = spawnSync(options.settings.binaryPath, ["--api-key", runtimeSecret], { encoding: "utf8", env: options.environment })
      expect(launched.status).toBe(1)
      return { ...ready(), status: "error", message: "Codex App Server process exited with code 1" }
    })
    const result = await inspectAgentProvider({
      provider: "codex",
      providerSettings: { launchArgs: `--api-key ${runtimeSecret}` },
      launch: { command: "sh", args: ["-c", 'echo "runtime args: $*" >&2; exit 1'] },
    }, context())
    expect(result).toMatchObject({
      readiness: "unavailable",
      reason: "Provider status check failed: Codex App Server process exited with code 1 Launch stderr: runtime args: [REDACTED]",
    })
    expect(JSON.stringify(result)).not.toContain(runtimeSecret)
  })

  it("keeps short host environment values such as LC_ALL=C in launcher stderr", async () => {
    vi.stubEnv("LC_ALL", "C")
    vi.stubEnv("LANG", "C")
    const secret = "probe-secret-value"
    inspectProvider.mockImplementation(async options => {
      spawnSync(options.settings.binaryPath, [], { encoding: "utf8", env: options.environment })
      return { ...ready(), status: "error", message: "Codex App Server process exited with code 1" }
    })
    const result = await inspectAgentProvider({
      provider: "codex",
      env: { RUNNER_SECRET: secret },
      launch: { command: "sh", args: ["-c", 'echo "CODEX_HOME locale=$LC_ALL value=$RUNNER_SECRET" >&2; exit 1'] },
    }, context())
    expect(result).toMatchObject({
      reason: "Provider status check failed: Codex App Server process exited with code 1 Launch stderr: CODEX_HOME locale=C value=[REDACTED]",
    })
    expect(JSON.stringify(result)).not.toContain(secret)
  })

  it("redacts only Driver environment values from requirement check failures", async () => {
    vi.stubEnv("LC_ALL", "C")
    const secret = "requirement-check-secret"
    vi.mocked(childProcess.spawn).mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() })
      queueMicrotask(() => {
        child.stderr.end(`Cannot run sh: locale C, value ${secret}`)
        child.stderr.once("end", () => child.emit("close", 2))
      })
      return child as never
    })
    inspectProvider.mockResolvedValue(ready())

    await expect(inspectAgentProvider({ provider: "codex", env: { RUNNER_SECRET: secret }, requirements: ["sh"] }, context()))
      .rejects.toThrow("[vitehub] The Driver requirement check exited with 2. Cannot run sh: locale C, value [REDACTED]")
  })

  it("reports Driver commands that are missing where the Driver runs", async () => {
    inspectProvider.mockResolvedValue(ready())
    const requirements = ["sh", "vitehub-missing-command-a", "vitehub-missing-command-b"]

    const local = await inspectAgentProvider({ provider: "codex", requirements }, context())
    expect(local).toMatchObject({
      missingCommands: ["vitehub-missing-command-a", "vitehub-missing-command-b"],
      readiness: "unavailable",
      reason: "Driver commands are missing: vitehub-missing-command-a, vitehub-missing-command-b.",
    })

    const launch = vi.fn(({ command }: { command: string }) => ({ command, args: [] }))
    inspectProvider.mockImplementation(async options => {
      execFileSync(options.settings.binaryPath, ["-e", ""], { stdio: "pipe" })
      return ready()
    })
    const launched = await inspectAgentProvider({ provider: "codex", providerSettings: { binaryPath: process.execPath }, launch, requirements: ["sh"] }, context())
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ command: "sh" }))
    expect(launched).toMatchObject({ missingCommands: [], readiness: "ready" })

    inspectProvider.mockResolvedValue(ready())
    const unchecked = await inspectAgentProvider({ provider: "codex" }, context())
    expect(unchecked).not.toHaveProperty("missingCommands")
  })

  it("selects one launcher target for requirements and the provider probe", async () => {
    let selections = 0
    const launch = vi.fn(({ command }: { command: string }) => ({
      command: ++selections === 1 ? "sh" : "vitehub-wrong-runner",
      args: ["-c", 'exec "$@"', "runner-a", command],
    }))
    inspectProvider.mockImplementation(async options => {
      expect(execFileSync(options.settings.binaryPath, ["-e", 'process.stdout.write("same-runner")'], { encoding: "utf8" })).toBe("same-runner")
      return ready()
    })

    const status = await inspectAgentProvider({ provider: "codex", providerSettings: { binaryPath: process.execPath }, launch, requirements: ["sh"] }, context())
    expect(launch).toHaveBeenCalledOnce()
    expect(status).toMatchObject({ missingCommands: [], readiness: "ready" })
  })

  it("routes shell inspection by provider identity while preserving wrapper arguments", async () => {
    const launch = vi.fn(({ command, providerCommand }: { command: string, providerCommand: string }) => ({
      command: providerCommand === process.execPath ? "sh" : "vitehub-wrong-provider-runner",
      args: ["-c", 'exec "$@"', "provider-runner", command],
    }))
    inspectProvider.mockImplementation(async options => {
      expect(execFileSync(options.settings.binaryPath, ["-e", 'process.stdout.write("provider-runner")'], { encoding: "utf8" })).toBe("provider-runner")
      return ready()
    })

    const status = await inspectAgentProvider({ provider: "codex", providerSettings: { binaryPath: process.execPath }, launch, requirements: ["sh"] }, context())
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ command: "sh", providerCommand: process.execPath }))
    expect(status).toMatchObject({ missingCommands: [], readiness: "ready" })
  })

  it("checks requirements inside the provider's single-use launcher execution", async () => {
    let executions = 0
    const launch = vi.fn(async ({ command, cwd }: { command: string, cwd: string }) => {
      const counter = join(cwd, "launcher-executions")
      const path = join(cwd, "single-use.mjs")
      await writeFile(path, `import { readFileSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
let count = 0
try { count = Number(readFileSync(${JSON.stringify(counter)}, "utf8")) } catch {}
writeFileSync(${JSON.stringify(counter)}, String(++count))
if (count > 1) process.exit(42)
const result = spawnSync(process.argv[2], process.argv.slice(3), { stdio: "inherit" })
process.exit(result.status ?? 1)
`)
      return { command: process.execPath, args: [path, command] }
    })
    inspectProvider.mockImplementation(async options => {
      expect(execFileSync(options.settings.binaryPath, ["-e", 'process.stdout.write("single-target")'], { encoding: "utf8" })).toBe("single-target")
      executions = Number(await readFile(join(dirname(options.settings.binaryPath), "launcher-executions"), "utf8"))
      return ready()
    })

    const status = await inspectAgentProvider({ provider: "codex", providerSettings: { binaryPath: process.execPath }, launch, requirements: ["sh", "vitehub-missing-single-use-command"] }, context())
    expect(status).toMatchObject({ missingCommands: ["vitehub-missing-single-use-command"], readiness: "unavailable" })
    expect(launch).toHaveBeenCalledOnce()
    expect(executions).toBe(1)
  })

  it("captures requirements for each provider probe without exposing frames in stderr", async () => {
    let root = ""
    const launch = vi.fn(({ command, cwd }: { command: string, cwd: string }) => {
      root = cwd
      return { command, args: [] }
    })
    inspectProvider.mockImplementation(async options => {
      const stderr = "provider warning\n" + "x".repeat(20_000)
      for (let probe = 0; probe < 2; probe++) {
        const result = childProcess.spawnSync(options.settings.binaryPath, ["-e", `process.stderr.write(${JSON.stringify(stderr)});process.stdout.write("provider output")`], { encoding: "utf8" })
        expect(result.status).toBe(0)
        expect(result.stdout).toBe("provider output")
        expect(result.stderr).toBe(stderr)
      }
      const path = join(root, "provider-requirements.jsonl")
      expect((await readFile(path, "utf8")).trim().split("\n").map(line => JSON.parse(line))).toEqual([
        ["vitehub-missing-probe-command"], ["vitehub-missing-probe-command"],
      ])
      expect((await stat(path)).mode & 0o777).toBe(0o600)
      return ready()
    })

    const status = await inspectAgentProvider({ provider: "codex", providerSettings: { binaryPath: process.execPath }, launch, requirements: ["sh", "vitehub-missing-probe-command"] }, context())
    expect(status).toMatchObject({ missingCommands: ["vitehub-missing-probe-command"], readiness: "unavailable" })
    expect(launch).toHaveBeenCalledOnce()
    await expect(access(root)).rejects.toThrow()
  })

  it.each(["wrapper warning", "x".repeat(20_000)])("captures requirements after unterminated wrapper stderr", async warning => {
    const launch = ({ command }: { command: string }) => ({
      command: "sh",
      args: ["-c", 'printf "%s" "$1" >&2; shift; exec "$@"', "wrapper", warning, command],
    })
    inspectProvider.mockImplementation(async options => {
      const result = childProcess.spawnSync(options.settings.binaryPath, ["-e", 'process.stdout.write("provider output")'], { encoding: "utf8" })
      expect(result.status).toBe(0)
      expect(result.stdout).toBe("provider output")
      expect(result.stderr).toBe(warning)
      return ready()
    })

    const status = await inspectAgentProvider({ provider: "codex", providerSettings: { binaryPath: process.execPath }, launch, requirements: ["sh", "vitehub-missing-fragment-command"] }, context())
    expect(status).toMatchObject({ missingCommands: ["vitehub-missing-fragment-command"], readiness: "unavailable" })
  })

  it("keeps requirement readiness unknown when the launcher produces no frame", async () => {
    inspectProvider.mockResolvedValue(ready())
    const status = await inspectAgentProvider({ provider: "codex", launch: () => ({ command: "sh" }), requirements: ["sh"] }, context())
    expect(status).toMatchObject({ readiness: "unknown", reason: "Driver requirements could not be verified." })
    expect(status).not.toHaveProperty("missingCommands")
  })

  it("redacts exact Driver environment values from requirement failures", async () => {
    const secret = "bare-private-driver-value"
    const launch = () => ({ command: process.execPath, args: ["-e", 'process.stderr.write(process.env.DRIVER_SECRET);process.exit(1)', "--"] })
    inspectProvider.mockImplementation(async options => {
      expect(() => execFileSync(options.settings.binaryPath, [], { env: options.environment, stdio: "pipe" })).toThrow()
      const diagnostic = await readFile(join(dirname(options.settings.binaryPath), "provider-launch-failure.json"), "utf8")
      expect(diagnostic).toContain("[REDACTED]")
      expect(diagnostic).not.toContain(secret)
      return { ...ready(), status: "error" }
    })
    const status = await inspectAgentProvider({ provider: "codex", env: { DRIVER_SECRET: secret }, launch, requirements: ["sh"] }, context())
    expect(status.readiness).toBe("unavailable")
    expect(JSON.stringify(status)).not.toContain(secret)
  })

  it("redacts values embedded in custom launch arguments", async () => {
    const secret = "bare-private-launch-argument"
    const launch = { command: process.execPath, args: ["-e", "process.stderr.write(process.argv.at(-1));process.exit(1)", "--", secret] }
    inspectProvider.mockImplementation(async options => {
      expect(() => execFileSync(options.settings.binaryPath, [], { env: options.environment, stdio: "pipe" })).toThrow()
      return { ...ready(), status: "error" }
    })
    const status = await inspectAgentProvider({ provider: "codex", launch }, context())
    expect(status.readiness).toBe("unavailable")
    expect(JSON.stringify(status)).not.toContain(secret)
  })

  it("returns missing Windows commands instead of rejecting status", async () => {
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }))
    const spawn = vi.mocked(childProcess.spawn).mockImplementation((_command, args) => {
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() })
      queueMicrotask(() => child.emit("close", args?.[0] === "missing" ? 1 : 0))
      return child as never
    })
    inspectProvider.mockResolvedValue(ready())

    const status = await inspectAgentProvider({ provider: "codex", requirements: ["available", "missing"] }, context())
    expect(status).toMatchObject({ readiness: "unavailable", missingCommands: ["missing"] })
    expect(spawn.mock.calls.map(call => [call[0], call[1]])).toEqual([["where.exe", ["available"]], ["where.exe", ["missing"]]])
  })

  it("skips command probes for invocation preflight without caching them as checked", async () => {
    inspectProvider.mockResolvedValue(ready())
    const launch = vi.fn(({ command }: { command: string }) => ({ command, args: [] }))
    const options = { provider: "codex" as const, providerSettings: { binaryPath: process.execPath }, credentials: '{"OPENAI_API_KEY":"preflight-test-account"}', launch, requirements: ["vitehub-missing-command"] }
    const preflight = await inspectAgentProvider(options, context(), { checkRequirements: false })
    expect(preflight).not.toHaveProperty("missingCommands")
    expect(launch.mock.calls[0]?.[0].command).toBe(process.execPath)

    inspectProvider.mockImplementation(async options => {
      execFileSync(options.settings.binaryPath, ["-e", ""], { stdio: "pipe" })
      return ready()
    })
    const inspection = await inspectAgentProvider(options, context())
    expect(inspection).toMatchObject({ missingCommands: ["vitehub-missing-command"], readiness: "unavailable" })
    expect(launch).toHaveBeenCalledTimes(2)
    expect(launch.mock.calls[1]?.[0].command).toBe("sh")
  })

  it("uses the configured launcher from its resolved working directory, then cleans it", async () => {
    let launcher = ""
    let cwd = ""
    inspectProvider.mockImplementation(async options => {
      launcher = options.settings.binaryPath
      expect(await readFile(join(dirname(launcher), "provider-launcher.mjs"), "utf8")).toContain(process.execPath)
      expect(execFileSync(launcher, { encoding: "utf8" })).toBe(cwd)
      return ready()
    })
    const launch = vi.fn((launchContext: { cwd: string }) => {
      cwd = launchContext.cwd
      return { command: process.execPath, args: ["-e", "process.stdout.write(process.cwd())"] }
    })
    await inspectAgentProvider({ provider: "claude-code", launch }, context())
    expect(launch.mock.calls[0]?.[0]).toMatchObject({ purpose: "inspection", requiredEnvironment: [] })
    await expect(access(launcher)).rejects.toThrow()
  })

  it.each(["env", "launch"] as const)("cleans inspection resources when a stalled %s resolver ignores cancellation", async (stage) => {
    const controller = new AbortController()
    let entered!: () => void
    const started = new Promise<void>(resolve => { entered = resolve })
    let root = ""
    const before = new Set(await readdir(tmpdir()))
    const stalled = () => { entered(); return new Promise<never>(() => {}) }
    const probe = inspectAgentProvider({
      provider: "codex", credentials: '{"OPENAI_API_KEY":"stalled-resolver"}',
      ...(stage === "env" ? { env: stalled } : { launch: (value: { cwd: string }) => { root = value.cwd; return stalled() } }),
    }, { ...context(), abortSignal: controller.signal })
    const rejected = expect(probe).rejects.toThrow("inspection cancelled")
    await started
    const allocated = (await readdir(tmpdir())).filter(name => !before.has(name) && (name.startsWith("vitehub-codex-process-") || name.startsWith("vitehub-provider-inspection-")))
    expect(allocated.length).toBeGreaterThan(0)
    controller.abort(new Error("inspection cancelled"))
    await rejected
    for (const name of allocated) await expect(access(join(tmpdir(), name))).rejects.toThrow()
    if (root) await expect(access(root)).rejects.toThrow()
    expect(inspectProvider).not.toHaveBeenCalled()
  })

  it("settles a cancelled credential resolver and ignores its late result", async () => {
    const controller = new AbortController()
    let resolveCredentials!: (value: string) => void
    const credentials = new Promise<string>(resolve => { resolveCredentials = resolve })
    const env = vi.fn(() => ({}))
    const probe = inspectAgentProvider({ provider: "codex", credentials: () => credentials, env }, { ...context(), abortSignal: controller.signal })
    const rejected = expect(probe).rejects.toThrow("inspection cancelled")
    controller.abort(new Error("inspection cancelled"))
    await rejected
    resolveCredentials('{"OPENAI_API_KEY":"late-credentials"}')
    await credentials
    await Promise.resolve()
    expect(env).not.toHaveBeenCalled()
    expect(inspectProvider).not.toHaveBeenCalled()
  })

  it("forwards cancellation and cleans credentials when the probe fails", async () => {
    const controller = new AbortController()
    let home = ""
    inspectProvider.mockImplementation(async options => {
      home = options.settings.homePath
      expect(options.signal).toBe(controller.signal)
      controller.abort(new Error("cancelled"))
      throw options.signal.reason
    })
    await expect(inspectAgentProvider({ provider: "codex", credentials: '{"OPENAI_API_KEY":"fake"}' }, { ...context(), abortSignal: controller.signal })).rejects.toThrow("cancelled")
    await expect(access(home)).rejects.toThrow()
  })
})

describe("invocation preflight", () => {
  it.skipIf(process.platform === "win32")("does not gate a public isolated run on the host account", async () => {
    const { codexDriver, defineAgent, defineCapability, runAgent } = await import("../src/index.ts")
    inspectProvider.mockResolvedValue({ ...ready(), auth: { status: "unauthenticated" } })
    const prepare = vi.fn(() => { throw new Error("reached isolated capability preparation") })
    const agent = defineAgent({ runtime: false, driver: codexDriver({ isolated: true }), capabilities: [defineCapability({
      id: "isolated-preparation", prepare,
    })] })

    await runAgent(agent, { prompt: "hello" })

    expect(prepare).toHaveBeenCalledTimes(1)
    expect(inspectProvider).not.toHaveBeenCalled()
  })

  it.each([false, true])("preserves caller signal telemetry with journal cancellation and a provider timeout: %s", async (supplied) => {
    const { codexDriver, defineAgent, defineCapability } = await import("../src/index.ts")
    const { runAgentInline } = await import("../src/internal/agent-run.ts")
    const { createMemoryAgentInvocationStore, defineAgentInvocations } = await import("../src/server.ts")
    const { createTraceEventLog } = await import("@vite-hub/runtime")
    const traceLog = createTraceEventLog()
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({
      runtime: false,
      driver: codexDriver({ model: "test" }),
      invocations,
      capabilities: [defineCapability({ id: "failing-setup", resolve: () => { throw new Error("setup failed") } })],
    })
    await expect(runAgentInline(agent, {
      runtime: "unknown", traceLog, memo: (_key, create) => create(), waitUntil: task => void task.catch(() => {}),
    }, { prompt: "hello", timeout: 10_000, ...(supplied ? { abortSignal: new AbortController().signal } : {}) })).rejects.toThrow("setup failed")
    const observations = traceLog.entries().filter(observation => observation.attributes?.["input.hasAbortSignal"] !== undefined)
    expect(observations.some(observation => observation.name === "agent.invocation.error")).toBe(true)
    for (const observation of observations) expect(observation.attributes?.["input.hasAbortSignal"]).toBe(supplied)
  })

  it("rejects unavailable capacity before starting capability preparation", async () => {
    const { codexDriver, defineAgent, defineCapability } = await import("../src/index.ts")
    const { runAgentInline } = await import("../src/internal/agent-run.ts")
    const prepare = vi.fn(() => { throw new Error("unexpected runtime installation") })
    const close = vi.fn()
    const agent = defineAgent({ runtime: false, driver: codexDriver({ model: "test" }), capabilities: [defineCapability({
      id: "runtime-preparation", prepare, close,
    })] })
    const status = vi.spyOn(agent, "status").mockResolvedValue({
      agent: "test", checkedAt: new Date().toISOString(), readiness: "unavailable", stale: false, reason: "Workspace spend cap reached",
    })
    await expect(runAgentInline(agent, { runtime: "unknown", memo: (_key, create) => create(), waitUntil: task => void task.catch(() => {}) }, { prompt: "hello" }))
      .rejects.toMatchObject({ code: "AGENT_R0726", fix: expect.stringContaining("spending limit") })
    expect(status).toHaveBeenCalledTimes(1)
    expect(status).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ checkRequirements: false }))
    expect(prepare).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
  })

  it("rejects an incompatible configured model before capability preparation", async () => {
    const { codexDriver, defineAgent, defineCapability } = await import("../src/index.ts")
    const { runAgentInline } = await import("../src/internal/agent-run.ts")
    inspectProvider.mockResolvedValue({ ...ready(), models: [{ slug: "gpt-5" }] })
    const prepare = vi.fn(() => { throw new Error("unexpected runtime installation") })
    const agent = defineAgent({ runtime: false, driver: codexDriver({ model: "gpt-6-astra" }), capabilities: [defineCapability({
      id: "runtime-preparation", prepare,
    })] })
    await expect(runAgentInline(agent, { runtime: "unknown", memo: (_key, create) => create(), waitUntil: task => void task.catch(() => {}) }, { prompt: "hello" }))
      .rejects.toMatchObject({ code: "AGENT_R0726", fix: expect.stringContaining("configured model") })
    expect(prepare).not.toHaveBeenCalled()
  })

  it("applies the provider deadline during capability preparation", async () => {
    const { codexDriver, defineAgent, defineCapability } = await import("../src/index.ts")
    const { runAgentInline } = await import("../src/internal/agent-run.ts")
    const prepare = vi.fn(async (context: { abortSignal?: AbortSignal }) => {
      const signal = context.abortSignal
      expect(signal).toBeInstanceOf(AbortSignal)
      if (!signal) throw new Error("Missing preparation deadline")
      await new Promise<void>((_resolve, reject) => {
        if (signal.aborted) reject(signal.reason)
        else signal.addEventListener("abort", () => reject(signal.reason), { once: true })
      })
    })
    const agent = defineAgent({ runtime: false, driver: codexDriver({ model: "test" }), capabilities: [defineCapability({ id: "slow-runtime", prepare })] })
    vi.spyOn(agent, "status").mockResolvedValue({ agent: "test", readiness: "ready", checkedAt: new Date().toISOString(), stale: false })
    await expect(runAgentInline(agent, { runtime: "unknown", memo: (_key, create) => create(), waitUntil: task => void task.catch(() => {}) }, { prompt: "hello", timeout: 50 }))
      .rejects.toThrow(/timeout|timed out/i)
    expect(prepare).toHaveBeenCalledTimes(1)
  })

  it.each(["ready", "unknown", "stale"])("continues preparation for %s provider evidence", async (evidence) => {
    const { codexDriver, defineAgent, defineCapability } = await import("../src/index.ts")
    const { runAgentInline } = await import("../src/internal/agent-run.ts")
    const prepare = vi.fn()
    const agent = defineAgent({ runtime: false, driver: codexDriver({ model: "test" }), capabilities: [defineCapability({
      id: "handled-runtime", prepare, input: () => new Response("handled"),
    })] })
    const status = vi.spyOn(agent, "status").mockResolvedValue({
      agent: "test", checkedAt: new Date().toISOString(), readiness: evidence === "stale" ? "unavailable" : evidence === "ready" ? "ready" : "unknown", stale: evidence === "stale",
    })
    const result = await runAgentInline(agent, { runtime: "unknown", memo: (_key, create) => create(), waitUntil: task => void task.catch(() => {}) }, { prompt: "hello" })
    expect(await (result as Response).text()).toBe("handled")
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(status).toHaveBeenCalledTimes(1)
  })

  it("lets handled input respond without checking an unavailable provider", async () => {
    const { codexDriver, defineAgent, defineCapability } = await import("../src/index.ts")
    const { runAgentInline } = await import("../src/internal/agent-run.ts")
    const agent = defineAgent({ runtime: false, driver: codexDriver({ model: "test" }), capabilities: [defineCapability({ id: "handled", input: () => new Response("handled") })] })
    const status = vi.spyOn(agent, "status").mockResolvedValue({ agent: "test", readiness: "unavailable", checkedAt: new Date().toISOString(), stale: false })
    const result = await runAgentInline(agent, { runtime: "unknown", memo: (_key, create) => create(), waitUntil: task => void task.catch(() => {}) }, { prompt: "hello" })
    expect(await (result as Response).text()).toBe("handled")
    expect(status).not.toHaveBeenCalled()
  })

  it("lets interception respond without checking an unavailable provider", async () => {
    const { codexDriver, defineAgent } = await import("../src/index.ts")
    const { runAgentInline } = await import("../src/internal/agent-run.ts")
    const agent = defineAgent({
      runtime: false,
      driver: codexDriver({ model: "test" }),
      intercept: () => "handled",
    })
    const status = vi.spyOn(agent, "status").mockResolvedValue({ agent: "test", readiness: "unavailable", checkedAt: new Date().toISOString(), stale: false })
    const result = await runAgentInline(agent, { runtime: "unknown", memo: (_key, create) => create(), waitUntil: task => void task.catch(() => {}) }, { prompt: "hello" })

    expect(result).toBe("handled")
    expect(status).not.toHaveBeenCalled()
  })
})

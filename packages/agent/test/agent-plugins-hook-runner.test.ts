import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { useSandbox } from "@vite-hub/sandbox"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { PluginHookHandler, PluginHookInput } from "@vite-hub/internal/agent-plugins"
import type { SandboxSession } from "@vite-hub/sandbox"

import { spawnPluginProcess } from "../src/internal/plugin-stdio-transport.ts"
import { runPluginHookEvent } from "../src/internal/plugin-hook-runner.ts"

import type { PluginHookTarget } from "../src/internal/plugin-hook-runner.ts"

const temporaryRoot = join(import.meta.dirname, "../../../.vitest-tmp")
const cleanup: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const task of cleanup.splice(0).reverse()) await task()
})

interface Setup {
  base: string
  session: SandboxSession
  plugin: (key: string, files: Record<string, string>, handlers: PluginHookHandler[]) => Promise<PluginHookTarget>
}

async function setup(): Promise<Setup> {
  await mkdir(temporaryRoot, { recursive: true })
  const real = await realpath(await mkdtemp(join(temporaryRoot, "plugin-hooks-")))
  cleanup.push(() => rm(real, { force: true, recursive: true }))
  vi.stubEnv("PATH", `${dirname(process.execPath)}:/usr/bin:/bin`)
  vi.stubEnv("LANG", "C.UTF-8")
  vi.stubEnv("TMPDIR", real)
  vi.stubEnv("VITEHUB_PLUGIN_HOOK_CANARY", "leaked")
  const sandbox = useSandbox(undefined, { driver: "trusted-host", cwd: real })
  const [error, session] = await sandbox.open()
  if (error) throw error
  cleanup.push(() => sandbox.close())
  return {
    base: real,
    session,
    async plugin(key, files, handlers) {
      const root = join(session.cwd, "plugins", key)
      for (const [path, body] of Object.entries(files)) {
        const target = join(real, "plugins", key, path)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, `#!${process.execPath}\n${body}`)
        await chmod(target, 0o755)
      }
      await mkdir(join(real, "plugins", key), { recursive: true })
      return { key, root, dataDir: join(session.cwd, "data", key), handlers }
    },
  }
}

const readInput = `const raw = require("node:fs").readFileSync(0, "utf8")\n`
const print = (expression: string) => `process.stdout.write(JSON.stringify({ additional_context: ${expression} }))\n`

const sessionStart: PluginHookInput<"SessionStart"> = { hook_event_name: "SessionStart", session_id: "session-1", cwd: "/workspace/app" }
const preToolUse: PluginHookInput<"PreToolUse"> = { hook_event_name: "PreToolUse", session_id: "session-1", cwd: "/workspace/app", tool_use_id: "call-1", tool_name: "bash", tool_input: { command: "ls" } }

describe("runPluginHookEvent", () => {
  it("writes one UTF-8 JSON object to stdin and closes it", async () => {
    const { session, plugin } = await setup()
    const input: PluginHookInput<"UserPromptSubmit"> = { hook_event_name: "UserPromptSubmit", session_id: "session-1", cwd: "/workspace/app", prompt: "héllo ✓" }
    const target = await plugin("echo", { "hooks/echo.cjs": readInput + print("raw") }, [{ command: "./hooks/echo.cjs" }])
    const run = await runPluginHookEvent({ event: "UserPromptSubmit", input, plugins: [target], session })
    expect(run.result).toEqual({ decision: "proceed", additionalContext: [JSON.stringify(input)] })
  })

  it("uses the plugin root as the working directory", async () => {
    const { base, session, plugin } = await setup()
    const target = await plugin("cwd", { "hooks/cwd.cjs": print("process.cwd()") }, [{ command: "./hooks/cwd.cjs" }])
    const run = await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [target], session })
    expect(run.result).toEqual([join(base, "plugins/cwd")])
  })

  it("gives the sanitized environment of the session and PLUGIN_ROOT and PLUGIN_DATA, not the host environment", async () => {
    const { base, session, plugin } = await setup()
    const target = await plugin("env", { "hooks/env.cjs": print("JSON.stringify(process.env)") }, [{ command: "./hooks/env.cjs" }])
    const run = await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [target], session })
    const env = JSON.parse((run.result as string[])[0]!) as Record<string, string>
    expect(env).not.toHaveProperty("VITEHUB_PLUGIN_HOOK_CANARY")
    expect(env).toMatchObject({ LANG: "C.UTF-8", PATH: process.env.PATH, PLUGIN_ROOT: join(base, "plugins/env"), PLUGIN_DATA: join(base, "data/env") })
  })

  it("applies configured HOME and XDG values literally inside the session", async () => {
    const { session } = await setup()
    const env = { "A-B": "dash", "-i": "literal", HOME: "/configured home", XDG_CONFIG_HOME: "$(echo literal)" }
    const child = await spawnPluginProcess(session, {
      command: "node",
      args: ["-e", "console.log(JSON.stringify(process.env))"],
      cwd: session.cwd,
      directories: { root: session.cwd, data: session.cwd },
      env,
    })
    await child.stdin?.getWriter().close()
    expect(await new Response(child.stdout).json()).toMatchObject(env)
    expect((await child.wait()).code).toBe(0)
  })

  it("starts a command whose path contains `=` as that command", async () => {
    const { base, session, plugin } = await setup()
    const target = await plugin("odd", { "hooks/A=1": print("process.argv[1]") }, [{ command: "./hooks/A=1", args: ["-i"] }])
    const run = await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [target], session })
    expect(run.result).toEqual([join(base, "plugins/odd/hooks/A=1")])
  })

  it("expands placeholders in args only once and keeps other text literal", async () => {
    const { base, session, plugin } = await setup()
    const target = await plugin("args", { "hooks/args.cjs": print("JSON.stringify(process.argv.slice(2))") }, [{
      command: "./hooks/args.cjs",
      args: ["--policy", "${PLUGIN_ROOT}/policy.json", "${PLUGIN_DATA}", "${PLUGIN_OTHER}", "$HOME", "a b"],
    }])
    const run = await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [target], session })
    expect(JSON.parse((run.result as string[])[0]!)).toEqual(["--policy", `${join(base, "plugins/args")}/policy.json`, join(base, "data/args"), "${PLUGIN_OTHER}", "$HOME", "a b"])
  })

  it("does not expand placeholders in command", async () => {
    const { session, plugin } = await setup()
    const target = await plugin("literal", { "${PLUGIN_DATA}": print("\"literal file\"") }, [{ command: "./${PLUGIN_DATA}" }])
    const run = await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [target], session })
    expect(run.result).toEqual(["literal file"])
  })

  it("does not run an argument as the command after an environment assignment", async () => {
    const { session, plugin } = await setup()
    const target = await plugin("assignment", {}, [{ command: "EXTRA=value", args: ["node", "-e", print("process.env.EXTRA")] }])
    const run = await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [target], session })
    expect(run.result).toEqual([])
    expect(run.handlers[0]!.outcome.kind).toBe("failed")
  })

  it("keeps other results when a process wait rejects", async () => {
    const { session, plugin } = await setup()
    const spawn = session.spawn!.bind(session)
    const start = vi.fn(spawn).mockImplementationOnce(async (...args) => {
      const child = await spawn(...args)
      vi.spyOn(child, "wait").mockRejectedValueOnce(new Error("lost process"))
      return child
    })
    const target = await plugin("wait", {}, Array.from({ length: 2 }, () => ({ command: "node", args: ["-e", print("'ok'")] })))
    const run = await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [target], session: { ...session, spawn: start }, concurrency: 1 })
    expect(run.result).toEqual(["ok"])
    expect(run.handlers[0]!.outcome.kind).toBe("failed")
  })

  it("finds a bare command on PATH and a ./ command in the plugin root", async () => {
    const { session, plugin } = await setup()
    const target = await plugin("forms", { "hooks/bare.cjs": print("\"bare\""), "hooks/relative.cjs": print("\"relative\"") }, [
      { command: "node", args: ["${PLUGIN_ROOT}/hooks/bare.cjs"] },
      { command: "./hooks/relative.cjs" },
    ])
    const run = await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [target], session })
    expect((run.result as string[]).toSorted()).toEqual(["bare", "relative"])
  })

  it("skips a ./ command whose symlink leaves the plugin root and runs the other handlers", async () => {
    const { base, session, plugin } = await setup()
    const marker = join(base, "outside-ran")
    const target = await plugin("escape", { "hooks/ok.cjs": print("\"ok\"") }, [{ command: "./hooks/evil" }, { command: "./hooks/ok.cjs" }])
    await mkdir(join(base, "outside"))
    await writeFile(join(base, "outside/evil.cjs"), `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(marker)}, "")\n`)
    await chmod(join(base, "outside/evil.cjs"), 0o755)
    await symlink(join(base, "outside/evil.cjs"), join(base, "plugins/escape/hooks/evil"))
    const run = await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [target], session })
    expect(run.result).toEqual(["ok"])
    expect(run.handlers.find(handler => handler.command === "./hooks/evil")?.outcome).toMatchObject({ kind: "skipped", reports: [{ code: "hooks.handler-invalid" }] })
    await expect(readdir(base)).resolves.not.toContain("outside-ran")
  })

  it.each([
    ["no bytes", "", { kind: "none" }],
    ["only JSON whitespace", " \n\t\r\n", { kind: "none" }],
    ["{}", "{}", { kind: "failed" }],
    ["a valid object", "{\"decision\":\"deny\",\"reason\":\"no ls\"}", { kind: "output", output: { decision: "deny", reason: "no ls" } }],
    ["a field the event does not allow", "{\"decision\":\"allow\",\"additional_context\":\"x\"}", { kind: "failed" }],
    ["text that is not JSON", "deny", { kind: "failed" }],
    ["a JSON value that is not an object", "[]", { kind: "failed" }],
  ])("reads exit 0 with %s", async (_name, stdout, outcome) => {
    const { session, plugin } = await setup()
    const target = await plugin("output", { "hooks/out.cjs": `process.stdout.write(${JSON.stringify(stdout)})\n` }, [{ command: "./hooks/out.cjs" }])
    const run = await runPluginHookEvent({ event: "PreToolUse", input: preToolUse, plugins: [target], session })
    expect(run.handlers[0]!.outcome).toMatchObject(outcome)
    if (outcome.kind === "failed") {
      expect(run.handlers[0]!.outcome).toMatchObject({ reports: expect.arrayContaining([expect.objectContaining({ code: "hooks.invocation-failed" })]) })
      expect(run.result).toEqual({ decision: "none" })
    }
  })

  it("fails a handler that exits nonzero, also with a valid decision on stdout", async () => {
    const { session, plugin } = await setup()
    const target = await plugin("nonzero", { "hooks/fail.cjs": "process.stdout.write(JSON.stringify({ decision: \"deny\", reason: \"x\" }))\nprocess.stderr.write(\"broken\")\nprocess.exitCode = 2\n" }, [{ command: "./hooks/fail.cjs" }])
    const run = await runPluginHookEvent({ event: "PreToolUse", input: preToolUse, plugins: [target], session })
    expect(run.result).toEqual({ decision: "none" })
    expect(run.handlers[0]).toMatchObject({ exitCode: 2, stderr: "broken", outcome: { kind: "failed", reports: [{ code: "hooks.invocation-failed" }] } })
  })

  it("kills a handler that runs past the timeout", async () => {
    const { session, plugin } = await setup()
    const target = await plugin("slow", { "hooks/slow.cjs": "setTimeout(() => {}, 30_000)\n" }, [{ command: "./hooks/slow.cjs" }])
    const started = performance.now()
    const run = await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [target], session, timeout: 500 })
    expect(performance.now() - started).toBeLessThan(10_000)
    expect(run.handlers[0]!.outcome).toMatchObject({ kind: "failed", reports: [{ code: "hooks.invocation-failed", message: expect.stringContaining("timed out") }] })
  })

  it("continues after timeout even if the driver never settles wait", async () => {
    const { session, plugin } = await setup()
    const spawn = session.spawn!.bind(session)
    const start = vi.fn(spawn).mockImplementationOnce(async (...args) => {
      const child = await spawn(...args)
      vi.spyOn(child, "wait").mockReturnValue(new Promise(() => {}))
      return child
    })
    const target = await plugin("stalled", {}, [{ command: "true" }, { command: "echo", args: [JSON.stringify({ additional_context: "ok" })] }])
    const run = await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [target], session: { ...session, spawn: start }, concurrency: 1, timeout: 500 })
    expect(run.handlers[0]!.outcome).toMatchObject({ kind: "failed", reports: [{ message: expect.stringContaining("timed out") }] })
    expect(run.result).toEqual(["ok"])
  })

  it("kills a handler when the signal aborts", async () => {
    const { session, plugin } = await setup()
    const target = await plugin("abort", { "hooks/slow.cjs": "setTimeout(() => {}, 30_000)\n" }, [{ command: "./hooks/slow.cjs" }])
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 300)
    const started = performance.now()
    const run = await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [target], session, signal: controller.signal })
    expect(performance.now() - started).toBeLessThan(10_000)
    expect(run.handlers[0]!.outcome).toMatchObject({ kind: "failed", reports: [{ message: expect.stringContaining("aborted") }] })
  })

  it("fails a handler whose stdout passes the byte limit", async () => {
    const { session, plugin } = await setup()
    const target = await plugin("loud", { "hooks/loud.cjs": `process.stdout.write(JSON.stringify({ additional_context: "x".repeat(4096) }))\n` }, [{ command: "./hooks/loud.cjs" }])
    const run = await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [target], session, maxOutputBytes: 1024 })
    expect(run.result).toEqual([])
    expect(run.handlers[0]!.outcome).toMatchObject({ kind: "failed", reports: [{ message: expect.stringContaining("1024 bytes") }] })
  })

  it("fails a handler whose bare command cannot be launched", async () => {
    const { session, plugin } = await setup()
    const target = await plugin("missing", {}, [{ command: "vitehub-missing-hook-binary" }])
    const run = await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [target], session })
    expect(run.result).toEqual([])
    expect(run.handlers[0]!.outcome).toMatchObject({ kind: "failed", reports: [{ code: "hooks.invocation-failed" }] })
  })

  it("runs no more handlers at once than the concurrency limit", async () => {
    const { base, session, plugin } = await setup()
    const log = join(base, "log")
    await mkdir(log)
    const body = `const fs = require("node:fs"), id = process.argv[2]\nfs.writeFileSync(${JSON.stringify(log)} + "/" + id + ".start", String(Date.now()))\nsetTimeout(() => fs.writeFileSync(${JSON.stringify(log)} + "/" + id + ".end", String(Date.now())), 400)\n`
    const handlers = ["1", "2", "3", "4", "5"].map(id => ({ command: "./hooks/sleep.cjs", args: [id] }))
    const target = await plugin("busy", { "hooks/sleep.cjs": body }, handlers)
    await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [target], session, concurrency: 2 })
    const times = await Promise.all(["1", "2", "3", "4", "5"].map(async id => ({
      start: Number(await readFile(join(log, `${id}.start`), "utf8")),
      end: Number(await readFile(join(log, `${id}.end`), "utf8")),
    })))
    const overlap = Math.max(...times.map(({ start }) => times.filter(other => other.start <= start && other.end > start).length))
    expect(overlap).toBe(2)
  })

  it("combines the results of all plugins: a deny wins over an allow", async () => {
    const { session, plugin } = await setup()
    const allow = await plugin("allow", { "hooks/allow.cjs": "process.stdout.write(JSON.stringify({ decision: \"allow\" }))\n" }, [{ command: "./hooks/allow.cjs" }])
    const deny = await plugin("deny", { "hooks/deny.cjs": "process.stdout.write(JSON.stringify({ decision: \"deny\", reason: \"no ls\" }))\n" }, [{ command: "./hooks/deny.cjs" }])
    const run = await runPluginHookEvent({ event: "PreToolUse", input: preToolUse, plugins: [allow, deny], session })
    expect(run.result).toEqual({ decision: "deny", cause: "handler", reasons: ["no ls"] })
    expect(run.handlers.map(handler => handler.plugin).toSorted()).toEqual(["allow", "deny"])
  })

  it("collects additional_context from several handlers and plugins", async () => {
    const { session, plugin } = await setup()
    const first = await plugin("first", { "hooks/a.cjs": print("\"a\""), "hooks/b.cjs": print("\"b\"") }, [{ command: "./hooks/a.cjs" }, { command: "./hooks/b.cjs" }])
    const second = await plugin("second", { "hooks/c.cjs": print("\"c\"") }, [{ command: "./hooks/c.cjs" }])
    const run = await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [first, second], session })
    expect((run.result as string[]).toSorted()).toEqual(["a", "b", "c"])
    expect(run.handlers.every(handler => handler.durationMs >= 0)).toBe(true)
  })

  it("creates PLUGIN_DATA before the first run and keeps it between runs", async () => {
    const { session, plugin } = await setup()
    const body = `const fs = require("node:fs"), file = process.env.PLUGIN_DATA + "/count"\nconst count = fs.existsSync(file) ? Number(fs.readFileSync(file, "utf8")) + 1 : 1\nfs.writeFileSync(file, String(count))\n${print("String(count)")}`
    const target = await plugin("counter", { "hooks/count.cjs": body }, [{ command: "./hooks/count.cjs" }])
    const first = await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [target], session })
    const second = await runPluginHookEvent({ event: "SessionStart", input: sessionStart, plugins: [target], session })
    expect([first.result, second.result]).toEqual([["1"], ["2"]])
  })
})

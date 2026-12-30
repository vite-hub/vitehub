import { execFile, spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { codexDriver, defineAgent, defineCapability, runAgent } from "../src/index.ts"
import { nativePluginShim, nativePluginShimFile } from "../src/internal/native-plugin-shim.ts"
import { codexNativeHooks, installCodexPlugins } from "../src/internal/codex-plugins.ts"
import { driverCommand } from "../src/internal/driver-harness.ts"
import { loadPlugin, setLoadedPlugins } from "../src/internal/plugin-loader.ts"
import { openPluginSource, resolvePluginSource } from "../src/internal/plugin-source.ts"

import type { LoadedPlugin } from "../src/internal/plugin-loader.ts"

const schema = (kind: string) => `https://agent-plugins.org/schemas/1.1.0/${kind}.schema.json`
const posix = it.skipIf(process.platform === "win32")
let scratch: string

beforeAll(async () => { scratch = await mkdtemp(join(tmpdir(), "vitehub-codex-plugins-")) })
afterAll(async () => { await rm(scratch, { force: true, recursive: true }) })

async function pluginRoot(name: string): Promise<string> {
  const root = join(scratch, `${name}-${crypto.randomUUID()}`)
  const files: Record<string, string> = {
    "plugin.json": JSON.stringify({ $schema: schema("plugin"), name, version: "1.2.3", description: `The ${name} plugin.` }),
    "skills/hello/scripts/check.sh": "#!/bin/sh\n",
    "skills/hello/SKILL.md": "---\nname: hello\ndescription: Say hello.\n---\nHello.\n",
    "mcp.json": JSON.stringify({ $schema: schema("mcp"), mcpServers: { files: { type: "stdio", command: "node" } } }),
    ".mcp.json": JSON.stringify({ mcpServers: { native: { command: "node" } } }),
    "hooks.json": JSON.stringify({ $schema: schema("hooks"), hooks: {
      SessionStart: [{ command: "./skills/hello/scripts/check.sh" }],
      PreToolUse: [{ command: "./bin/hook.mjs", args: ["${PLUGIN_DATA}/seen.json"] }],
    } }),
    "bin/hook.mjs": "#!/usr/bin/env node\n",
  }
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true })
    await writeFile(join(root, path), content, { mode: 0o755 })
  }
  await writeFile(join(scratch, "outside.txt"), "outside")
  await symlink(join(scratch, "outside.txt"), join(root, "bin", "outside.txt"))
  return root
}

async function load(key: string, root: string): Promise<LoadedPlugin> {
  const opened = await openPluginSource({ agent: "agent", dataDir: join(scratch, "data"), key, source: resolvePluginSource(key, root) })
  return await loadPlugin({ ...opened, key })
}

async function fakeCodex(directory: string) {
  const path = join(directory, "codex.mjs")
  await writeFile(path, `#!${process.execPath}
import { appendFileSync, cpSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
const args = process.argv.slice(2)
const directory = ${JSON.stringify(directory)}
appendFileSync(join(directory, "calls.jsonl"), JSON.stringify({ args, home: process.env.CODEX_HOME }) + "\\n")
const config = join(process.env.CODEX_HOME ?? "", "config.toml")
if (args.includes("--version")) console.log("codex-cli 0.179.0")
else if (args[0] === "plugin" && args[1] === "marketplace") cpSync(args[3], join(directory, "snapshot"), { recursive: true })
else if (args[0] === "plugin" && args[1] === "add") appendFileSync(config, "[plugins." + JSON.stringify(args[2]) + "]\\nenabled = true\\n")
else if (args.length === 1 && args[0] === "app-server") {
  for await (const line of createInterface({ input: process.stdin })) {
    if (JSON.parse(line).method !== "hooks/list") continue
    console.log("starting hook discovery")
    const hook = (event, pluginId) => ({ key: pluginId + ":hooks/hooks.json:" + event + ":0:0", pluginId, currentHash: "sha256:" + event + "/sha256:manifest" })
    console.log(JSON.stringify({ id: 2, result: { data: [{ hooks: [hook("session_start", "demo@vitehub"), hook("pre_tool_use", "demo@vitehub"), hook("pre_tool_use", "host@other")] }] } }))
  }
}
else if (args.includes("app-server")) {
  writeFileSync(join(directory, "argv.json"), JSON.stringify(args))
  writeFileSync(join(directory, "config.toml"), readFileSync(config, "utf8"))
}
`, { mode: 0o700 })
  return path
}

const readJson = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, "utf8"))

describe("codexDriver({ plugins })", () => {
  it("uses the session command fallback when no packaged executable exists", () => {
    expect(driverCommand({ binaryPath: undefined, commandPath: "/custom/codex" })).toBe("/custom/codex")
    expect(driverCommand({ binaryPath: "/installed/codex", commandPath: "/custom/codex" })).toBe("/installed/codex")
  })

  posix("does not stage plugins after cancellation", async () => {
    const home = await mkdtemp(join(scratch, "cancel-"))
    const stage = join(home, "stage")
    const plugins = [await load("demo", await pluginRoot("demo"))]
    await expect(installCodexPlugins({ codex: await fakeCodex(home), cwd: home, env: {}, home, plugins, stage, signal: AbortSignal.abort() }))
      .rejects.toMatchObject({ name: "AbortError" })
    expect(existsSync(stage)).toBe(false)
  })

  posix("installs only the named plugin in the private Codex Home and trusts its hooks", async () => {
    const directory = await mkdtemp(join(scratch, "run-"))
    const binaryPath = await fakeCodex(directory)
    const plugins = [await load("demo", await pluginRoot("demo")), await load("other", await pluginRoot("other"))]
    const agent = defineAgent({
      runtime: false,
      capabilities: [defineCapability({ id: "loaded-plugins", resolve(context) { setLoadedPlugins(context.context, plugins) } })],
      driver: codexDriver({ isolated: true, plugins: ["demo"], providerSettings: { binaryPath } }),
    })
    await runAgent(agent, { prompt: "hello", timeout: 10_000 }).catch(() => undefined)

    const calls = (await readFile(join(directory, "calls.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line) as { args: string[], home: string })
    const home = calls[0]!.home
    expect(home).toContain("vitehub-provider-")
    expect(home.endsWith(join("home", ".codex"))).toBe(true)
    expect(calls.every(call => call.home === home)).toBe(true)
    expect(calls.filter(call => call.args[0] === "plugin").map(call => call.args.slice(0, 3))).toEqual([["plugin", "marketplace", "add"], ["plugin", "add", "demo@vitehub"]])

    const snapshot = join(directory, "snapshot")
    expect(await readJson(join(snapshot, ".agents/plugins/marketplace.json"))).toEqual({
      name: "vitehub",
      plugins: [{ name: "demo", source: { source: "local", path: "./plugins/demo" }, policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" } }],
    })
    const staged = join(snapshot, "plugins/demo")
    expect(await readJson(join(staged, ".codex-plugin/plugin.json"))).toEqual({ name: "demo", version: "1.2.3", description: "The demo plugin." })
    for (const path of ["plugin.json", "hooks.json", "mcp.json", ".mcp.json", "skills", ".vitehub/root/bin/outside.txt"]) expect(existsSync(join(staged, path)), path).toBe(false)
    expect(existsSync(join(staged, ".vitehub/root/bin/hook.mjs"))).toBe(true)
    expect(existsSync(join(staged, ".vitehub/root/skills/hello/scripts/check.sh"))).toBe(true)
    expect(existsSync(join(snapshot, "plugins/other"))).toBe(false)
    const native = codexNativeHooks(plugins[0]!)
    expect(await readJson(join(staged, "hooks/hooks.json"))).toEqual({ hooks: native.hooks })
    expect(await readJson(join(staged, ".vitehub/processes.json"))).toEqual(native.shim)
    await expect(readFile(join(staged, `.vitehub/${nativePluginShimFile}`), "utf8")).resolves.toBe(nativePluginShim)

    expect(await readFile(join(directory, "config.toml"), "utf8")).toBe([
      "[plugins.\"demo@vitehub\"]\nenabled = true\n",
      "\n[hooks.state.\"demo@vitehub:hooks/hooks.json:session_start:0:0\"]\ntrusted_hash = \"sha256:session_start\"\n",
      "\n[hooks.state.\"demo@vitehub:hooks/hooks.json:pre_tool_use:0:0\"]\ntrusted_hash = \"sha256:pre_tool_use\"\n",
    ].join(""))
    const argv: string[] = JSON.parse(await readFile(join(directory, "argv.json"), "utf8"))
    expect(argv).not.toContain("features.plugins=false")
    for (const feature of ["remote_plugin", "apps", "browser_use", "computer_use", "image_generation"]) expect(argv).toContain(`features.${feature}=false`)
    expect(argv).toContain("skills.bundled.enabled=false")
  })

  posix("rejects conflicting manifest names before staging either plugin", async () => {
    const home = await mkdtemp(join(scratch, "collision-"))
    const stage = join(home, "stage")
    const plugins = [await load("first", await pluginRoot("demo")), await load("second", await pluginRoot("demo"))]
    await expect(installCodexPlugins({ codex: await fakeCodex(home), cwd: home, env: {}, home, plugins, stage }))
      .rejects.toMatchObject({ code: "AGENT_PLUGIN_CODEX_INSTALL_FAILED" })
    expect(existsSync(stage)).toBe(false)
  })

  posix("rejects a missing hook even when another plugin has a hook", async () => {
    const home = await mkdtemp(join(scratch, "missing-"))
    const root = await pluginRoot("demo")
    await writeFile(join(root, "hooks.json"), JSON.stringify({ $schema: schema("hooks"), hooks: {
      SessionStart: [{ command: "./skills/hello/scripts/check.sh" }],
      PreToolUse: [{ command: "./bin/hook.mjs" }],
      Stop: [{ command: "./bin/hook.mjs" }],
    } }))
    const plugins = [await load("demo", root)]
    await expect(installCodexPlugins({ codex: await fakeCodex(home), cwd: home, env: {}, home, plugins, stage: join(home, "stage") }))
      .rejects.toMatchObject({ code: "AGENT_PLUGIN_CODEX_HOOKS_UNLISTED" })
    expect(await readFile(join(home, "config.toml"), "utf8")).not.toContain("trusted_hash")
  })

  posix("rejects a plugin that agentPlugins() did not load", async () => {
    const directory = await mkdtemp(join(scratch, "run-"))
    const agent = defineAgent({ runtime: false, driver: codexDriver({ isolated: true, plugins: ["missing"], providerSettings: { binaryPath: await fakeCodex(directory) } }) })
    const [error] = await runAgent(agent, { prompt: "hello", timeout: 10_000 })
    expect(error).toMatchObject({ cause: { code: "AGENT_PLUGIN_CODEX_NOT_LOADED" } })
  })

  it("rejects a custom launcher before installing native plugins", () => {
    const driver = codexDriver({ isolated: true, plugins: ["demo"], launch: { command: "ssh", args: ["host", "codex"] } })
    expect(() => defineAgent({ runtime: false, driver })).toThrow(expect.objectContaining({ code: "AGENT_PLUGIN_CODEX_HOME_REQUIRED" }))
  })

  posix.each(["-c 'features.hooks=false # disabled'", "--disable codex_hooks", "-c features.codex_hooks=false", "--disable plugins", "-c features.plugins=false", "--disable hooks", "--config=features.hooks=false", "-c 'features={hooks=false}'"])("rejects %s before starting Codex", async (launchArgs) => {
    const directory = await mkdtemp(join(scratch, "run-"))
    const driver = codexDriver({ isolated: true, plugins: ["demo"], providerSettings: { binaryPath: await fakeCodex(directory), launchArgs } })
    const [error] = await runAgent(defineAgent({ runtime: false, driver }), { prompt: "hello", timeout: 10_000 })
    expect(error).toMatchObject({ cause: { code: "AGENT_CODEX_ISOLATION_LAUNCH_ARGS" } })
    expect(existsSync(join(directory, "calls.jsonl"))).toBe(false)
  })

  posix.each(["-c 'features.hooks=false # disabled'", "-c 'features={codex_hooks=false}'", "-c plugins.demo@vitehub.enabled=false", "--config='plugins.demo@vitehub={enabled=false}'", "-c 'plugins={\"demo@vitehub\"={enabled=false}}'", "-c features.hooks=false", "-c 'features={apps=false, plugins = false}'"])("rejects %s in the launch environment", async (launchArgs) => {
    const driver = codexDriver({ isolated: true, plugins: ["demo"], env: { VITEHUB_CODEX_LAUNCH_ARGS: launchArgs } })
    const [error] = await runAgent(defineAgent({ runtime: false, driver }), { prompt: "hello", timeout: 10_000 })
    expect(error).toMatchObject({ cause: { code: "AGENT_CODEX_ISOLATION_LAUNCH_ARGS" } })
  })

  it.each([{ plugins: "demo" }, { plugins: ["demo", 1] }])("rejects malformed plugin selections $plugins", ({ plugins }) => {
    // @ts-expect-error JavaScript callers can supply invalid plugin keys.
    const driver = codexDriver({ isolated: true, plugins })
    expect(() => defineAgent({ runtime: false, driver })).toThrow(expect.objectContaining({ code: "AGENT_PLUGIN_CODEX_SELECTION_INVALID" }))
  })

  it("needs an isolated run", () => {
    expect(() => defineAgent({ runtime: false, driver: codexDriver({ plugins: ["demo"] }) })).toThrow(expect.objectContaining({ code: "AGENT_PLUGIN_CODEX_HOME_REQUIRED" }))
  })
})

describe("the Codex hook shim", () => {
  async function shim(event: string, stdout: string, exitCode = 0, options: { handler?: string, timeout?: number } = {}) {
    const directory = await mkdtemp(join(scratch, "shim-"))
    const root = join(directory, ".vitehub/root")
    const data = join(directory, "data")
    await mkdir(root, { recursive: true })
    await mkdir(join(root, "bin"))
    await writeFile(join(directory, ".vitehub", nativePluginShimFile), nativePluginShim)
    await writeFile(join(root, "bin/handler.mjs"), `#!${process.execPath}
import { writeFileSync } from "node:fs"
let input = ""
for await (const chunk of process.stdin.setEncoding("utf8")) input += chunk
writeFileSync(process.argv[2], JSON.stringify({ input: JSON.parse(input), env: process.env, cwd: process.cwd() }))
${options.handler ?? ""}
process.stdout.write(${JSON.stringify(stdout)})
process.exitCode = ${exitCode}
`, { mode: 0o755 })
    const hooks = { [event]: [{ command: "./bin/handler.mjs", args: ["${PLUGIN_DATA}/seen.json"] }] }
    const native = codexNativeHooks({ data, hooks: { specVersion: "1.1.0", hooks } })
    await writeFile(join(directory, ".vitehub/processes.json"), JSON.stringify({ ...native.shim, timeout: options.timeout }))
    const command = (native.hooks[event]![0] as { hooks: Array<{ command: string }> }).hooks[0]!.command.replaceAll("${PLUGIN_ROOT}", directory)
    return { command, data, root }
  }

  async function runHook(command: string, input: unknown) {
    const child = spawn("sh", ["-c", command], { env: { PATH: process.env.PATH, SECRET: "do-not-pass" } })
    child.stdin.end(JSON.stringify(input))
    let stdout = ""
    child.stdout.on("data", (data: Buffer) => { stdout += data })
    const code = await new Promise(done => child.on("close", done))
    return { code, stdout }
  }

  const nativeInput = { session_id: "s1", cwd: "/work", hook_event_name: "PreToolUse", transcript_path: "/t.jsonl", permission_mode: "default", tool_use_id: "u1", tool_name: "Bash", tool_input: { command: "ls" } }

  posix("maps a PreToolUse denial and gives the handler only the portable input and environment", async () => {
    const { command, data, root } = await shim("PreToolUse", JSON.stringify({ decision: "deny", reason: "No." }))
    const result = await runHook(command, nativeInput)
    expect(result).toEqual({ code: 0, stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "No." } }) })
    const seen = await readJson(join(data, "seen.json")) as { input: unknown, env: Record<string, string>, cwd: string }
    expect(seen.input).toEqual({ hook_event_name: "PreToolUse", session_id: "s1", cwd: "/work", tool_use_id: "u1", tool_name: "Bash", tool_input: { command: "ls" } })
    expect(seen.env).toMatchObject({ PLUGIN_ROOT: root, PLUGIN_DATA: data })
    expect(Object.keys(seen.env).every(key => ["PATH", "HOME", "LANG", "TMPDIR", "PLUGIN_ROOT", "PLUGIN_DATA"].includes(key))).toBe(true)
    expect(seen.cwd).toBe(root)
  })

  posix.each([
    ["PreToolUse", JSON.stringify({ decision: "allow" }), { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } }],
    ["UserPromptSubmit", JSON.stringify({ decision: "deny", reason: "No." }), { decision: "block", reason: "No." }],
    ["SessionStart", JSON.stringify({ additional_context: "Hi." }), { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "Hi." } }],
    ["Stop", JSON.stringify({ decision: "continue", reason: "More." }), { decision: "block", reason: "More." }],
  ])("maps %s output %s", async (event, stdout, expected) => {
    const { command } = await shim(event, stdout)
    await expect(runHook(command, { ...nativeInput, hook_event_name: event, prompt: "p", stop_hook_active: true })).resolves.toEqual({ code: 0, stdout: JSON.stringify(expected) })
  })

  posix("gives Stop continuation_active false and UserPromptSubmit an empty prompt when Codex leaves them out", async () => {
    const stop = await shim("Stop", "")
    await runHook(stop.command, { session_id: "s1", cwd: "/work" })
    expect((await readJson(join(stop.data, "seen.json")) as { input: unknown }).input).toEqual({ hook_event_name: "Stop", session_id: "s1", cwd: "/work", continuation_active: false })
    const prompt = await shim("UserPromptSubmit", "")
    await runHook(prompt.command, { session_id: "s1", cwd: "/work" })
    expect((await readJson(join(prompt.data, "seen.json")) as { input: unknown }).input).toEqual({ hook_event_name: "UserPromptSubmit", session_id: "s1", cwd: "/work", prompt: "" })
  })

  posix("stops a handler that exceeds its timeout", async () => {
    const { command } = await shim("SessionStart", "", 0, { handler: "(await import('node:child_process')).spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: 'inherit' })", timeout: 500 })
    await expect(runHook(command, nativeInput)).resolves.toEqual({ code: 1, stdout: "" })
  })

  posix("rejects invalid UTF-8 inside a JSON string", async () => {
    const handler = `process.stdout.write(Buffer.concat([Buffer.from('{"additional_context":"'), Buffer.from([255]), Buffer.from('"}')]))`
    const { command } = await shim("SessionStart", "", 0, { handler })
    await expect(runHook(command, nativeInput)).resolves.toEqual({ code: 1, stdout: "" })
  })

  posix("rejects valid JSON over one MiB in UTF-8", async () => {
    const { command } = await shim("SessionStart", JSON.stringify({ additional_context: "界".repeat(350_000) }))
    await expect(runHook(command, nativeInput)).resolves.toEqual({ code: 1, stdout: "" })
  })

  posix("preserves UTF-8 prompts across input chunks", async () => {
    const { command, data } = await shim("UserPromptSubmit", "")
    const prompt = "界".repeat(100_000)
    await expect(runHook(command, { prompt })).resolves.toEqual({ code: 0, stdout: "" })
    expect(await readJson(join(data, "seen.json"))).toMatchObject({ input: { prompt } })
  })

  posix("renames tool_response and stop_hook_active", async () => {
    const post = await shim("PostToolUse", "")
    await expect(runHook(post.command, { ...nativeInput, hook_event_name: "PostToolUse", tool_response: { ok: true } })).resolves.toEqual({ code: 0, stdout: "" })
    expect((await readJson(join(post.data, "seen.json")) as { input: unknown }).input).toMatchObject({ tool_result: { ok: true } })
    const stop = await shim("Stop", "")
    await runHook(stop.command, { session_id: "s1", cwd: "/work", stop_hook_active: true })
    expect((await readJson(join(stop.data, "seen.json")) as { input: unknown }).input).toEqual({ hook_event_name: "Stop", session_id: "s1", cwd: "/work", continuation_active: true })
  })

  posix.each([
    ["an empty object", "{}", 0],
    ["invalid JSON", "nope", 0],
    ["a context for PreToolUse", JSON.stringify({ additional_context: "x" }), 0],
    ["a nonzero exit", "", 3],
  ])("fails with exit 1, never 2, on %s", async (_name, stdout, exitCode) => {
    const { command } = await shim("PreToolUse", stdout, exitCode)
    await expect(runHook(command, nativeInput)).resolves.toEqual({ code: 1, stdout: "" })
  })

  posix("fails when the handler resolves outside the plugin root", async () => {
    const { command, root } = await shim("PreToolUse", "")
    await rm(join(root, "bin/handler.mjs"))
    await symlink(join(scratch, "outside.txt"), join(root, "bin/handler.mjs"))
    await expect(runHook(command, nativeInput)).resolves.toEqual({ code: 1, stdout: "" })
  })
})

const realCodex = it.runIf(Boolean(process.env.VITEHUB_TEST_REAL_CODEX) && process.platform !== "win32")

realCodex("installs the plugin in a real Codex with only that plugin enabled and its hooks trusted", async () => {
  const home = await mkdtemp(join(scratch, "real-home-"))
  const cwd = await mkdtemp(join(scratch, "real-cwd-"))
  const env = { PATH: process.env.PATH ?? "", HOME: home, CODEX_HOME: join(home, ".codex") }
  await mkdir(env.CODEX_HOME)
  const plugin = await load("demo", await pluginRoot("demo"))
  await installCodexPlugins({ codex: "codex", cwd, env, home: env.CODEX_HOME, plugins: [plugin], stage: join(home, "stage") })

  const list = JSON.parse((await promisify(execFile)("codex", ["plugin", "list", "--json"], { cwd, env })).stdout) as { installed: Array<{ pluginId: string, enabled: boolean }> }
  expect(list.installed.map(({ enabled, pluginId }) => ({ enabled, pluginId }))).toEqual([{ enabled: true, pluginId: "demo@vitehub" }])

  const child = spawn("codex", ["app-server"], { cwd, env, stdio: ["pipe", "pipe", "ignore"] })
  child.stdin.write(`${[
    { id: 1, method: "initialize", params: { clientInfo: { name: "test", version: "0" } } },
    { method: "initialized" },
    { id: 2, method: "hooks/list", params: { cwds: [cwd] } },
  ].map(message => JSON.stringify({ jsonrpc: "2.0", ...message })).join("\n")}\n`)
  let output = ""
  for await (const chunk of child.stdout) {
    output += chunk
    if (output.includes("\"id\":2")) break
  }
  child.kill()
  const hooks = (JSON.parse(output.split("\n").find(line => line.includes("\"id\":2"))!) as { result: { data: Array<{ hooks: Array<{ eventName: string, trustStatus: string, command: string }> }> } }).result.data[0]!.hooks
  expect(hooks.map(hook => [hook.eventName, hook.trustStatus]).sort()).toEqual([["preToolUse", "trusted"], ["sessionStart", "trusted"]])
  expect(hooks.every(hook => hook.command.includes(join(".codex", "plugins", "cache", "vitehub", "demo", "1.2.3", ".vitehub", nativePluginShimFile)))).toBe(true)
}, 60_000)

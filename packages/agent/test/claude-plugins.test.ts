import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { defineWorkspace } from "@vite-hub/workspace"
import { useWorkspaceFacade } from "@vite-hub/workspace/internal/workspace"
import { registerWorkspace } from "@vite-hub/workspace/test"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { agentPlugins, getPluginReports } from "../src/capabilities.ts"
import { resolveAgentCapabilities } from "../src/capability-runtime.ts"
import { claudeCodeDriver, codexDriver, fallbackDriver } from "../src/index.ts"
import { normalizeAgentDriver } from "../src/internal/agent-driver.ts"
import { claudeBuiltinPlugins, stageClaudePlugins } from "../src/internal/claude-plugin.ts"
import { runInAgentInvocationScope } from "../src/internal/invocation-scope.ts"
import { getLoadedPlugins, loadPlugin } from "../src/internal/plugin-loader.ts"
import { openPluginSource, resolvePluginSource } from "../src/internal/plugin-source.ts"
import { createAgentEnvIdentity } from "../src/internal/env-identity.ts"
import { createAgentInvocationContextStore } from "../src/invocation-context.ts"

import type { LoadedPlugin } from "../src/internal/plugin-loader.ts"

const schema = (kind: string) => `https://agent-plugins.org/schemas/1.1.0/${kind}.schema.json`
const echoInput = `let s="";process.stdin.on("data",c=>s+=c).on("end",()=>process.stdout.write(JSON.stringify({additional_context:JSON.stringify({input:JSON.parse(s),cwd:process.cwd(),env:Object.keys(process.env).sort(),data:process.env.PLUGIN_DATA,argv:process.argv.slice(2)})})))`
const printArgs = "process.stdin.resume();process.stdin.on(\"end\",()=>process.stdout.write(process.argv[2]))"

let scratch: string
let root: string
let outside: string

async function write(path: string, content: string) {
  await mkdir(join(path, ".."), { recursive: true })
  await writeFile(path, content)
}

async function load(key = "release"): Promise<LoadedPlugin> {
  const opened = await openPluginSource({ agent: "agent", dataDir: join(scratch, "data"), key, source: resolvePluginSource(key, root) })
  return await loadPlugin({ ...opened, key })
}

function runHook(command: string, input: Record<string, unknown>, env: Record<string, string> = {}) {
  return spawnSync("sh", ["-c", command], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: scratch, SECRET: "leak", ...env }, input: JSON.stringify(input) })
}

beforeAll(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), "vitehub-claude-plugins-")))
  root = join(scratch, "plugin")
  outside = join(scratch, "outside.mjs")
  await write(outside, "")
  await write(join(root, "plugin.json"), JSON.stringify({ $schema: schema("plugin"), name: "release-tools", version: "1.2.0", description: "Release helpers." }))
  await write(join(root, "skills/ship/SKILL.md"), "---\nname: ship\ndescription: Ship a release.\n---\nShip it.\n")
  await write(join(root, "skills/ship/notes/steps.md"), "Step one.\n")
  await write(join(root, "bin/echo.mjs"), echoInput)
  await write(join(root, "bin/args.mjs"), printArgs)
  await write(join(root, "bin/fail.mjs"), "process.exit(3)")
  await write(join(root, "bin/deny.mjs"), "process.stdin.resume();process.stdin.on(\"end\",()=>process.stdout.write(JSON.stringify({decision:\"deny\",reason:\"No pushes.\"})))")
  await write(join(root, "bin/allow.mjs"), "process.stdin.resume();process.stdin.on(\"end\",()=>process.stdout.write(JSON.stringify({decision:\"allow\"})))")
  await write(join(root, "bin/server.mjs"), "process.stdout.write(JSON.stringify({cwd:process.cwd(),root:process.env.PLUGIN_ROOT,home:process.env.HOME,token:process.env.TOKEN,secret:process.env.SECRET??null,argv:process.argv.slice(2)}))")
  await symlink(outside, join(root, "bin/escape.mjs"))
  await write(join(root, "mcp.json"), JSON.stringify({
    $schema: schema("mcp"),
    mcpServers: {
      local: { type: "stdio", command: "node", args: ["${PLUGIN_ROOT}/bin/server.mjs", "${PLUGIN_DATA}/db"], env: { HOME: root, TOKEN: "t" }, cwd: "./bin" },
      remote: { type: "streamable-http", url: "https://example.com/mcp", headers: { "X-Team": "core" } },
      escaped: { type: "stdio", command: "./bin/escape.mjs" },
    },
  }))
  await write(join(root, "hooks.json"), JSON.stringify({
    $schema: schema("hooks"),
    hooks: {
      SessionStart: [{ command: "node", args: ["./bin/echo.mjs", "${PLUGIN_ROOT}"] }],
      UserPromptSubmit: [{ command: "node", args: ["./bin/deny.mjs"] }],
      PreToolUse: [{ command: "node", args: ["./bin/deny.mjs"] }, { command: "node", args: ["./bin/allow.mjs"] }, { command: "./bin/escape.mjs" }],
      PostToolUse: [{ command: "node", args: ["./bin/echo.mjs"] }, { command: "node", args: ["./bin/fail.mjs"] }],
      Stop: [{ command: "node", args: ["./bin/args.mjs", "{\"decision\":\"continue\",\"reason\":\"Run the tests.\"}"] }],
    },
  }))
})

afterAll(async () => {
  await rm(scratch, { force: true, recursive: true })
})

describe("stageClaudePlugins()", () => {
  let staged: Awaited<ReturnType<typeof stageClaudePlugins>>
  let plugin: LoadedPlugin
  let wrapper: string
  let hooks: Record<string, Array<{ matcher?: string, hooks: Array<{ type: string, command: string }> }>>

  beforeAll(async () => {
    plugin = await load()
    staged = await stageClaudePlugins([plugin], join(scratch, "stage"))
    wrapper = join(scratch, "stage/plugins/release")
    hooks = JSON.parse(await readFile(join(wrapper, ".claude-plugin/hooks.json"), "utf8")).hooks
  })

  it("rejects extra plugins and conflicting settings for primary and auxiliary launches", async () => {
    await expect(stageClaudePlugins([plugin], scratch, ["--plugin-dir", "/extra"])).rejects.toThrow("--plugin-dir")
    await expect(stageClaudePlugins([], scratch, ["--plugin-dir=/extra"])).rejects.toThrow("--plugin-dir")
    for (const selected of [[plugin], []]) {
      for (const flag of ["--plugin-dir-no-mcp", "--settings"]) {
        await expect(stageClaudePlugins(selected, scratch, [flag, "/extra"])).rejects.toThrow(flag)
        await expect(stageClaudePlugins(selected, scratch, [`${flag}=/extra`])).rejects.toThrow(flag)
      }
      await expect(stageClaudePlugins(selected, scratch, ["--plugin-url=https://example.com/plugin"])).rejects.toThrow("--plugin-url")
      await expect(stageClaudePlugins(selected, scratch, [], "/extra")).rejects.toThrow("CLAUDE_CODE_PLUGIN_DIRS")
    }
    const auxiliary = await stageClaudePlugins([], join(scratch, "auxiliary"), ["--verbose"])
    const settings = JSON.parse(await readFile(join(scratch, "auxiliary/settings.json"), "utf8"))
    expect(settings).toEqual({ enabledPlugins: Object.fromEntries(claudeBuiltinPlugins.map(id => [id, false])) })
    expect(auxiliary.launchArgs).toBe(`--settings ${JSON.stringify(join(scratch, "auxiliary/settings.json"))}`)
  })

  it("writes a native manifest that points at generated MCP and hooks files, and the valid Skills", async () => {
    expect(JSON.parse(await readFile(join(wrapper, ".claude-plugin/plugin.json"), "utf8"))).toEqual({
      name: "release-tools",
      version: "1.2.0",
      description: "Release helpers.",
      mcpServers: "./.claude-plugin/mcp.json",
      hooks: "./.claude-plugin/hooks.json",
    })
    await expect(readFile(join(wrapper, "skills/ship/notes/steps.md"), "utf8")).resolves.toBe("Step one.\n")
    expect((await readdir(wrapper)).sort()).toEqual([".claude-plugin", "skills"])
  })

  it("loads only the named plugins: a private config directory, the built-in plugins off", async () => {
    expect(staged.configDir).toBe(join(scratch, "stage/config"))
    await expect(readdir(staged.configDir)).resolves.toEqual([])
    expect(staged.launchArgs).toBe(`--plugin-dir ${JSON.stringify(wrapper)} --settings ${JSON.stringify(join(scratch, "stage/settings.json"))}`)
    const settings = JSON.parse(await readFile(join(scratch, "stage/settings.json"), "utf8"))
    expect(settings.enabledPlugins).toEqual({
      ...Object.fromEntries(claudeBuiltinPlugins.map(id => [id, false])),
      "release-tools@inline": true,
    })
  })

  it("maps MCP servers to Claude Code's format and leaves out a command that escapes the root", async () => {
    const { mcpServers } = JSON.parse(await readFile(join(wrapper, ".claude-plugin/mcp.json"), "utf8"))
    expect(Object.keys(mcpServers)).toEqual(["local", "remote"])
    expect(mcpServers.remote).toEqual({ type: "http", url: "https://example.com/mcp", headers: { "X-Team": "core" } })
    expect(mcpServers.local).toMatchObject({ type: "stdio", command: process.execPath })
    expect(plugin.reports).toContainEqual(expect.objectContaining({ code: "mcp.server-invalid", path: ["mcpServers", "escaped"] }))

    const run = spawnSync(mcpServers.local.command, mcpServers.local.args, { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: scratch, SECRET: "leak" } })
    expect(run.status).toBe(0)
    expect(JSON.parse(run.stdout)).toEqual({ cwd: join(root, "bin"), root, home: root, token: "t", secret: null, argv: [join(plugin.data, "db")] })
  })

  it("gives a stdio MCP server its configured environment over the host one", async () => {
    const envRoot = join(scratch, "env-plugin")
    await write(join(envRoot, "plugin.json"), JSON.stringify({ $schema: schema("plugin"), name: "env-tools", version: "1.0.0" }))
    await write(join(envRoot, "bin/env.mjs"), "process.stdout.write(JSON.stringify({home:process.env.HOME,lang:process.env.LANG,root:process.env.PLUGIN_ROOT}))")
    await write(join(envRoot, "mcp.json"), JSON.stringify({ $schema: schema("mcp"), mcpServers: { env: { type: "stdio", command: "node", args: ["${PLUGIN_ROOT}/bin/env.mjs"], env: { HOME: "/configured", LANG: "C" } } } }))
    const opened = await openPluginSource({ agent: "agent", dataDir: join(scratch, "data"), key: "env", source: resolvePluginSource("env", envRoot) })
    await stageClaudePlugins([await loadPlugin({ ...opened, key: "env" })], join(scratch, "env-stage"))
    const { mcpServers } = JSON.parse(await readFile(join(scratch, "env-stage/plugins/env/.claude-plugin/mcp.json"), "utf8"))
    const run = spawnSync(mcpServers.env.command, mcpServers.env.args, { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: scratch, LANG: "en_US.UTF-8" } })
    expect(JSON.parse(run.stdout)).toEqual({ home: "/configured", lang: "C", root: envRoot })
  })

  it("generates native hook groups with a matcher only for tool events", () => {
    expect(Object.keys(hooks)).toEqual(["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"])
    expect(hooks.SessionStart![0]!.matcher).toBeUndefined()
    expect(hooks.Stop![0]!.matcher).toBeUndefined()
    expect(hooks.PreToolUse![0]!.matcher).toBe("*")
    expect(hooks.PreToolUse![0]!.hooks).toHaveLength(2)
    expect(plugin.reports).toContainEqual(expect.objectContaining({ code: "hooks.handler-invalid", path: ["hooks", "PreToolUse", 2] }))
  })

  it("gives a handler the portable input, the plugin root as cwd and only the portable environment", () => {
    const run = runHook(hooks.SessionStart![0]!.hooks[0]!.command, { session_id: "s1", cwd: scratch, hook_event_name: "SessionStart", transcript_path: "/t", permission_mode: "default", source: "startup" })
    expect(run.status).toBe(0)
    const output = JSON.parse(run.stdout)
    expect(output.hookSpecificOutput.hookEventName).toBe("SessionStart")
    const seen = JSON.parse(output.hookSpecificOutput.additionalContext)
    expect(seen.input).toEqual({ hook_event_name: "SessionStart", session_id: "s1", cwd: scratch })
    expect(seen.cwd).toBe(root)
    expect(seen.env).toEqual(["HOME", "PATH", "PLUGIN_DATA", "PLUGIN_ROOT"])
    expect(seen.argv).toEqual([root])
  })

  it("renames tool_response to tool_result for PostToolUse, and fails without blocking", () => {
    const input = { session_id: "s1", cwd: scratch, hook_event_name: "PostToolUse", tool_use_id: "u1", tool_name: "Bash", tool_input: { command: "ls" }, tool_response: { stdout: "a" }, transcript_path: "/t" }
    const [echo, fail] = hooks.PostToolUse![0]!.hooks
    const seen = JSON.parse(JSON.parse(runHook(echo!.command, input).stdout).hookSpecificOutput.additionalContext)
    expect(seen.input).toEqual({ hook_event_name: "PostToolUse", session_id: "s1", cwd: scratch, tool_use_id: "u1", tool_name: "Bash", tool_input: { command: "ls" }, tool_result: { stdout: "a" } })
    const failed = runHook(fail!.command, input)
    expect(failed.status).toBe(1)
    expect(failed.stdout).toBe("")
  })

  it("maps decisions to Claude Code's output", () => {
    const tool = { session_id: "s1", cwd: scratch, hook_event_name: "PreToolUse", tool_use_id: "u1", tool_name: "Bash", tool_input: {} }
    const [deny, allow] = hooks.PreToolUse![0]!.hooks
    expect(JSON.parse(runHook(deny!.command, tool).stdout)).toEqual({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "No pushes." } })
    expect(runHook(allow!.command, tool)).toMatchObject({ status: 0, stdout: "" })
    expect(JSON.parse(runHook(hooks.UserPromptSubmit![0]!.hooks[0]!.command, { session_id: "s1", cwd: scratch, hook_event_name: "UserPromptSubmit", prompt: "push" }).stdout)).toEqual({ decision: "block", reason: "No pushes." })
    expect(JSON.parse(runHook(hooks.Stop![0]!.hooks[0]!.command, { session_id: "s1", cwd: scratch, hook_event_name: "Stop", stop_hook_active: false }).stdout)).toEqual({ decision: "block", reason: "Run the tests." })
  })
})

describe("claudeCodeDriver({ plugins })", () => {
  it("accepts plugin keys on Claude Code and Codex only", () => {
    expect(normalizeAgentDriver({ driver: claudeCodeDriver({ plugins: ["release", "release"], reasoningEffort: "high" }) } as never)).toMatchObject({ plugins: ["release"], reasoningEffort: "high", provider: "claude-code" })
    expect(() => normalizeAgentDriver({ driver: claudeCodeDriver({ plugins: ["../up"] }) } as never)).toThrow(expect.objectContaining({ code: "AGENT_R0454" }))
    expect(() => normalizeAgentDriver({ driver: { ...claudeCodeDriver(), kind: "provider", provider: "gemini", plugins: ["release"] } } as never)).toThrow()
  })

  it("requires compatible native Claude plugins across fallback Drivers", () => {
    const claude = claudeCodeDriver({ plugins: ["release"] })
    for (const driver of [fallbackDriver([claude, codexDriver()]), fallbackDriver([codexDriver(), claude])]) {
      expect(() => normalizeAgentDriver({ driver } as never)).toThrow(/same set of native Claude Code plugins/)
    }
  })

  it("rejects native Claude plugins with an MCP Connection before launch", async () => {
    const capability = agentPlugins({ plugins: { release: { source: root, mcp: { remote: { connection: "team" } } } } })
    const agentDriver = normalizeAgentDriver({ driver: claudeCodeDriver({ plugins: ["release"] }) } as never)
    await expect(capability.resolve!({ agentDriver } as never)).rejects.toMatchObject({ code: "AGENT_PLUGIN_DRIVER_UNSUPPORTED" })
  })

  it.each([
    { provider: "Claude Code", driver: claudeCodeDriver({ plugins: ["release"] }), native: true },
    { provider: "Codex", driver: codexDriver({ isolated: true, plugins: ["release"] }), native: false },
  ].flatMap(entry => [true, false].map(child => ({ ...entry, child }))))("resolves plugin Skills and hooks for $provider (child $child)", async ({ driver, native, child }) => {
    const name = `claude-plugins-${crypto.randomUUID()}`
    const definition = defineWorkspace({ store: { driver: "memory" }, sources: {} })
    registerWorkspace(name, definition)
    const context = createAgentInvocationContextStore()
    const host = { agentIdentity: createAgentEnvIdentity({ name: "agent" }), capabilities: {}, memo: vi.fn(), runtime: "unknown" as const, runtimeConfig: {}, waitUntil: vi.fn() }
    const capability = agentPlugins({ dataDir: join(scratch, "capability"), plugins: { release: native ? root : { source: root, components: { mcp: false } } } })
    const resolve = () => resolveAgentCapabilities({ capabilities: [capability] }, host, {}, useWorkspaceFacade(name, { mode: "write" }) as never, "write", {
      context,
      driver: normalizeAgentDriver({ driver } as never),
      driverKind: "provider",
      invocationKind: "run",
      workspaceDefinition: { ...definition, name },
    })
    const resolved = await (child ? runInAgentInvocationScope({ agentName: "parent", trace: async () => {} }, resolve) : resolve())
    try {
      const events = Object.keys(getLoadedPlugins(context)[0]!.hooks!.hooks)
      expect(events).toContain("UserPromptSubmit")
      expect(events).toContain("PreToolUse")
      expect(events.includes("SessionStart")).toBe(!child)
      expect(events.includes("Stop")).toBe(!child)
      expect(getLoadedPlugins(context)).toEqual([expect.objectContaining({ key: "release", native })])
      if (native) {
        await stageClaudePlugins(getLoadedPlugins(context), join(scratch, child ? "resolved-child" : "resolved"))
        expect(getPluginReports(resolved.input)).toContainEqual(expect.objectContaining({ code: "mcp.server-invalid", plugin: "release" }))
      }
      await expect(resolved.workspace!.fs.exists(".agents/skills/ship/SKILL.md")).resolves.toBe(!native)
      expect(Object.keys(resolved.tools ?? {}).filter(tool => tool.startsWith("plugin_"))).toEqual([])
    }
    finally {
      await resolved.close()
    }
  })
})

import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import { tar } from "@vite-hub/internal/tar"
import { custom, defineWorkspace, file, github, mcpResources } from "@vite-hub/workspace"
import { useWorkspaceFacade } from "@vite-hub/workspace/internal/workspace"
import { registerWorkspace } from "@vite-hub/workspace/test"
import { createEmulator } from "emulate"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { agentPlugins, getPluginReports, pluginArchive } from "../src/capabilities.ts"
import { resolveAgentCapabilities } from "../src/capability-runtime.ts"
import { defineAgent, defineCapability, runAgent } from "../src/index.ts"
import { getAgentTelemetryConfiguration, setAgentTelemetryConfiguration } from "../src/internal/agent-telemetry.ts"
import { createAgentEnvIdentity } from "../src/internal/env-identity.ts"
import { getLoadedPlugins, loadPlugin } from "../src/internal/plugin-loader.ts"
import { pluginRemoteFetch } from "../src/internal/plugin-mcp.ts"
import { ensurePluginData, openPluginSource, resolvePluginSource } from "../src/internal/plugin-source.ts"
import { createAgentInvocationContextStore } from "../src/invocation-context.ts"

import type { AiSeedConfig } from "@emulators/ai"
import type { Emulator } from "emulate"
import type { AgentPluginSource, PluginComponentSwitches } from "../src/capabilities.ts"
import type { AddressInfo } from "node:net"

const fixtures = join(import.meta.dirname, "../../../test/fixtures/agent-plugins")
const conformance = (name: string) => join(fixtures, "conformance/plugins", name)
const example = join(fixtures, "example")
const schema = (kind: string) => `https://agent-plugins.org/schemas/1.1.0/${kind}.schema.json`
const mcpDocument = JSON.stringify({ $schema: schema("mcp"), mcpServers: { files: { type: "stdio", command: "node" } } })
const hooksDocument = JSON.stringify({ $schema: schema("hooks"), hooks: { SessionStart: [{ command: "node" }] } })
const skillMarkdown = (name: string, body = "Body.") => `---\nname: ${name}\ndescription: The ${name} skill.\n---\n${body}\n`

let scratch: string
let served: Record<string, Uint8Array> = {}
const server = createServer((request, response) => {
  const body = served[request.url ?? ""]
  response.writeHead(body ? 200 : 404).end(body)
})
let origin: string

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "vitehub-agent-plugins-"))
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise(resolve => server.close(resolve))
  await rm(scratch, { force: true, recursive: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  served = {}
})

async function load(source: AgentPluginSource, options: { components?: PluginComponentSwitches, dataDir?: string } = {}) {
  const opened = await openPluginSource({ agent: "agent", dataDir: options.dataDir ?? join(scratch, "data"), key: "plugin", source: resolvePluginSource("plugin", source) })
  return await loadPlugin({ ...opened, components: options.components, key: "plugin" })
}

async function pluginDirectory(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(scratch, "plugin-"))
  for (const [path, content] of Object.entries({ "plugin.json": JSON.stringify({ $schema: schema("plugin"), name: "local", version: "1.0.0" }), ...files })) {
    await mkdir(join(root, path, ".."), { recursive: true })
    await writeFile(join(root, path), content)
  }
  return root
}

function serveArchive(directory: string, path = "/plugin.tar.gz") {
  const bytes = execFileSync("tar", ["-czf", "-", "-C", join(directory, ".."), basename(directory)])
  served[path] = bytes
  const digest = createHash("sha256").update(bytes)
  return { digest: digest.copy().digest("hex"), integrity: `sha256-${digest.digest("base64")}`, url: `${origin}${path}` }
}

const names = (plugin: { skills: Array<{ name: string }> }) => plugin.skills.map(skill => skill.name)
const codes = (plugin: { reports: Array<{ code: string }> }) => plugin.reports.map(report => report.code)

describe("the vendored Agent Plugins fixtures", () => {
  it("skills.discovery.immediate-children: loads the immediate child Skills and not the nested one", async () => {
    const plugin = await load(conformance("agent-plugins-conformance-core"))
    expect(names(plugin)).toEqual(["conformance-alpha", "conformance-beta"])
    expect(plugin.skills[0]!.files.map(file => file.path)).toContain("references/conformance-nested/SKILL.md")
    expect(plugin).toMatchObject({ manifest: { name: "agent-plugins-conformance-core", version: "0.1.0" }, specVersion: "1.0.0" })
    expect(Object.keys(plugin.mcp!.servers).length).toBeGreaterThan(0)
  })

  it("skills.recovery.valid-skill-available: keeps the valid Skill and the valid server, and reports the rest", async () => {
    const plugin = await load(conformance("agent-plugins-conformance-recovery"))
    expect(names(plugin)).toEqual(["conformance-recovery-valid"])
    expect(plugin.reports).toContainEqual(expect.objectContaining({ code: "skills.skill-invalid", path: ["skills", "conformance-recovery-invalid"] }))
    expect(codes(plugin)).toEqual(expect.arrayContaining(["manifest.unknown-field", "mcp.server-invalid"]))
    expect(Object.keys(plugin.mcp!.servers)).toContain("recovery-valid")
  })

  it("skills.recovery.invalid-mcp-document: keeps the Skill when mcp.json is malformed", async () => {
    const plugin = await load(conformance("agent-plugins-conformance-invalid-mcp"))
    expect(names(plugin)).toEqual(["conformance-invalid-mcp-valid"])
    expect(plugin.mcp).toBeUndefined()
    expect(codes(plugin)).toContain("mcp.json-invalid")
  })

  it("loads the conformance plugin and the example without a report", async () => {
    await expect(load(conformance("agent-plugins-conformance"))).resolves.toMatchObject({ reports: [], skills: [{ name: "run-conformance" }], specVersion: "1.0.0" })
    await expect(load(example)).resolves.toMatchObject({ hooks: undefined, manifest: { name: "agent-plugins-example" }, mcp: undefined, reports: [], skills: [{ name: "migrate-agent-plugin" }], specVersion: "1.1.0" })
  })
})

describe("filesystem containment", () => {
  it("isolates link loops in components and Skill paths", async () => {
    const root = await pluginDirectory({ "skills/one/SKILL.md": skillMarkdown("one") })
    for (const path of ["mcp.json", "skills/broken", "skills/one/loop"]) {
      await symlink(basename(path), join(root, path))
    }
    const plugin = await load(root)
    expect(names(plugin)).toEqual(["one"])
    expect(plugin.reports.map(report => report.path)).toEqual([["skills", "broken"], ["skills", "one"], ["mcp.json"]])
    await rm(join(root, "plugin.json"))
    await symlink("plugin.json", join(root, "plugin.json"))
    await expect(load(root)).rejects.toMatchObject({ code: "AGENT_PLUGIN_MANIFEST_INVALID" })
  })

  it("keeps both Skill directory aliases and original paths while stopping ancestor cycles", async () => {
    const root = await pluginDirectory({ "skills/one/SKILL.md": skillMarkdown("one"), "skills/one/references/guide.md": "Guide" })
    await symlink("references", join(root, "skills/one/assets"))
    await symlink("..", join(root, "skills/one/references/back"))
    const plugin = await load(root)
    expect(plugin.skills[0]!.files.map(file => file.path)).toEqual(["SKILL.md", "assets/guide.md", "references/guide.md"])
  })

  it("rejects the plugin when plugin.json resolves outside the root", async () => {
    const outside = await pluginDirectory({})
    const root = await mkdtemp(join(scratch, "plugin-"))
    await symlink(join(outside, "plugin.json"), join(root, "plugin.json"))
    await expect(load(root)).rejects.toMatchObject({ code: "AGENT_PLUGIN_PATH_ESCAPES_ROOT" })
  })

  it("leaves out only the component whose fixed location resolves outside the root", async () => {
    const outside = await pluginDirectory({ "mcp.json": mcpDocument, "skills/outside/SKILL.md": skillMarkdown("outside") })
    const linkedSkills = await pluginDirectory({ "mcp.json": mcpDocument })
    await symlink(join(outside, "skills"), join(linkedSkills, "skills"))
    const skillsEscape = await load(linkedSkills)
    expect(skillsEscape.skills).toEqual([])
    expect(codes(skillsEscape)).toEqual(["skills.path-escapes-root"])
    expect(Object.keys(skillsEscape.mcp!.servers)).toEqual(["files"])

    const linkedMcp = await pluginDirectory({ "skills/inside/SKILL.md": skillMarkdown("inside") })
    await symlink(join(outside, "mcp.json"), join(linkedMcp, "mcp.json"))
    const mcpEscape = await load(linkedMcp)
    expect(names(mcpEscape)).toEqual(["inside"])
    expect(mcpEscape.mcp).toBeUndefined()
    expect(codes(mcpEscape)).toEqual(["mcp.path-escapes-root"])
  })

  it("skips only the Skill whose SKILL.md resolves outside the root, and leaves out an escaping Skill file", async () => {
    const outside = await pluginDirectory({ "secret.txt": "secret", "skills/linked/SKILL.md": skillMarkdown("linked") })
    const root = await pluginDirectory({ "skills/inside/SKILL.md": skillMarkdown("inside"), "skills/inside/notes.md": "Notes." })
    await mkdir(join(root, "skills/linked"))
    await symlink(join(outside, "skills/linked/SKILL.md"), join(root, "skills/linked/SKILL.md"))
    await symlink(join(outside, "secret.txt"), join(root, "skills/inside/secret.txt"))
    const plugin = await load(root)
    expect(plugin.skills).toMatchObject([{ files: [{ path: "SKILL.md" }, { path: "notes.md" }], name: "inside" }])
    expect(plugin.reports).toMatchObject([
      { code: "skills.path-escapes-root", path: ["skills", "inside"] },
      { code: "skills.path-escapes-root", path: ["skills", "linked"] },
    ])
  })

  it("disables a component whose fixed location has the wrong kind", async () => {
    const plugin = await load(await pluginDirectory({ "mcp.json/keep": "", "skills": "not a directory" }))
    expect(plugin).toMatchObject({ mcp: undefined, skills: [] })
    expect(codes(plugin)).toEqual(["skills.location-invalid", "mcp.location-invalid"])
  })
})

describe("plugin.json", () => {
  it.each([
    ["no manifest", undefined, "AGENT_PLUGIN_MANIFEST_INVALID"],
    ["malformed JSON", "{", "AGENT_PLUGIN_MANIFEST_INVALID"],
    ["no name", JSON.stringify({ $schema: schema("plugin") }), "AGENT_PLUGIN_MANIFEST_INVALID"],
    ["a later specification", JSON.stringify({ $schema: "https://agent-plugins.org/schemas/9.0.0/plugin.schema.json", name: "later" }), "AGENT_PLUGIN_VERSION_UNSUPPORTED"],
  ])("rejects a plugin with %s", async (_name, manifest, code) => {
    const root = await pluginDirectory({ "skills/inside/SKILL.md": skillMarkdown("inside") })
    if (manifest === undefined) await rm(join(root, "plugin.json"))
    else await writeFile(join(root, "plugin.json"), manifest)
    await expect(load(root)).rejects.toMatchObject({ code })
  })
})

describe("plugin sources", () => {
  it.skipIf(process.platform === "win32")("preserves executable Workspace commands when only the Git mode changes", async () => {
    const open = async (gitMode: string) => await openPluginSource({
      agent: "agent",
      dataDir: scratch,
      key: "command",
      source: {
        kind: "source",
        source: {
          getKeys: async () => ["bin/server"],
          getItem: async key => ({ key, content: "#!/bin/sh\necho ready\n", metadata: { gitMode } }),
        },
      },
    })
    const plain = await open("100644")
    const executable = await open("100755")
    expect(executable.root).not.toBe(plain.root)
    expect(execFileSync(join(executable.root, "bin/server"), { encoding: "utf8" })).toBe("ready\n")
  })

  it("rejects a remote source that is not pinned when the Agent is defined", () => {
    expect(() => agentPlugins({ plugins: { remote: pluginArchive({ url: `${origin}/plugin.tar.gz` }) } })).toThrow(expect.objectContaining({ code: "AGENT_PLUGIN_SOURCE_UNPINNED" }))
    expect(() => agentPlugins({ plugins: { remote: github({ repo: "acme/plugin", ref: "main" }) } })).toThrow(expect.objectContaining({ code: "AGENT_PLUGIN_SOURCE_UNPINNED" }))
    expect(() => agentPlugins({ plugins: { remote: mcpResources({ server: { transport: { url: "https://example.com/mcp" } } }) } })).toThrow(expect.objectContaining({ code: "AGENT_PLUGIN_SOURCE_UNPINNED" }))
    expect(() => agentPlugins({ plugins: { remote: { source: github({ repo: "acme/plugin", ref: "0123456789abcdef0123456789abcdef01234567" }) } } })).not.toThrow()
    expect(() => agentPlugins({ plugins: { "../up": example } })).toThrow(expect.objectContaining({ code: "AGENT_PLUGIN_SOURCE_INVALID" }))
  })

  it("rejects a Workspace Source that can change, and accepts one that reads local files", () => {
    const unpinned = [
      custom({ ...file("plugin.json"), getItem: async (key: string) => ({ content: "{}", key }) }),
      mcpResources({ server: { transport: { type: "http", url: "https://example.com/mcp" } } }),
      custom({ files: [{ content: "{}", path: "plugin.json" }] }),
      ...["remote", "file", "files", "glob", "github"].map(name => custom({
        fingerprint: { ref: "0123456789abcdef0123456789abcdef01234567" },
        getItem: async key => ({ content: "{}", key }),
        getKeys: async () => ["plugin.json"],
        name,
      })),
    ]
    for (const source of unpinned) expect(() => resolvePluginSource("plugin", { source })).toThrow(expect.objectContaining({ code: "AGENT_PLUGIN_SOURCE_UNPINNED" }))
    expect(resolvePluginSource("plugin", { source: file("plugin.json") })).toMatchObject({ kind: "source" })
  })

  it.each([
    ["an absolute path", ["/etc/passwd"]],
    ["a `..` path", ["../x"]],
    ["a path that leaves the wrapper", ["pkg/plugin.json", "pkg/../x"]],
  ])("rejects a pluginArchive() with %s", async (_name, paths) => {
    const encoder = new TextEncoder()
    const bytes = tar(paths.map(path => ({ bytes: encoder.encode("{}"), mode: 0o644, name: encoder.encode(path), path, prefix: new Uint8Array() })))
    const archive = new Uint8Array(await new Response(new Response(bytes).body!.pipeThrough(new CompressionStream("gzip"))).arrayBuffer())
    served["/unsafe.tar.gz"] = archive
    const integrity = `sha256-${createHash("sha256").update(archive).digest("base64")}`
    const dataDir = join(scratch, "archive-unsafe")
    await expect(load(pluginArchive({ integrity, url: `${origin}/unsafe.tar.gz` }), { dataDir })).rejects.toMatchObject({ code: "AGENT_PLUGIN_PATH_ESCAPES_ROOT" })
    expect(existsSync(join(dataDir, "plugins"))).toBe(false)
  })

  it.each(["", "a\0b", "/etc/passwd", "../x"])("rejects a Workspace Source item at %j", async (path) => {
    const source = custom({ getItem: async key => ({ content: "{}", key, path }), getKeys: async () => ["plugin.json"], name: "file" })
    await expect(openPluginSource({ agent: "agent", dataDir: join(scratch, "source-unsafe"), key: "plugin", source: { kind: "source", source } })).rejects.toMatchObject({ code: "AGENT_PLUGIN_PATH_ESCAPES_ROOT" })
  })

  it("loads a verified archive even when the previous cache has a wrapper directory", async () => {
    const archive = serveArchive(example)
    const dataDir = join(scratch, "archive-good")
    await mkdir(join(dataDir, "plugins/agent/plugin", `root-v2@${archive.digest}`), { recursive: true })
    const previous = join(dataDir, "plugins/agent/plugin", `root@${archive.digest}`, "package")
    await mkdir(previous, { recursive: true })
    await writeFile(join(previous, "plugin.json"), await readFile(join(example, "plugin.json")))
    const plugin = await load(pluginArchive(archive), { dataDir })
    expect(plugin.root).toBe(join(dataDir, "plugins/agent/plugin", `root-v3@${archive.digest}`))
    expect(plugin.data).toBe(join(dataDir, "plugins/agent/plugin/data"))
    expect(names(plugin)).toEqual(["migrate-agent-plugin"])
    expect(existsSync(plugin.data)).toBe(false)
  })

  it("keeps distinct Skill files whose archive paths share the first 100 bytes", async () => {
    const prefix = "references/" + "a".repeat(110)
    const directory = await pluginDirectory({
      "skills/sample/SKILL.md": skillMarkdown("sample"),
      [`skills/sample/${prefix}-one.md`]: "one",
      [`skills/sample/${prefix}-two.md`]: "two",
    })
    const plugin = await load(pluginArchive(serveArchive(directory)))
    expect(plugin.skills[0]?.files.map(file => file.path)).toEqual(["SKILL.md", `${prefix}-one.md`, `${prefix}-two.md`])
  })

  it("rejects a pluginArchive() whose integrity does not match, or that is not served", async () => {
    const archive = serveArchive(example)
    const other = `sha256-${createHash("sha256").update("other").digest("base64")}`
    const dataDir = join(scratch, "archive-bad")
    await expect(load(pluginArchive({ integrity: other, url: archive.url }), { dataDir })).rejects.toMatchObject({ code: "AGENT_PLUGIN_ARCHIVE_INTEGRITY_MISMATCH" })
    await expect(load(pluginArchive({ integrity: other, url: `${origin}/missing.tar.gz` }), { dataDir })).rejects.toMatchObject({ code: "AGENT_PLUGIN_ARCHIVE_UNAVAILABLE" })
    expect(existsSync(join(dataDir, "plugins"))).toBe(false)
  })

  it("keeps PLUGIN_DATA when the digest of the source changes", async () => {
    const dataDir = join(scratch, "data-survives")
    const first = await load(pluginArchive(serveArchive(await pluginDirectory({ "skills/one/SKILL.md": skillMarkdown("one") }), "/first.tar.gz")), { dataDir })
    await writeFile(join(await ensurePluginData(first), "state.json"), "{}")
    const second = await load(pluginArchive(serveArchive(await pluginDirectory({ "skills/two/SKILL.md": skillMarkdown("two") }), "/second.tar.gz")), { dataDir })
    expect(names(second)).toEqual(["two"])
    expect(second.root).not.toBe(first.root)
    expect(second.data).toBe(first.data)
    await expect(readFile(join(second.data, "state.json"), "utf8")).resolves.toBe("{}")
  })

  it("loads Skills on a host without a filesystem, and needs a process host for hooks", async () => {
    const withHooks = await pluginDirectory({ "hooks.json": hooksDocument, "skills/one/SKILL.md": skillMarkdown("one") })
    const archive = pluginArchive(serveArchive(withHooks))
    const dataDir = join(scratch, "workers")
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" })
    await expect(load(archive, { dataDir })).rejects.toMatchObject({ code: "AGENT_PLUGIN_HOOKS_HOST_UNSUPPORTED" })
    await expect(load(archive, { components: { hooks: false }, dataDir })).resolves.toMatchObject({ hooks: undefined, root: "/vitehub/plugins/plugin/root", skills: [{ name: "one" }] })
    await expect(load(withHooks, { dataDir })).rejects.toMatchObject({ code: "AGENT_PLUGIN_SOURCE_INVALID" })
    expect(existsSync(dataDir)).toBe(false)
  })
})

describe("component switches", () => {
  it("leaves out each component type that is switched off", async () => {
    const root = await pluginDirectory({
      "hooks.json": hooksDocument,
      "mcp.json": mcpDocument,
      "skills/one/SKILL.md": skillMarkdown("one"),
    })
    const all = await load(root)
    expect(all.reports).toEqual([])
    expect([names(all), Object.keys(all.mcp!.servers), Object.keys(all.hooks!.hooks)]).toEqual([["one"], ["files"], ["SessionStart"]])
    await expect(load(root, { components: { skills: false } })).resolves.toMatchObject({ hooks: all.hooks, mcp: all.mcp, skills: [] })
    await expect(load(root, { components: { mcp: false } })).resolves.toMatchObject({ hooks: all.hooks, mcp: undefined, skills: [{ name: "one" }] })
    await expect(load(root, { components: { hooks: false } })).resolves.toMatchObject({ hooks: undefined, mcp: all.mcp, skills: [{ name: "one" }] })
  })
})

describe("agentPlugins()", () => {
  it("installs the Skills in the Workspace, and records reports and inspection state", async () => {
    const capability = agentPlugins({ dataDir: join(scratch, "capability"), plugins: { recovery: conformance("agent-plugins-conformance-recovery"), example: { source: example } } })
    const name = `agent-plugins-${crypto.randomUUID()}`
    const definition = defineWorkspace({ store: { driver: "memory" }, sources: {} })
    registerWorkspace(name, definition)
    const context = createAgentInvocationContextStore()
    await setAgentTelemetryConfiguration(context, { capabilities: [{ id: "agent-plugins" }], driver: { kind: "run" }, runtime: { name: "unknown" } })
    const host = { agentIdentity: createAgentEnvIdentity({ name: "agent" }), capabilities: {}, memo: vi.fn(), runtime: "unknown" as const, runtimeConfig: {}, waitUntil: vi.fn() }
    const resolved = await resolveAgentCapabilities({ capabilities: [capability] }, host, {}, useWorkspaceFacade(name, { mode: "write" }) as never, "write", {
      context,
      driverKind: "provider",
      invocationKind: "run",
      workspaceDefinition: { ...definition, name },
    })
    try {
      await expect(resolved.workspace!.fs.readFile(".agents/skills/conformance-recovery-valid/SKILL.md")).resolves.toContain("APC_RECOVERY_VALID_V1")
      await expect(resolved.workspace!.fs.readFile(".agents/skills/migrate-agent-plugin/SKILL.md")).resolves.toContain("name: migrate-agent-plugin")
      await expect(resolved.workspace!.fs.exists(".agents/skills/conformance-recovery-invalid/SKILL.md")).resolves.toBe(false)
      expect(getLoadedPlugins(context).map(plugin => plugin.key)).toEqual(["recovery", "example"])
      const reports = getPluginReports(resolved.input)
      expect(reports).toContainEqual(expect.objectContaining({ code: "skills.skill-invalid", plugin: "recovery" }))
      expect(reports.every(report => report.plugin === "recovery")).toBe(true)
      expect(getAgentTelemetryConfiguration(context)?.value.capabilities?.find(item => item.id === "agent-plugins")?.inspection?.state).toMatchObject({
        plugins: [
          { name: "recovery", reports: expect.arrayContaining([expect.objectContaining({ code: "skills.skill-invalid" })]), skillCount: 1, skills: "conformance-recovery-valid" },
          { mcpServers: 0, name: "example", plugin: expect.stringContaining("agent-plugins-example@"), reports: [], skills: "migrate-agent-plugin", specVersion: "1.1.0" },
        ],
      })
    }
    finally {
      await resolved.close()
    }
  })
})

describe("an Agent run with the emulated model", () => {
  const rules: NonNullable<AiSeedConfig["rules"]> = [
    { id: "read", match: { textContains: "Which marker", hasToolResult: false }, reply: [{ type: "tool_call", name: "read_skill", arguments: {} }] },
    { id: "answer", match: { textContains: "Which marker", hasToolResult: true }, reply: [{ type: "text", text: "The marker is in the skill." }] },
  ]
  let emulator: Emulator

  beforeAll(async () => {
    emulator = await createEmulator({ service: "ai", port: 0, seed: { ai: { strict: true, rules } } })
  })

  afterAll(async () => {
    await emulator?.close()
  })

  it("sees the Skill of the plugin", async () => {
    vi.stubEnv("VITEHUB_MODELS", "emulate")
    vi.stubEnv("VITEHUB_EMULATE_URL", emulator.url)
    const readSkill = defineCapability({
      id: "read-skill",
      tools: context => ({
        read_skill: { description: "Read the alpha skill.", execute: async () => await context.workspace.fs.readFile(".agents/skills/conformance-alpha/SKILL.md"), inputSchema: z.object({}) },
      }),
    })
    const agent = defineAgent({
      name: "plugin-reader",
      capabilities: [agentPlugins({ dataDir: join(scratch, "run"), plugins: { core: { components: { mcp: false }, source: conformance("agent-plugins-conformance-core") } } }), readSkill],
      driver: { instructions: "Answer briefly.", model: "openai/gpt-5.1" },
      runtime: false,
      workspace: { store: { driver: "memory" }, sources: {} },
    })
    const [error, result] = await runAgent(agent, { prompt: "Which marker does the alpha skill have?" })
    expect(error).toBeUndefined()
    expect(result?.text).toBe("The marker is in the skill.")
    expect(JSON.stringify(await (await fetch(`${emulator.url}/_ai/calls`)).json())).toContain("APC_ALPHA_V1")
  })
})

it("bounds MCP session termination independently of cancelled discovery", async () => {
  const url = "https://example.com/mcp"
  const timeout = new AbortController()
  const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal)
  try {
    const send = pluginRemoteFetch(url, {}, async (_input, init) => {
      expect(init?.signal?.aborted).toBe(false)
      timeout.abort()
      expect(init?.signal?.aborted).toBe(true)
      return new Response(null, { status: 204 })
    }, AbortSignal.abort())
    await send(url, { method: "DELETE" })
    expect(timer).toHaveBeenCalledWith(5000)
  }
  finally {
    timer.mockRestore()
  }
})

import { mkdir, readFile, stat, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { tarEntry, tarGzip } from "@vite-hub/internal/tar"
import { describe, expect, it } from "vitest"

import { definePlugin, pluginArchive, pluginFiles, servePlugin } from "../../vite-hub/src/agent-plugins.ts"
import { defineSkills } from "../../vite-hub/src/skills.ts"
import { emitPlugin } from "../src/setup/plugin.ts"
import { createProject, runSetup } from "./setup-helpers.ts"

import type { PluginValidation } from "../src/setup/plugin.ts"

const png = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0])

const plugin = definePlugin({
  name: "release-tools",
  version: "1.2.0",
  skills: defineSkills({ "release/SKILL.md": "---\nname: release\ndescription: Ship a release.\n---\n" }),
  mcp: {},
  hooks: { PreToolUse: [{ command: "./hooks/check" }] },
  icon: png,
  files: { "hooks/check": "#!/bin/sh\n" },
})

function serve(rewrite?: (response: Response) => Response): typeof fetch {
  return async (input) => {
    const response = await servePlugin(new Request(input instanceof Request ? input.url : String(input)), plugin) ?? new Response(null, { status: 404 })
    return rewrite ? rewrite(response) : response
  }
}

async function writePackage(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true })
    await writeFile(join(root, path), content)
  }
}

describe("vitehub plugin emit", () => {
  it("writes the package that the app serves, and the package validates", async () => {
    const cwd = await createProject()
    const emit = await runSetup<PluginValidation & { out: string }>(["plugin", "emit", "--from", "https://app.example.com", "--out", "plugin", "--json"], cwd, {}, { fetch: serve() })

    expect(emit.exitCode, emit.stdout).toBe(0)
    expect(emit.json).toMatchObject({ executables: ["hooks/check"], hooks: ["PreToolUse"], mcpServers: ["release-tools"], name: "release-tools", out: join(cwd, "plugin"), reports: [], skills: ["release"], specVersion: "1.1.0", valid: true, version: "1.2.0" })
    expect(JSON.parse(await readFile(join(cwd, "plugin/mcp.json"), "utf8")).mcpServers["release-tools"].url).toBe("https://app.example.com/mcp")
    expect((await stat(join(cwd, "plugin/hooks/check"))).mode & 0o777).toBe(0o755)
    expect((await stat(join(cwd, "plugin/plugin.json"))).mode & 0o777).toBe(0o644)

    const validate = await runSetup(["plugin", "validate", "plugin"], cwd)
    expect(validate.exitCode, validate.stdout).toBe(0)
    expect(validate.stdout).toContain("release-tools 1.2.0 (Agent Plugins 1.1.0)\nskills: release\nMCP servers: release-tools\nhooks: PreToolUse\nThe package is valid.\n")
  })

  it("keeps helper scripts executable when emitting an archive", async () => {
    const cwd = await createProject()
    const encoder = new TextEncoder()
    const archive = await tarGzip([
      tarEntry("plugin.json", encoder.encode(JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json", name: "tools" })))!,
      tarEntry("bin/helper", encoder.encode("#!/bin/sh"), 0o755)!,
    ])
    const emit = await runSetup(["plugin", "emit", "--from", "https://app.example.com/tools.tar.gz", "--out", "plugin"], cwd, {}, { fetch: async () => new Response(archive) })

    expect(emit.exitCode, emit.stdout).toBe(0)
    expect((await stat(join(cwd, "plugin/bin/helper"))).mode & 0o7777).toBe(0o755)
  })

  it("refuses an archive that does not match the digest of index.json", async () => {
    const cwd = await createProject()
    const tampered = serve(response => response.headers.get("content-type") === "application/gzip" ? new Response(new Uint8Array([1, 2, 3])) : response)
    const emit = await runSetup<{ error: { code: string } }>(["plugin", "emit", "--from", "https://app.example.com", "--out", "plugin", "--json"], cwd, {}, { fetch: tampered })

    expect(emit.exitCode).toBe(1)
    expect(emit.json.error.code).toBe("CLI_PLUGIN_SOURCE_UNAVAILABLE")
  })

  it("rejects unsafe paths before writing any file", async () => {
    const cwd = await createProject()
    const manifest = new TextEncoder().encode(JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json", name: "tools" }))
    const result = await emitPlugin({ "plugin.json": manifest, "../outside": manifest }, join(cwd, "plugin"))
    const conflict = await emitPlugin({ "plugin.json": manifest, "bin": manifest, "bin/check": manifest }, join(cwd, "plugin"))
    expect(conflict.reports).toContainEqual(expect.objectContaining({ code: "package.path-conflict" }))

    expect(result.reports).toContainEqual(expect.objectContaining({ code: "package.path-escapes-root" }))
    await expect(stat(join(cwd, "plugin"))).rejects.toMatchObject({ code: "ENOENT" })
    await expect(stat(join(cwd, "outside"))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("does not write into a directory that has files", async () => {
    const cwd = await createProject({ "plugin/keep.txt": "" })
    const emit = await runSetup<{ error: { code: string } }>(["plugin", "emit", "--from", "https://app.example.com", "--out", "plugin", "--json"], cwd, {}, { fetch: serve() })

    expect(emit.json.error.code).toBe("CLI_PLUGIN_OUT_NOT_EMPTY")
  })

  it.each(["../../pwned", "/tmp/pwned", "a/../../pwned", "", "a\0b", "..\\pwned", "./plugin.json"])("writes nothing for the package path %j", async (path) => {
    const cwd = await createProject()
    const files = { ...pluginFiles(plugin, { origin: "https://app.example.com" }), [path]: new Uint8Array([1]) }
    const validation = await emitPlugin(files, join(cwd, "a/b/out"))

    expect(validation.valid).toBe(false)
    expect(validation.reports).toContainEqual(expect.objectContaining({ code: "package.path-escapes-root", file: path }))
    await expect(stat(join(cwd, "a"))).rejects.toMatchObject({ code: "ENOENT" })
  })
})

describe("vitehub plugin validate", () => {
  it.each(["metadata: { version: 1 }", "compatibility: 1", "allowed-tools: [Read]"])("rejects invalid Skill fields such as %s", async (field) => {
    const cwd = await createProject()
    await writePackage(cwd, {
      "plugin.json": JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json", name: "tools" }),
      "skills/check/SKILL.md": `---\nname: check\ndescription: Check files.\n${field}\n---\n`,
    })
    const run = await runSetup<PluginValidation>(["plugin", "validate", ".", "--json"], cwd)
    expect(run.exitCode).toBe(1)
    expect(run.json.reports).toContainEqual(expect.objectContaining({ code: "skills.skill-invalid" }))
  })

  it("normalizes relative hook commands before looking up executables", async () => {
    const cwd = await createProject()
    const files = {
      "plugin.json": JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json", name: "tools" }),
      "hooks.json": JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.1.0/hooks.schema.json", hooks: { Stop: [{ command: "./bin/./stop" }] } }),
      "bin/stop": "#!/bin/sh",
    }
    await writePackage(cwd, files)
    const archive = await tarGzip(Object.entries(files).map(([path, text]) => tarEntry(path, new TextEncoder().encode(text))!))
    await writeFile(join(cwd, "tools.tar.gz"), archive)
    for (const source of [".", "tools.tar.gz"]) {
      const run = await runSetup<PluginValidation>(["plugin", "validate", source, "--json"], cwd)
      expect(run.json.executables).toEqual(["bin/stop"])
      expect(run.exitCode).toBe(1)
      expect(run.json.reports).toContainEqual(expect.objectContaining({ code: "hooks.command-not-executable" }))
      const emit = await runSetup<PluginValidation>(["plugin", "emit", "--from", source, "--out", "out", "--json"], cwd)
      expect(emit.exitCode).toBe(1)
      expect(emit.json.reports).toContainEqual(expect.objectContaining({ code: "hooks.command-not-executable" }))
      await expect(stat(join(cwd, "out"))).rejects.toMatchObject({ code: "ENOENT" })
    }
  })

  it("reads a .tar.gz", async () => {
    const cwd = await createProject()
    await writeFile(join(cwd, "release-tools.tar.gz"), await pluginArchive(plugin, { origin: "https://app.example.com" }))
    const run = await runSetup<PluginValidation>(["plugin", "validate", "release-tools.tar.gz", "--json"], cwd)

    expect(run.exitCode).toBe(0)
    expect(run.json).toMatchObject({ name: "release-tools", valid: true })
  })

  it("reports each problem of a package and exits with 1", async () => {
    const cwd = await createProject()
    await writePackage(join(cwd, "pkg"), {
      "plugin.json": JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json", name: "tools", hooks: "./hooks.json" }),
      "content/deploy/SKILL.md": "---\nname: ship\ndescription: Deploy.\n---\n",
      "hooks.json": JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.1.0/hooks.schema.json", hooks: { Stop: [{ command: "./bin/stop" }] } }),
      "assets/icon.png": "not a png",
      "assets/banner.png": "",
    })
    await mkdir(join(cwd, "pkg/mcp.json"))
    await symlink("content", join(cwd, "pkg/skills"))
    await symlink("/etc", join(cwd, "pkg/outside"))
    const run = await runSetup<PluginValidation>(["plugin", "validate", "pkg", "--json"], cwd)

    expect(run.exitCode).toBe(1)
    expect(run.json.valid).toBe(false)
    expect(run.json.reports.map(report => `${report.file} ${report.code}`).sort()).toEqual([
      "assets/banner.png assets.path-unknown",
      "assets/icon.png assets.icon-not-png",
      "hooks.json hooks.command-missing",
      "mcp.json mcp.location-invalid",
      "outside package.path-escapes-root",
      "plugin.json manifest.unknown-field",
      "skills/deploy/SKILL.md skills.skill-invalid",
    ])
  })

  it("reads links inside the root and reports dangling links", async () => {
    const cwd = await createProject()
    await writePackage(join(cwd, "pkg"), { "plugin.json": JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json", name: "tools" }) })
    await symlink(join(cwd, "pkg"), join(cwd, "pkg/self"))
    await symlink(".", join(cwd, "pkg/hooks.json"))
    await symlink(join(cwd, "pkg/missing"), join(cwd, "pkg/dangling"))
    const run = await runSetup<PluginValidation>(["plugin", "validate", "pkg", "--json"], cwd)

    expect(run.json.reports.map(report => `${report.file} ${report.code}`)).toEqual(["dangling package.link-dangling", "hooks.json hooks.location-invalid"])
  })

  it("reports archive paths that leave the root", async () => {
    const cwd = await createProject()
    const manifest = new TextEncoder().encode(JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json", name: "tools" }))
    await writeFile(join(cwd, "pkg.tar.gz"), await tarGzip([tarEntry("plugin.json", manifest)!, { ...tarEntry("x", manifest)!, name: new TextEncoder().encode("/etc/passwd") }]))
    const run = await runSetup<PluginValidation>(["plugin", "validate", "pkg.tar.gz", "--json"], cwd)

    expect(run.json.reports.map(report => `${report.file} ${report.code}`)).toEqual(["/etc/passwd package.path-escapes-root"])
  })

  it("reports a missing plugin.json and a missing source", async () => {
    const cwd = await createProject({ "empty/README.md": "" })
    const empty = await runSetup(["plugin", "validate", "empty"], cwd)
    expect(empty.exitCode).toBe(1)
    expect(empty.stdout).toContain("plugin.json: The package has no plugin.json at its root. (manifest.missing)")

    const missing = await runSetup<{ error: { code: string } }>(["plugin", "validate", "nowhere", "--json"], cwd)
    expect(missing.json.error.code).toBe("CLI_PLUGIN_SOURCE_UNAVAILABLE")
  })

  it("rejects arguments that the action does not take", async () => {
    const cwd = await createProject()
    const run = await runSetup<{ error: { code: string } }>(["plugin", "validate", "--json"], cwd)
    expect(run.json.error.code).toBe("CLI_R0003")
  })
})

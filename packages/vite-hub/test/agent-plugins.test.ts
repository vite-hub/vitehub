import { createHash } from "node:crypto"

import { parsePluginManifest } from "@vite-hub/internal/agent-plugins"
import { Parser } from "tar"
import { describe, expect, it, vi } from "vitest"

import { officialSchemaAccepts } from "../../internal/test/agent-plugins/oracle.ts"
import { definePlugin, pluginArchive, pluginDigest, pluginFiles, servePlugin } from "../src/agent-plugins.ts"
import { defineSkills } from "../src/skills.ts"

const skills = defineSkills({
  "release/SKILL.md": "---\nname: release\ndescription: Ship a release.\n---\n\n# Release\n",
  "release/references/checklist.md": "# Checklist\n",
  "handoff/SKILL.md": "---\nname: handoff\ndescription: Hand work to the next agent.\n---\n",
})

const plugin = definePlugin({
  name: "release-tools",
  displayName: "Release tools",
  version: "1.2.0",
  description: "Ship releases of this app.",
  author: { name: "Example", url: "https://example.com" },
  homepage: "https://example.com/docs",
  repository: "https://github.com/example/release-tools",
  license: "MIT",
  keywords: ["release"],
  skills,
  files: { "LICENSE": "MIT License\n", "com.example.client/settings.json": "{}\n", "hooks/check": new Uint8Array([35, 33]) },
})

const decoder = new TextDecoder()
const get = (path: string, init?: RequestInit) => new Request(`https://app.example.com${path}`, init)
const sha256 = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`

async function readArchive(archive: Uint8Array): Promise<Record<string, Uint8Array>> {
  const entries: Record<string, Uint8Array> = {}
  await new Promise<void>((resolve, reject) => {
    const parser = new Parser({
      onReadEntry(entry) {
        const chunks: Buffer[] = []
        entry.on("data", (chunk: Buffer) => chunks.push(chunk))
        entry.on("end", () => { entries[entry.path] = new Uint8Array(Buffer.concat(chunks)) })
      },
    })
    parser.on("end", resolve)
    parser.on("error", reject)
    parser.end(Buffer.from(archive))
  })
  return entries
}

describe("pluginFiles", () => {
  it("emits a plugin.json that the official schema and the format core accept", () => {
    const manifest: unknown = JSON.parse(decoder.decode(pluginFiles(plugin)["plugin.json"]))
    expect(officialSchemaAccepts("plugin", "1.1.0", manifest)).toBe(true)
    const parsed = parsePluginManifest(manifest)
    expect(parsed.reports).toEqual([])
    expect(parsed.value?.manifest).toMatchObject({ name: "release-tools", displayName: "Release tools", keywords: ["release"] })
    expect(manifest).toEqual({
      $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
      name: "release-tools",
      displayName: "Release tools",
      version: "1.2.0",
      description: "Ship releases of this app.",
      author: { name: "Example", url: "https://example.com" },
      homepage: "https://example.com/docs",
      repository: "https://github.com/example/release-tools",
      license: "MIT",
      keywords: ["release"],
    })
  })

  it("lays out the package with plugin.json first, skills under skills/<name>/ and the files as they are", () => {
    const files = pluginFiles(plugin)
    expect(Object.keys(files)).toEqual([
      "plugin.json",
      "LICENSE",
      "com.example.client/settings.json",
      "hooks/check",
      "skills/handoff/SKILL.md",
      "skills/release/SKILL.md",
      "skills/release/references/checklist.md",
    ])
    expect(decoder.decode(files["skills/release/references/checklist.md"])).toBe("# Checklist\n")
    expect(files["hooks/check"]).toEqual(new Uint8Array([35, 33]))
  })

  it("emits a minimal manifest for a plugin with only a name", () => {
    expect(JSON.parse(decoder.decode(pluginFiles(definePlugin({ name: "a" }))["plugin.json"]))).toEqual({ $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json", name: "a" })
  })
})

describe("pluginArchive and pluginDigest", () => {
  it("isolates callers from changes to shared archive bytes", async () => {
    const first = pluginArchive(plugin, { origin: "https://one.example.com" })
    const second = pluginArchive(plugin, { origin: "https://two.example.com" })
    const expected = (await second).slice()
    const bytes = await first
    bytes.fill(0)
    expect(await second).toEqual(expected)
    expect(await pluginArchive(plugin)).toEqual(expected)
    expect(await pluginDigest(plugin)).toBe(sha256(expected))
  })

  it("snapshots nested manifest and command inputs before caching", () => {
    const keywords = ["tools"]
    const command = { command: "node", args: ["check.js"] }
    const demo = definePlugin({ name: "demo", keywords, hooks: { PreToolUse: [command] } })
    keywords.push("edited")
    command.command = "other"
    expect(demo.manifest.keywords).toEqual(["tools"])
    expect(Object.isFrozen(demo.manifest.keywords)).toBe(true)
    expect(demo.hooks.PreToolUse![0]).toMatchObject({ command: "node" })
    expect(Object.isFrozen(demo.hooks.PreToolUse![0])).toBe(true)
  })

  it("archives exactly the files of the package", async () => {
    const entries = await readArchive(await pluginArchive(plugin))
    expect(entries).toEqual(pluginFiles(plugin))
  })

  it("gives a stable digest of the archive bytes", async () => {
    const digest = await pluginDigest(plugin)
    expect(digest).toBe(sha256(await pluginArchive(plugin)))
    expect(await pluginDigest(plugin)).toBe(digest)
    expect(await pluginDigest(definePlugin({ name: "release-tools", version: "1.2.0", description: "Ship releases of this app.", displayName: "Release tools", author: { name: "Example", url: "https://example.com" }, homepage: "https://example.com/docs", repository: "https://github.com/example/release-tools", license: "MIT", keywords: ["release"], skills, files: { "LICENSE": "MIT License\n", "com.example.client/settings.json": "{}\n", "hooks/check": new Uint8Array([35, 33]) } }))).toBe(digest)
    expect(await pluginDigest(definePlugin({ name: "release-tools", version: "1.2.1" }))).not.toBe(digest)
  })

  it("drops a failed archive so a later request can retry", async () => {
    const plugin = definePlugin({ name: "retry", version: "1.0.0" })
    vi.stubGlobal("CompressionStream", class {
      constructor() {
        throw new TypeError("no gzip")
      }
    })
    const failed = pluginArchive(plugin, { origin: "https://failed.example.com" })
    vi.unstubAllGlobals()
    await expect(failed).rejects.toThrow("no gzip")
    await expect(pluginArchive(plugin, { origin: "https://failed.example.com" })).resolves.toBeInstanceOf(Uint8Array)
  })
})

describe("servePlugin", () => {
  it("isolates manifest bytes and updates the ETag when file bytes change", async () => {
    const demo = definePlugin({ name: "demo", files: { LICENSE: "A" } })
    pluginFiles(demo)["plugin.json"]!.fill(0)
    expect(JSON.parse(decoder.decode(pluginFiles(demo)["plugin.json"]))).toMatchObject({ name: "demo" })
    const path = "/.well-known/agent-plugin/demo/LICENSE"
    const first = await servePlugin(get(path), demo)
    const previous = await pluginDigest(demo)
    demo.files.LICENSE![0] = 66
    const second = await servePlugin(get(path), demo)
    expect(second?.headers.get("etag")).not.toBe(first?.headers.get("etag"))
    expect(await second?.text()).toBe("B")
    const download = await servePlugin(get("/.well-known/agent-plugin/demo.tar.gz"), demo)
    const bytes = new Uint8Array(await download!.arrayBuffer())
    expect(await readArchive(bytes)).toEqual(pluginFiles(demo))
    expect(await pluginDigest(demo)).not.toBe(previous)
    const index = await servePlugin(get("/.well-known/agent-plugin/index.json"), demo)
    expect(await index!.json()).toMatchObject({ digest: sha256(bytes) })
  })

  it("serves prototype names only when the package includes them", async () => {
    const path = "/.well-known/agent-plugin/demo/constructor"
    expect((await servePlugin(get(path), definePlugin({ name: "demo" })))?.status).toBe(404)
    const packaged = definePlugin({ name: "demo", files: { constructor: "included" } })
    expect(await (await servePlugin(get(path), packaged))?.text()).toBe("included")
  })

  it("serves index.json with the name, version and digest", async () => {
    const response = await servePlugin(get("/.well-known/agent-plugin/index.json"), plugin)
    expect(response?.status).toBe(200)
    expect(response?.headers.get("content-type")).toBe("application/json")
    expect(await response?.json()).toEqual({ name: "release-tools", version: "1.2.0", digest: await pluginDigest(plugin, { origin: "https://app.example.com" }) })
  })

  it("serves the archive and each file of the package", async () => {
    const archive = await servePlugin(get("/.well-known/agent-plugin/release-tools.tar.gz"), plugin)
    expect(archive?.headers.get("content-type")).toBe("application/gzip")
    const bytes = new Uint8Array(await archive!.arrayBuffer())
    expect(sha256(bytes)).toBe(await pluginDigest(plugin, { origin: "https://app.example.com" }))
    expect(await readArchive(bytes)).toEqual(pluginFiles(plugin, { origin: "https://app.example.com" }))

    for (const [path, content] of Object.entries(pluginFiles(plugin))) {
      const response = await servePlugin(get(`/.well-known/agent-plugin/release-tools/${path}`), plugin)
      expect(response?.status, path).toBe(200)
      expect(new Uint8Array(await response!.arrayBuffer()), path).toEqual(content)
    }
    const manifest = await servePlugin(get("/.well-known/agent-plugin/release-tools/plugin.json"), plugin)
    expect(manifest?.headers.get("content-type")).toBe("application/json")
    expect(manifest?.headers.get("x-content-type-options")).toBe("nosniff")
    expect((await servePlugin(get("/.well-known/agent-plugin/release-tools/hooks/check"), plugin))?.headers.get("content-type")).toBe("application/octet-stream")
  })

  it("answers HEAD, conditional requests, unknown paths and other methods", async () => {
    const head = await servePlugin(get("/.well-known/agent-plugin/release-tools/LICENSE", { method: "HEAD" }), plugin)
    expect(head?.status).toBe(200)
    expect(await head?.text()).toBe("")
    const etag = head!.headers.get("etag")!
    expect((await servePlugin(get("/.well-known/agent-plugin/release-tools/LICENSE", { headers: { "if-none-match": etag } }), plugin))?.status).toBe(304)
    for (const path of ["/.well-known/agent-plugin/release-tools/missing", "/.well-known/agent-plugin/other.tar.gz", "/.well-known/agent-plugin/other/plugin.json", "/.well-known/agent-plugin/%E0", "/.well-known/agent-plugin/release-tools/toString", "/.well-known/agent-plugin/release-tools/__proto__", "/.well-known/agent-plugin/release-tools/constructor"]) {
      expect((await servePlugin(get(path), plugin))?.status, path).toBe(404)
    }
    expect((await servePlugin(get("/.well-known/agent-plugin/index.json", { method: "POST" }), plugin))?.status).toBe(405)
    expect(await servePlugin(get("/.well-known/agent-skills/index.json"), plugin)).toBeUndefined()
  })

  it("serves below a base path", async () => {
    expect((await servePlugin(get("/docs/.well-known/agent-plugin/index.json"), plugin, { base: "/docs/" }))?.status).toBe(200)
    expect(await servePlugin(get("/.well-known/agent-plugin/index.json"), plugin, { base: "/docs" })).toBeUndefined()
  })
})

describe("definePlugin", () => {
  it.each(["", "Release", "-release", "release-", "re--lease", "re..lease", "a".repeat(65), "re/lease"])("rejects the name %j", (name) => {
    expect(() => definePlugin({ name })).toThrow(expect.objectContaining({ code: "PLUGIN_NAME_INVALID" }))
  })

  it("rejects a manifest field of the wrong type", () => {
    // @ts-expect-error A JavaScript caller can pass an author field that the manifest does not allow.
    expect(() => definePlugin({ name: "a", author: { name: "A", twitter: "@a" } })).toThrow(expect.objectContaining({ code: "PLUGIN_MANIFEST_INVALID" }))
    // @ts-expect-error A JavaScript caller can pass a keyword that is not a string.
    expect(() => definePlugin({ name: "a", keywords: [1] })).toThrow(expect.objectContaining({ code: "PLUGIN_MANIFEST_INVALID" }))
  })

  it("rejects two skills with one name", () => {
    expect(() => definePlugin({ name: "a", skills: [...skills, skills[0]!] })).toThrow(expect.objectContaining({ code: "PLUGIN_SKILL_DUPLICATE" }))
  })

  it.each([
    "../escape",
    "/etc/passwd",
    "a//b",
    "./a",
    "a\\b",
    `${"d".repeat(156)}/${"f".repeat(101)}`,
    "plugin.json",
    "mcp.json",
    "hooks.json",
    "skills/extra/SKILL.md",
    "skills",
    "assets/icon.png",
  ])("rejects the file path %j", (path) => {
    expect(() => definePlugin({ name: "a", files: { [path]: "x" } })).toThrow(expect.objectContaining({ code: "PLUGIN_FILE_PATH_INVALID" }))
  })
})

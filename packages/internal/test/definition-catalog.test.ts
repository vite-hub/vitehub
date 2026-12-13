import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { afterEach, describe, expect, it } from "vitest"

import {
  createRuntimeRegistryContents,
  createSuffixDefinitionSource,
  discoverDaemons,
  discoverDefinitions,
  findDefinitionActivations,
  listSourceFiles,
  mergeDefinitions,
  normalizePathDefinitionName,
  normalizeSuffixDefinitionName,
  registerDefinition,
  sanitizeDefinitionFilename,
  writeFileIfChanged,
  writeFileIfChangedSync,
  writeRuntimeRegistryFile,
  writeRuntimeRegistryFiles,
} from "../src/definition-catalog.ts"
import { featureDiscovery } from "../src/features.ts"

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

async function createTempDir(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

describe("listSourceFiles", () => {
  it("returns source files sorted, skipping .d.ts, test and spec files, and ignored dirs", async () => {
    const root = await createTempDir("vitehub-internal-list-")
    await mkdir(join(root, "node_modules"), { recursive: true })
    await mkdir(join(root, "nested"), { recursive: true })
    await writeFile(join(root, "b.ts"), "", "utf8")
    await writeFile(join(root, "a.ts"), "", "utf8")
    await writeFile(join(root, "types.d.ts"), "", "utf8")
    await writeFile(join(root, "a.test.ts"), "", "utf8")
    await writeFile(join(root, "nested", "c.mjs"), "", "utf8")
    await writeFile(join(root, "nested", "c.spec.mjs"), "", "utf8")
    await writeFile(join(root, "node_modules", "ignored.ts"), "", "utf8")

    const files = listSourceFiles(root).map(file => file.replace(`${root}/`, ""))
    expect(files).toEqual(["a.ts", "b.ts", "nested/c.mjs"])
  })

  it("does not discover definitions from nested Git worktrees", async () => {
    const root = await createTempDir("vitehub-internal-list-worktrees-")
    const nestedWorktree = join(root, "unrelated-worktree")
    await mkdir(nestedWorktree, { recursive: true })
    await writeFile(join(root, "root.ts"), "", "utf8")
    await writeFile(join(nestedWorktree, ".git"), "gitdir: /tmp/unrelated.git\n", "utf8")
    await writeFile(join(nestedWorktree, "nested.ts"), "", "utf8")

    const files = listSourceFiles(root).map(file => file.replace(`${root}/`, ""))
    expect(files).toEqual(["root.ts"])
  })

  it("returns empty when root does not exist", () => {
    expect(listSourceFiles(join(tmpdir(), "vitehub-internal-missing-dir"))).toEqual([])
  })
})

describe("suffix definition discovery", () => {
  it("resets global patterns between files", async () => {
    const root = await createTempDir("vitehub-internal-suffix-")
    await writeFile(join(root, "a.job.ts"), "", "utf8")
    await writeFile(join(root, "b.job.ts"), "", "utf8")

    const definitions = discoverDefinitions("job", [createSuffixDefinitionSource(
      "test",
      [root],
      /\.job\.ts$/g,
      (scanRoot, file) => normalizeSuffixDefinitionName(scanRoot, file, /\.job\.ts$/),
    )])

    expect(definitions.map(definition => definition.name)).toEqual(["a", "b"])
  })
})

describe("normalizePathDefinitionName", () => {
  it("strips extension and /index suffix", () => {
    expect(normalizePathDefinitionName("/root", "/root/billing/index.ts")).toBe("billing")
    expect(normalizePathDefinitionName("/root", "/root/emails/welcome.ts")).toBe("emails/welcome")
  })

  it("handles .mjs and .cts extensions", () => {
    expect(normalizePathDefinitionName("/root", "/root/a.mjs")).toBe("a")
    expect(normalizePathDefinitionName("/root", "/root/a.cts")).toBe("a")
  })
})

describe("registerDefinition", () => {
  it("throws on duplicate name with both handler paths", () => {
    const map = new Map<string, { handler: string, name: string }>()
    registerDefinition(map, { handler: "/a/welcome.ts", name: "welcome" }, "queue")
    expect(() => registerDefinition(map, { handler: "/b/welcome.ts", name: "welcome" }, "queue"))
      .toThrow(/Duplicate queue name "welcome":[\s\S]*\/a\/welcome\.ts[\s\S]*\/b\/welcome\.ts/)
  })
})

describe("mergeDefinitions", () => {
  it("deduplicates same-handler definitions across sources", () => {
    const shared = { handler: "/a/welcome.ts", name: "welcome" }
    expect(mergeDefinitions("queue", [shared], [shared])).toEqual([shared])
  })

  it("throws on same name with different handlers", () => {
    expect(() => mergeDefinitions(
      "queue",
      [{ handler: "/a/welcome.ts", name: "welcome", source: "vite" }],
      [{ handler: "/b/welcome.ts", name: "welcome", source: "server" }],
    )).toThrow(/Duplicate queue name "welcome" from multiple discovery sources/)
  })

  it("skips undefined sources and sorts by name", () => {
    expect(mergeDefinitions(
      "queue",
      undefined,
      [{ handler: "/b.ts", name: "b" }],
      [{ handler: "/a.ts", name: "a" }],
    ).map(d => d.name)).toEqual(["a", "b"])
  })
})

describe("createRuntimeRegistryContents", () => {
  it.each(["queue", "realtime", "sandbox", "schedule", "__proto__", "constructor"])("renders and executes the %s owner registry", async (owner) => {
    const root = await createTempDir(`vitehub-internal-${owner}-registry-`)
    const registryFile = join(root, ".vitehub", owner, "registry.mjs")
    const handler = join(root, "definitions", `${owner}.mjs`)
    await mkdir(join(root, "definitions"), { recursive: true })
    await writeFile(handler, `export default ${JSON.stringify(owner)}\n`, "utf8")
    const contents = createRuntimeRegistryContents(registryFile, [{
      handler,
      name: owner,
    }])

    await mkdir(join(root, ".vitehub", owner), { recursive: true })
    await writeFile(registryFile, contents, "utf8")
    const generated = await import(`${pathToFileURL(registryFile).href}?owner=${owner}`)
    const registry = generated.default as Record<string, () => Promise<{ default: string }>>
    expect(Object.hasOwn(registry, owner)).toBe(true)
    await expect(registry[owner]!()).resolves.toMatchObject({ default: owner })
  })
})

describe("writeRuntimeRegistryFiles", () => {
  it("writes registry and plugin files with direct relative registry imports", async () => {
    const root = await createTempDir("vitehub-internal-runtime-files-")
    const registryFile = join(root, ".vitehub", "queue", "registry.mjs")
    const pluginFile = join(root, ".vitehub", "queue", "plugin.mjs")
    const handler = join(root, "server", "queues", "welcome.mjs")
    await mkdir(join(root, "server", "queues"), { recursive: true })
    await writeFile(handler, "export default \"welcome\"\n", "utf8")

    await writeRuntimeRegistryFiles({
      createPluginContents: (_plugin, registry) => `import registry from ${JSON.stringify(`./${registry.split("/").pop()}`)}\nexport default registry\n`,
      definitions: [{ handler, name: "welcome" }],
      pluginFile,
      registryFile,
    })

    const plugin = await import(pathToFileURL(pluginFile).href)
    const registry = plugin.default as Record<string, () => Promise<{ default: string }>>
    await expect(registry.welcome!()).resolves.toMatchObject({ default: "welcome" })
  })
})

describe("writeRuntimeRegistryFile", () => {
  it("writes a generated registry and creates its parent directory", async () => {
    const root = await createTempDir("vitehub-internal-runtime-registry-")
    const registryFile = join(root, ".vitehub", "schedule", "registry.mjs")
    const handler = join(root, "src", "cleanup.schedule.mjs")
    await mkdir(join(root, "src"), { recursive: true })
    await writeFile(handler, "export default \"cleanup\"\n", "utf8")

    await writeRuntimeRegistryFile(registryFile, [{ handler, name: "cleanup" }])

    const generated = await import(pathToFileURL(registryFile).href)
    const registry = generated.default as Record<string, () => Promise<{ default: string }>>
    await expect(registry.cleanup!()).resolves.toMatchObject({ default: "cleanup" })
  })
})

describe.each([
  { mode: "async", write: writeFileIfChanged },
  { mode: "sync", write: writeFileIfChangedSync },
])("writeFileIfChanged ($mode)", ({ write }) => {
  it("writes new files and creates parent dirs", async () => {
    const root = await createTempDir("vitehub-internal-write-")
    const target = join(root, "nested", "file.mjs")
    expect(await write(target, "hello")).toBe(true)
    expect(await readFile(target, "utf8")).toBe("hello")
  })

  it("skips writing when contents match", async () => {
    const root = await createTempDir("vitehub-internal-write-same-")
    const target = join(root, "file.mjs")
    await writeFile(target, "same", "utf8")
    await utimes(target, 1, 1)
    const beforeMs = (await stat(target)).mtimeMs
    expect(await write(target, "same")).toBe(false)
    expect((await stat(target)).mtimeMs).toBe(beforeMs)
  })

  it("overwrites when contents differ", async () => {
    const root = await createTempDir("vitehub-internal-write-diff-")
    const target = join(root, "file.mjs")
    await writeFile(target, "old", "utf8")
    expect(await write(target, "new")).toBe(true)
    expect(await readFile(target, "utf8")).toBe("new")
  })

  it("preserves the read error when a parent is a file", async () => {
    const root = await createTempDir("vitehub-internal-write-parent-")
    const parent = join(root, "file")
    await writeFile(parent, "contents")
    const target = join(parent, "child.mjs")
    await expect(async () => write(target, "x")).rejects.toMatchObject({ code: "ENOTDIR" })
  })
})

describe("sanitizeDefinitionFilename", () => {
  it("escapes slashes and colons distinctly", () => {
    expect(sanitizeDefinitionFilename("foo/bar")).toBe("foo_sbar")
    expect(sanitizeDefinitionFilename("ns:foo/bar")).toBe("ns_cfoo_sbar")
  })

  it("doubles literal underscores so they never collide with escapes", () => {
    expect(sanitizeDefinitionFilename("foo_bar")).toBe("foo__bar")
    expect(sanitizeDefinitionFilename("valid-name_01")).toBe("valid-name__01")
  })

  it("hex-encodes other unsafe chars", () => {
    expect(sanitizeDefinitionFilename("bad char!")).toBe("bad_x0020char_x0021")
  })

  it("is injective across collision-prone inputs", () => {
    const inputs = ["a/b", "a:b", "a_b", "a b", "a__b", "a_sb"]
    const outputs = new Set(inputs.map(sanitizeDefinitionFilename))
    expect(outputs.size).toBe(inputs.length)
  })
})

describe("findDefinitionActivations", () => {
  it("reports both Daemon candidates while the build reader rejects their duplicate name", async () => {
    const root = await createTempDir("vitehub-activations-")
    const files = [join(root, "server/daemons/poller.ts"), join(root, "src/poller.daemon.ts")]
    for (const file of files) {
      await mkdir(join(file, ".."), { recursive: true })
      await writeFile(file, "export default {}\n")
    }
    expect(findDefinitionActivations(featureDiscovery("daemon"), root, ["server"])).toEqual(files)
    expect(() => discoverDaemons({ rootDir: root })).toThrow(/Duplicate daemon name "poller"/)
  })

  it.each([
    ["daemon", "src/poller.daemon.ts", ["src/poller.daemon.ts"]],
    ["daemon", "server/daemons/poller.ts", ["server/daemons/poller.ts"]],
    ["daemon", "src/poller.daemon.test.ts", []],
    ["forms", "server/forms/contact.ts", ["server/forms"]],
    ["forms", "server/forms/contact.cts", []],
    ["forms", "server/forms/contact.test.ts", []],
    ["forms", "server/forms/nested/contact.ts", []],
    ["sync", "server/sync/todos.mjs", ["server/sync"]],
    ["sync", "server/sync/todos.d.ts", []],
    ["webhooks", "server/webhooks/stripe.js", ["server/webhooks"]],
    ["webhooks", "server/webhooks/nested/stripe.ts", []],
    ["comments", "server/comments.mts", ["server/comments.mts"]],
    ["comments", "server/comments.cts", []],
    ["queue", "server/queues/nested/welcome.ts", ["server/queues"]],
    ["database", "server/databases/default/seed.ts", []],
  ] as const)("finds the %s activation of %s as the owner does", async (id, file, expected) => {
    const root = await createTempDir("vitehub-activations-")
    await mkdir(join(root, file, ".."), { recursive: true })
    await writeFile(join(root, file), "export default {}\n")
    expect(findDefinitionActivations(featureDiscovery(id), root, ["server"]).map(path => path.slice(root.length + 1))).toEqual(expected)
  })

  it("finds nothing in empty Forms, Sync, and Webhooks folders", async () => {
    const root = await createTempDir("vitehub-activations-")
    for (const folder of ["forms", "sync", "webhooks"]) await mkdir(join(root, "server", folder), { recursive: true })
    for (const id of ["forms", "sync", "webhooks"] as const) expect(findDefinitionActivations(featureDiscovery(id), root, ["server"])).toEqual([])
  })
})

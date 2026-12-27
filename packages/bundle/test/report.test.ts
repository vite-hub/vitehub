import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { bundleCliContributor } from "../src/cli.ts"
import { collectEnvironmentReport } from "../src/collect.ts"
import { readEnvironmentReports, writeBundleReportRoot, writeEnvironmentReport } from "../src/files.ts"
import { moduleGroup, moduleId } from "../src/groups.ts"
import { createBundleReport, explainBundle } from "../src/report.ts"

import type { ViteHubCliContext } from "@vite-hub/internal/cli"
import type { ModuleInfoLike, OutputChunkLike } from "../src/collect.ts"

const root = "/app"

function chunk(fileName: string, code: string, modules: Record<string, number>, options: { entry?: string, imports?: string[] } = {}): OutputChunkLike {
  return {
    type: "chunk",
    fileName,
    code,
    isEntry: Boolean(options.entry),
    facadeModuleId: options.entry ?? null,
    imports: options.imports ?? [],
    modules: Object.fromEntries(Object.entries(modules).map(([id, renderedLength]) => [id, { renderedLength }])),
  }
}

function graph(edges: Record<string, string[]>, entries: string[], dynamic: Record<string, string[]> = {}): (id: string) => ModuleInfoLike {
  return id => ({ importedIds: edges[id] ?? [], dynamicallyImportedIds: dynamic[id] ?? [], isEntry: entries.includes(id) })
}

function nuxtBuild(build = "2026-11-06T10:00:00.000Z") {
  const ssrOut = `${root}/node_modules/.cache/nuxt/.nuxt/dist/server`
  const ssr = collectEnvironmentReport({
    "server.mjs": chunk("server.mjs", "x".repeat(300), { [`${root}/app/app.vue`]: 100, [`${root}/app/pages/heavy.vue`]: 50, [`${root}/node_modules/.pnpm/zod@4.1.0/node_modules/zod/index.js`]: 150 }, { entry: `${root}/app/app.vue` }),
  }, {
    build, environment: "ssr", side: "server", root, outDir: ssrOut,
    getModuleInfo: graph({ [`${root}/app/app.vue`]: [`${root}/app/pages/heavy.vue`], [`${root}/app/pages/heavy.vue`]: [`${root}/node_modules/.pnpm/zod@4.1.0/node_modules/zod/index.js`] }, [`${root}/app/app.vue`]),
  })
  const nitro = collectEnvironmentReport({
    "index.mjs": chunk("index.mjs", "y".repeat(1000), { [`${root}/node_modules/nitro/dist/runtime.mjs`]: 400, [`${ssrOut}/server.mjs`]: 200, [`${root}/node_modules/.pnpm/@libsql+client@0.15.0/node_modules/@libsql/client/web.js`]: 400 }, { entry: `${root}/node_modules/nitro/dist/runtime.mjs` }),
    "chunks/lazy.mjs": chunk("chunks/lazy.mjs", "z".repeat(100), { [`${root}/server/api/hello.get.ts`]: 100 }),
  }, {
    build, environment: "nitro", side: "server", root, outDir: `${root}/.output/server`,
    getModuleInfo: graph(
      { [`${root}/node_modules/nitro/dist/runtime.mjs`]: [`${ssrOut}/server.mjs`, `${root}/node_modules/.pnpm/@libsql+client@0.15.0/node_modules/@libsql/client/web.js`] },
      [`${root}/node_modules/nitro/dist/runtime.mjs`],
      { [`${root}/node_modules/nitro/dist/runtime.mjs`]: [`${root}/server/api/hello.get.ts`] },
    ),
  })
  const client = collectEnvironmentReport({
    "entry.js": chunk("entry.js", "c".repeat(500), { [`${root}/node_modules/vue/dist/vue.mjs`]: 1000 }, { entry: `${root}/node_modules/vue/dist/vue.mjs`, imports: ["shared.js"] }),
    "shared.js": chunk("shared.js", "s".repeat(100), { [`${root}/app/composables/a.ts`]: 10 }),
    "heavy.js": chunk("heavy.js", "h".repeat(200), { [`${root}/app/pages/heavy.vue`]: 20, [`${root}/node_modules/zod/index.js`]: 180 }, { imports: ["shared.js"] }),
  }, { build, environment: "client", side: "client", root, outDir: `${root}/.output/public`, getModuleInfo: graph({}, [`${root}/node_modules/vue/dist/vue.mjs`]) })
  return [client, nitro, ssr]
}

describe("module ids and groups", () => {
  it.each([
    ["packages", "shared"],
    ["packages", "@consumer/shared"],
    ["packages", "@vite-hub/agent"],
    ["libs", "shared"],
    ["libs/nested", "@consumer/shared"],
  ])("uses the manifest name for a sibling workspace under %s named %s", (parent, name) => {
    const workspace = mkdtempSync(join(tmpdir(), "vitehub-bundle-workspace-"))
    try {
      const packageDir = join(workspace, parent, "shared")
      mkdirSync(packageDir, { recursive: true })
      writeFileSync(join(packageDir, "package.json"), JSON.stringify({ name }))
      const appRoot = join(workspace, "apps", "site")
      const raw = join(packageDir, "dist", "index.js")
      const report = collectEnvironmentReport({
        "entry.js": chunk("entry.js", "code", { [raw]: 1 }, { entry: raw }),
      }, { build: "b", environment: "client", side: "client", root: appRoot, outDir: join(appRoot, "dist"), getModuleInfo: graph({}, [raw]) })
      expect(report.chunks[0]!.modules[0]!.id).toBe(`node_modules/${name}/dist/index.js`)
      expect(createBundleReport([report])!.client!.groups).toMatchObject([{ name, kind: name.startsWith("@vite-hub/") ? "vitehub" : "dependency", bytes: 4 }])
      expect(explainBundle([report], name)[0]?.bytes).toBe(4)
    }
    finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  it("fails on an unreadable manifest instead of treating its folder as a plain directory", () => {
    const workspace = mkdtempSync(join(tmpdir(), "vitehub-bundle-workspace-"))
    try {
      const packageDir = join(workspace, "packages", "shared")
      mkdirSync(packageDir, { recursive: true })
      writeFileSync(join(packageDir, "package.json"), "{ \"name\": ")
      expect(() => moduleId(join(packageDir, "dist", "index.js"), join(workspace, "apps", "site"))).toThrow(SyntaxError)
    }
    finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  it("normalizes Windows app, dependency, workspace, and Nuxt template paths", () => {
    const windowsRoot = "C:\\repo\\app\\"
    expect(moduleId("C:/repo/app/server/api/hello.ts", windowsRoot)).toBe("server/api/hello.ts")
    expect(moduleId("C:\\repo\\app\\node_modules\\.pnpm\\zod@4\\node_modules\\zod\\index.js?x", windowsRoot)).toBe("node_modules/zod/index.js")
    expect(moduleId("C:/repo/packages/agent/dist/index.js", windowsRoot)).toBe("C:/repo/packages/agent/dist/index.js")
    expect(moduleId(`virtual:nuxt:${encodeURIComponent("C:/repo/app/.nuxt/routes.mjs")}`, windowsRoot)).toBe(".nuxt/routes.mjs")
    expect(moduleGroup(moduleId("C:/repo/app/server/api/hello.ts", windowsRoot))).toEqual({ name: "server/api", kind: "app" })
    expect(moduleGroup(moduleId("D:/shared/index.js", windowsRoot))).toEqual({ name: "outside the project", kind: "dependency" })
  })

  it("names pnpm packages, workspace packages, generated output, and app folders", () => {
    expect(moduleId(`${root}/node_modules/.pnpm/@libsql+client@0.15.0/node_modules/@libsql/client/web.js?x`, root)).toBe("node_modules/@libsql/client/web.js")
    expect(moduleId("/repo/packages/agent/dist/index.js", root)).toBe("/repo/packages/agent/dist/index.js")
    expect(moduleId(`${root}/node_modules/.cache/nuxt/.nuxt/dist/server/server.mjs`, root)).toBe("node_modules/.cache/nuxt/.nuxt/dist/server/server.mjs")
    expect(moduleGroup("node_modules/vite-hub/dist/console/runtime/server/mcp.js")).toEqual({ name: "vite-hub/console", kind: "vitehub" })
    expect(moduleGroup("node_modules/vite-hub/dist/operations-DINxJnhe.js")).toEqual({ name: "vite-hub/operations", kind: "vitehub" })
    expect(moduleGroup("node_modules/@vite-hub/agent/dist/index.js")).toEqual({ name: "@vite-hub/agent", kind: "vitehub" })
    expect(moduleGroup("node_modules/h3/dist/index.mjs").kind).toBe("framework")
    expect(moduleGroup("node_modules/.cache/nuxt/.nuxt/x.mjs")).toEqual({ name: ".nuxt", kind: "generated" })
    expect(moduleGroup("node_modules/.cache/vite/deps/x.js")).toEqual({ name: "node_modules/.cache", kind: "generated" })
    expect(moduleId("\0virtual:nuxt:node_modules%2F.cache%2Fnuxt%2F.nuxt%2Froutes.mjs", root)).toBe("node_modules/.cache/nuxt/.nuxt/routes.mjs")
    expect(moduleId(`virtual:nuxt:${encodeURIComponent(`${root}/.nuxt/app.config.mjs`)}`, root)).toBe(".nuxt/app.config.mjs")
    expect(moduleGroup(".vitehub/nitro/plugin.mjs")).toEqual({ name: ".vitehub", kind: "generated" })
    expect(moduleGroup("#nitro/virtual/handlers")).toEqual({ name: "#nitro/virtual", kind: "generated" })
    expect(moduleGroup("virtual:vitehub-routes")).toEqual({ name: "virtual:vitehub-routes", kind: "generated" })
    expect(moduleGroup("server/api/hello.get.ts")).toEqual({ name: "server/api", kind: "app" })
  })
})

describe("environment reports", () => {
  it("keeps zero-byte entry facades as roots for static and dynamic import chains", () => {
    const entry = `${root}/index.html`
    const main = `${root}/src/main.ts`
    const barrel = `${root}/src/barrel.ts`
    const dependency = `${root}/node_modules/zod/index.js`
    const lazy = `${root}/src/lazy.ts`
    const report = collectEnvironmentReport({
      "entry.js": chunk("entry.js", "x".repeat(10), { [entry]: 0, [barrel]: 0, [main]: 5, [dependency]: 5 }, { entry }),
      "lazy.js": chunk("lazy.js", "xxx", { [lazy]: 3 }),
    }, {
      build: "b", environment: "client", side: "client", root, outDir: `${root}/dist`,
      getModuleInfo: graph({ [entry]: [barrel], [barrel]: [main], [main]: [dependency] }, [entry], { [main]: [lazy] }),
    })
    expect(report.chunks[0]!.modules.find(module => module.id === "index.html")).toMatchObject({ bytes: 0, entry: true, imports: ["src/main.ts"] })
    expect(explainBundle([report], "zod")[0]!.chain.map(step => step.id)).toEqual(["index.html", "src/main.ts", "node_modules/zod/index.js"])
    expect(explainBundle([report], "src/lazy.ts")[0]).toMatchObject({ startup: false, chain: [{ id: "index.html" }, { id: "src/main.ts" }, { id: "src/lazy.ts" }] })
    expect(createBundleReport([report])!.client!.groups.reduce((sum, group) => sum + group.bytes, 0)).toBe(13)
  })

  it("normalizes Windows output folders so Nitro can place SSR modules", () => {
    const windowsRoot = "C:\\repo\\app"
    const ssr = collectEnvironmentReport({
      "server.mjs": chunk("server.mjs", "ssr", { "C:/repo/app/pages/index.vue": 3 }),
    }, { build: "b", environment: "ssr", side: "server", root: windowsRoot, outDir: `${windowsRoot}\\.nuxt\\dist\\server`, getModuleInfo: graph({}, []) })
    const nitro = collectEnvironmentReport({
      "index.mjs": chunk("index.mjs", "nitro", { "C:/repo/app/.nuxt/dist/server/server.mjs": 5 }),
    }, { build: "b", environment: "nitro", side: "server", root: windowsRoot, outDir: `${windowsRoot}\\.output\\server`, getModuleInfo: graph({}, []) })
    expect(ssr.outDir).toBe(".nuxt/dist/server")
    expect(createBundleReport([ssr, nitro])!.server).toMatchObject({ bytes: 5, groups: [{ name: "pages", kind: "app", bytes: 5 }] })
  })

  it("combines all page entries and counts shared startup files once", () => {
    const report = collectEnvironmentReport({
      "one.js": chunk("one.js", "x", { "/app/one.js": 1 }, { entry: "/app/one.js", imports: ["shared.js"] }),
      "two.js": chunk("two.js", "xx", { "/app/two.js": 2 }, { entry: "/app/two.js", imports: ["shared.js"] }),
      "shared.js": chunk("shared.js", "xxx", { "/app/shared.js": 3 }),
      "lazy.js": chunk("lazy.js", "xxxx", { "/app/lazy.js": 4 }),
    }, { build: "b", environment: "client", side: "client", root, outDir: `${root}/dist`, getModuleInfo: graph({}, ["/app/one.js", "/app/two.js"]) })
    expect(createBundleReport([report])!.client).toMatchObject({ bytes: 10, startup: { bytes: 6, chunks: 3 } })
  })

  it.each([2, 4])("preserves a %i-byte chunk when module shares need rounding", (bytes) => {
    const report = collectEnvironmentReport({
      "entry.js": chunk("entry.js", "x".repeat(bytes), { "/app/a.js": 1, "/app/b.js": 1, "/app/c.js": 1 }, { entry: "/app/a.js" }),
    }, { build: "b", environment: "client", side: "client", root, outDir: `${root}/dist`, getModuleInfo: graph({}, ["/app/a.js"]) })
    expect(report.chunks[0]!.modules.reduce((sum, module) => sum + module.bytes, 0)).toBe(bytes)
    expect(createBundleReport([report])!.client!.groups.reduce((sum, group) => sum + group.bytes, 0)).toBe(bytes)
  })

  it("keeps static and dynamic closures through cycles of dropped modules", () => {
    const first = "/app/first.js"
    const second = "/app/second.js"
    const a = "/app/a.js"
    const b = "/app/b.js"
    const target = "/app/node_modules/zod/index.js"
    const lazy = "/app/lazy.js"
    const report = collectEnvironmentReport({
      "first.js": chunk("first.js", "x", { [first]: 1 }, { entry: first }),
      "second.js": chunk("second.js", "xx", { [second]: 1, [target]: 1 }, { entry: second }),
      "lazy.js": chunk("lazy.js", "x", { [lazy]: 1 }),
    }, {
      build: "b", environment: "client", side: "client", root, outDir: `${root}/dist`,
      getModuleInfo: graph({ [first]: [a], [second]: [b], [a]: [b, target], [b]: [a] }, [first, second], { [a]: [lazy] }),
    })
    const secondModule = report.chunks.find(row => row.file === "second.js")!.modules.find(module => module.id === "second.js")!
    expect(secondModule.imports).toEqual(["node_modules/zod/index.js"])
    expect(secondModule.dynamicImports).toEqual(["lazy.js"])
    const withoutFirst = { ...report, chunks: report.chunks.filter(row => row.file !== "first.js") }
    expect(explainBundle([withoutFirst], "zod")[0]!.chain.map(step => step.id)).toEqual(["second.js", "node_modules/zod/index.js"])
  })

  it("reads each dropped module once when its imports form many paths and a cycle", () => {
    const entry = "/app/entry.js"
    const target = "/app/node_modules/zod/index.js"
    const lazy = "/app/lazy.js"
    const levels = 12
    const edges: Record<string, string[]> = { [entry]: ["/app/a0.js", "/app/b0.js"] }
    for (let level = 0; level < levels; level++) {
      const next = level + 1 < levels ? [`/app/a${level + 1}.js`, `/app/b${level + 1}.js`] : [target, "/app/a0.js"]
      edges[`/app/a${level}.js`] = next
      edges[`/app/b${level}.js`] = next
    }
    const read = graph(edges, [entry], { [`/app/b${levels - 1}.js`]: [lazy] })
    let calls = 0
    const report = collectEnvironmentReport({
      "entry.js": chunk("entry.js", "xx", { [entry]: 1, [target]: 1 }, { entry }),
      "lazy.js": chunk("lazy.js", "x", { [lazy]: 1 }),
    }, {
      build: "b", environment: "client", side: "client", root, outDir: `${root}/dist`,
      getModuleInfo: (id) => {
        calls++
        return read(id)
      },
    })
    const entryModule = report.chunks.find(row => row.file === "entry.js")!.modules.find(module => module.id === "entry.js")!
    expect(entryModule.imports).toEqual(["node_modules/zod/index.js"])
    expect(entryModule.dynamicImports).toEqual(["lazy.js"])
    expect(calls).toBeLessThanOrEqual(2 * (2 * levels + 3))
  })

  it("handles cyclic diamond graphs for static and dynamic importers at depth 20 in milliseconds", () => {
    const depth = 20
    const leaf = "/app/src/leaf.ts"
    const lazyLeaf = "/app/src/lazy-leaf.ts"
    const cycA = "/app/src/cyc-a.ts"
    const cycB = "/app/src/cyc-b.ts"
    const modules: Record<string, number> = {
      [leaf]: 10,
      [lazyLeaf]: 10,
      [cycA]: 0,
      [cycB]: 0,
    }
    const staticEdges: Record<string, string[]> = {
      [cycA]: [cycB, leaf],
      [cycB]: [cycA],
    }
    const dynamicEdges: Record<string, string[]> = {
      [cycB]: [lazyLeaf],
    }
    for (let level = 0; level < depth; level++) {
      const a = `/app/src/a${level}.ts`
      const b = `/app/src/b${level}.ts`
      modules[a] = 0
      modules[b] = 0
      const next = level + 1 < depth ? [`/app/src/a${level + 1}.ts`, `/app/src/b${level + 1}.ts`] : [cycA]
      staticEdges[a] = next
      staticEdges[b] = next
    }
    const top = ["/app/src/a0.ts", "/app/src/b0.ts"]
    const staticImporters: string[] = []
    const dynamicImporters: string[] = []
    for (let index = 0; index < 20; index++) {
      const staticMod = `/app/src/static-${index}.ts`
      const dynamicMod = `/app/src/dynamic-${index}.ts`
      modules[staticMod] = 5
      modules[dynamicMod] = 5
      staticEdges[staticMod] = top
      dynamicEdges[dynamicMod] = top
      staticImporters.push(staticMod)
      dynamicImporters.push(dynamicMod)
    }

    const read = graph(staticEdges, [staticImporters[0]!], dynamicEdges)
    const callsById = new Map<string, number>()
    const started = performance.now()
    const report = collectEnvironmentReport({
      "entry.js": chunk("entry.js", "x".repeat(400), modules, { entry: staticImporters[0]! }),
    }, {
      build: "b", environment: "client", side: "client", root, outDir: `${root}/dist`,
      getModuleInfo: (id) => {
        callsById.set(id, (callsById.get(id) ?? 0) + 1)
        return read(id)
      },
    })
    const elapsedMs = performance.now() - started

    const byId = new Map(report.chunks[0]!.modules.map(module => [module.id, module]))
    for (let index = 0; index < 20; index++) {
      expect(byId.get(`src/static-${index}.ts`)!.imports).toEqual(["src/leaf.ts"])
      expect(byId.get(`src/static-${index}.ts`)!.dynamicImports).toEqual(["src/lazy-leaf.ts"])
      expect(byId.get(`src/dynamic-${index}.ts`)!.imports).toEqual([])
      expect(byId.get(`src/dynamic-${index}.ts`)!.dynamicImports).toEqual(["src/lazy-leaf.ts", "src/leaf.ts"])
    }
    for (let level = 0; level < depth; level++) {
      expect(callsById.get(`/app/src/a${level}.ts`)).toBeLessThanOrEqual(2)
      expect(callsById.get(`/app/src/b${level}.ts`)).toBeLessThanOrEqual(2)
    }
    expect(elapsedMs).toBeLessThan(250)
  })

  it("preserves static-vs-dynamic promotion, multi-cycle SCCs, rendered boundaries, and missing module info", () => {
    const entryA = "/app/src/entry-a.ts"
    const entryB = "/app/src/entry-b.ts"
    const shared = "/app/src/shared.ts"
    const onlyDynamic = "/app/src/only-dynamic.ts"
    const beyondBoundary = "/app/src/beyond-boundary.ts"
    const scc1 = "/app/src/scc-1.ts"
    const scc2 = "/app/src/scc-2.ts"
    const scc3 = "/app/src/scc-3.ts"
    const dual = "/app/src/dual.ts"
    const dynLoop = "/app/src/dyn-loop.ts"
    const missing = "/app/src/missing.ts"
    const unknown = "/app/src/unknown.ts"

    const infoMap: Record<string, ModuleInfoLike | null> = {
      [entryA]: { importedIds: [scc1, dual, missing], dynamicallyImportedIds: [dual, unknown], isEntry: true },
      [entryB]: { importedIds: [scc3, unknown], dynamicallyImportedIds: [scc2], isEntry: true },
      [scc1]: { importedIds: [scc2, entryA, missing], dynamicallyImportedIds: [dynLoop], isEntry: false },
      [scc2]: { importedIds: [scc3, scc1], dynamicallyImportedIds: [onlyDynamic], isEntry: false },
      [scc3]: { importedIds: [scc1, entryB], dynamicallyImportedIds: [], isEntry: false },
      [dual]: { importedIds: [shared], dynamicallyImportedIds: [onlyDynamic], isEntry: false },
      [dynLoop]: { importedIds: [scc1, shared], dynamicallyImportedIds: [dynLoop], isEntry: false },
      [shared]: { importedIds: [beyondBoundary], dynamicallyImportedIds: [], isEntry: false },
      [onlyDynamic]: { importedIds: [], dynamicallyImportedIds: [], isEntry: false },
      [beyondBoundary]: { importedIds: [], dynamicallyImportedIds: [], isEntry: false },
      [missing]: null,
    }

    const report = collectEnvironmentReport({
      "entry.js": chunk("entry.js", "x".repeat(200), {
        [entryA]: 20,
        [entryB]: 20,
        [shared]: 20,
        [onlyDynamic]: 20,
        [beyondBoundary]: 20,
        [scc1]: 0,
        [scc2]: 0,
        [scc3]: 0,
        [dual]: 0,
        [dynLoop]: 0,
      }, { entry: entryA }),
    }, {
      build: "b", environment: "client", side: "client", root, outDir: `${root}/dist`,
      getModuleInfo: id => infoMap[id],
    })

    const byId = new Map(report.chunks[0]!.modules.map(module => [module.id, module]))
    expect(byId.get("src/entry-a.ts")!.imports).toEqual(["src/entry-b.ts", "src/shared.ts"])
    expect(byId.get("src/entry-a.ts")!.dynamicImports).toEqual(["src/only-dynamic.ts"])
    expect(byId.get("src/entry-b.ts")!.imports).toEqual(["src/entry-a.ts"])
    expect(byId.get("src/entry-b.ts")!.dynamicImports).toEqual(["src/only-dynamic.ts", "src/shared.ts"])
    expect(byId.get("src/shared.ts")!.imports).toEqual(["src/beyond-boundary.ts"])
  })

  it("marks the static closure of the entry as startup and gives each module its share of the file", () => {
    const [client] = nuxtBuild()
    expect(client!.chunks.map(row => [row.file, row.startup])).toEqual([["entry.js", true], ["heavy.js", false], ["shared.js", true]])
    const heavy = client!.chunks.find(row => row.file === "heavy.js")!
    expect(heavy.modules.map(module => [module.id, module.bytes])).toEqual([["node_modules/zod/index.js", 180], ["app/pages/heavy.vue", 20]])
  })

  it("follows imports through modules that left no code, and merges the parts of one file", () => {
    const routes = `${root}/.nuxt/routes.mjs`
    const page = `${root}/app/pages/heavy.vue`
    const script = `${page}?vue&type=script&setup=true&lang.ts`
    const zodIndex = `${root}/node_modules/zod/index.js`
    const zodCore = `${root}/node_modules/zod/v4/core.js`
    const report = collectEnvironmentReport({
      "entry.js": chunk("entry.js", "e".repeat(100), { [routes]: 100 }, { entry: routes }),
      "heavy.js": chunk("heavy.js", "h".repeat(300), { [page]: 50, [script]: 50, [zodIndex]: 0, [zodCore]: 200 }),
    }, {
      build: "b", environment: "client", side: "client", root, outDir: `${root}/dist`,
      getModuleInfo: graph({ [page]: [script], [script]: [zodIndex], [zodIndex]: [zodCore] }, [routes], { [routes]: [page] }),
    })
    const heavy = report.chunks.find(row => row.file === "heavy.js")!
    expect(heavy.modules).toEqual([
      { id: "node_modules/zod/v4/core.js", bytes: 200, imports: [], dynamicImports: [], entry: false },
      { id: "app/pages/heavy.vue", bytes: 100, imports: ["node_modules/zod/v4/core.js"], dynamicImports: [], entry: false },
    ])
    expect(explainBundle([report], "zod")[0]!.chain.map(step => step.id)).toEqual([".nuxt/routes.mjs", "app/pages/heavy.vue", "node_modules/zod/v4/core.js"])
  })
})

describe("app report", () => {
  it("preserves Nitro's bytes when replacing an opaque SSR module", () => {
    const reports = nuxtBuild()
    const ssr = reports.find(report => report.environment === "ssr")!
    ssr.chunks[0]!.modules.forEach(module => { module.bytes = 1 })
    const server = createBundleReport(reports)!.server!
    expect(server.groups.reduce((sum, group) => sum + group.bytes, 0)).toBe(server.bytes)
    expect(server.groups.reduce((sum, group) => sum + group.startupBytes, 0)).toBe(server.startup.bytes)
  })

  it("joins the SSR output into the server and scales it to the bytes Nitro wrote", () => {
    const report = createBundleReport(nuxtBuild())!
    expect(report.server!.environments).toEqual(["nitro", "ssr"])
    expect(report.server!.bytes).toBe(1100)
    expect(report.server!.startup).toMatchObject({ bytes: 1000, chunks: 1 })
    const groups = Object.fromEntries(report.server!.groups.map(group => [group.name, group]))
    expect(groups["@libsql/client"]).toMatchObject({ bytes: 400, startupBytes: 400, kind: "dependency" })
    expect(groups.zod).toMatchObject({ bytes: 100, startupBytes: 100 })
    expect(groups.app).toMatchObject({ bytes: 67 })
    expect(groups["server/api"]).toMatchObject({ bytes: 100, startupBytes: 0 })
    expect(groups["node_modules/.cache"]).toBeUndefined()
    expect(report.client).toMatchObject({ bytes: 800, chunks: 3, startup: { bytes: 600, chunks: 2 } })
  })

  it("reads only the newest build", () => {
    const old = nuxtBuild("2026-11-05T10:00:00.000Z").filter(report => report.environment === "ssr").map(report => ({ ...report, environment: "old-ssr" }))
    expect(createBundleReport([...old, ...nuxtBuild()])!.server!.environments).toEqual(["nitro", "ssr"])
  })

  it("explains a package through Nitro and on into the SSR build", () => {
    const [client, server] = explainBundle(nuxtBuild(), "zod")
    expect(client).toMatchObject({ side: "client", bytes: 180, startup: false })
    expect(server).toMatchObject({ side: "server", group: "zod", bytes: 100, startup: true })
    expect(server!.chain).toEqual([
      { environment: "nitro", id: "node_modules/nitro/dist/runtime.mjs" },
      { environment: "nitro", id: "node_modules/.cache/nuxt/.nuxt/dist/server/server.mjs" },
      { environment: "ssr", id: "app/app.vue" },
      { environment: "ssr", id: "app/pages/heavy.vue" },
      { environment: "ssr", id: "node_modules/zod/index.js" },
    ])
    expect(explainBundle(nuxtBuild(), "server/api/hello.get.ts")[0]).toMatchObject({ side: "server", startup: false, chain: [{ id: "node_modules/nitro/dist/runtime.mjs" }, { id: "server/api/hello.get.ts" }] })
    expect(explainBundle(nuxtBuild(), "left-pad")).toEqual([])
  })
})

describe("why", () => {
  it("prefers a literal virtual module ID to the project-relative filename", () => {
    const entry = root + "/entry.ts"
    const virtual = "\0./banner.ts"
    const physical = root + "/banner.ts"
    const report = collectEnvironmentReport({
      "entry.js": chunk("entry.js", "x".repeat(100), { [entry]: 10, [virtual]: 30, [physical]: 60 }, { entry }),
    }, {
      build: "build", environment: "client", side: "client", root, outDir: root + "/dist",
      getModuleInfo: graph({ [entry]: [physical, virtual] }, [entry]),
    })
    expect(explainBundle([report], "./banner.ts")).toMatchObject([
      { target: "./banner.ts", bytes: 30, chain: [{ id: "entry.ts" }, { id: "./banner.ts" }] },
    ])
  })

  it("prefers the static chain that loads a module at startup over a shorter lazy one", () => {
    const entry = `${root}/server/index.ts`
    const usage = `${root}/server/routes/usage.ts`
    const chat = `${root}/server/routes/chat.ts`
    const drizzle = `${root}/node_modules/drizzle-orm/libsql/driver.js`
    const libsql = `${root}/node_modules/@libsql/client/web.js`
    const report = collectEnvironmentReport({
      "index.mjs": chunk("index.mjs", "i".repeat(400), { [entry]: 100, [chat]: 100, [drizzle]: 100, [libsql]: 100 }, { entry }),
      "usage.mjs": chunk("usage.mjs", "u".repeat(100), { [usage]: 100 }),
    }, {
      build: "b", environment: "nitro", side: "server", root, outDir: `${root}/.output/server`,
      getModuleInfo: graph({ [entry]: [chat], [chat]: [drizzle], [drizzle]: [libsql], [usage]: [libsql] }, [entry], { [entry]: [usage] }),
    })
    expect(explainBundle([report], "@libsql/client")[0]!.chain.map(step => step.id)).toEqual([
      "server/index.ts", "server/routes/chat.ts", "node_modules/drizzle-orm/libsql/driver.js", "node_modules/@libsql/client/web.js",
    ])
  })
})

describe("files and CLI", () => {
  function run(root: string, args: string[], cwd = root): { code: number | void, stdout: string, stderr: string } {
    let stdout = ""
    let stderr = ""
    const context = { cwd, env: {}, rootDir: root, spawn: async () => ({ exitCode: 0 }), stdout: { write: (text: string | Uint8Array) => { stdout += String(text) } }, stderr: { write: (text: string | Uint8Array) => { stderr += String(text) } } } as ViteHubCliContext
    const [namespace] = bundleCliContributor.namespaces
    const feature = namespace!.features.find(candidate => candidate.name === (args[0] === "why" ? "why" : "report"))!
    const code = feature.run(args[0] === "why" ? args.slice(1) : args, context) as number
    return { code, stdout, stderr }
  }

  it("keeps the root supplied by a CLI that loaded the project", () => {
    const dir = mkdtempSync(join(tmpdir(), "vitehub-bundle-loaded-root-"))
    const app = join(dir, "web")
    try {
      mkdirSync(app)
      writeFileSync(join(app, "package.json"), '{"type":"module"}')
      for (const report of nuxtBuild("workspace-build")) writeEnvironmentReport(dir, report)
      for (const report of nuxtBuild("app-build")) writeEnvironmentReport(app, report)
      writeBundleReportRoot(app, dir)
      expect(JSON.parse(run(app, ["--json"], dir).stdout).build).toBe("app-build")
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("writes one file per environment, removes older builds, and prints the report", () => {
    const dir = mkdtempSync(join(tmpdir(), "vitehub-bundle-"))
    expect(run(dir, [])).toMatchObject({ code: 1, stderr: expect.stringContaining("bundle: true") })
    for (const report of nuxtBuild("2026-11-05T10:00:00.000Z")) writeEnvironmentReport(dir, report)
    for (const report of nuxtBuild().filter(report => report.environment !== "ssr")) writeEnvironmentReport(dir, report)
    expect(readEnvironmentReports(dir).map(report => report.environment).sort()).toEqual(["client", "nitro"])
    writeFileSync(join(dir, ".vitehub/bundle/broken.json"), "{")
    const summary = run(dir, [])
    expect(summary.code).toBe(0)
    expect(summary.stdout).toContain("Server: 1.1 kB of JavaScript in 2 files")
    expect(summary.stdout).toContain("@libsql/client (dependency)")
    expect(summary.stdout).toContain("Combined startup across all page entries; shared files count once.")
    expect(JSON.parse(run(dir, ["--json"]).stdout)).toMatchObject({ schemaVersion: 1, client: { chunks: 3 } })
    const why = run(dir, ["why", "@libsql/client"])
    expect(why.stdout).toContain("Server: 400 B in @libsql/client, loads at startup.")
    expect(why.stdout).toContain("→ node_modules/@libsql/client/web.js")
    expect(run(dir, ["why"])).toMatchObject({ code: 1 })
    expect(readFileSync(join(dir, ".vitehub/bundle/nitro.json"), "utf8")).toContain("\"environment\":\"nitro\"")
  })

  it("cleans stale build reports with or without a .build marker while preserving non-report json", () => {
    const dir = mkdtempSync(join(tmpdir(), "vitehub-bundle-stale-"))
    try {
      const bundleDir = join(dir, ".vitehub/bundle")
      mkdirSync(bundleDir, { recursive: true })
      const [staleClient] = nuxtBuild("build-0")
      writeFileSync(join(bundleDir, "stale.json"), `${JSON.stringify(staleClient)}\n`)
      writeFileSync(join(bundleDir, "note.json"), '{"keep":true}\n')

      const [client1, nitro1] = nuxtBuild("build-1")
      writeEnvironmentReport(dir, client1!)
      writeEnvironmentReport(dir, nitro1!)
      expect(readEnvironmentReports(dir).map(report => report.environment).sort()).toEqual(["client", "nitro"])
      expect(readFileSync(join(bundleDir, "note.json"), "utf8")).toBe('{"keep":true}\n')

      writeFileSync(join(dir, "package.json"), "{}")
      writeFileSync(join(bundleDir, ".build"), "build-1\n../../package.json\nnote.json\n")
      const [client2] = nuxtBuild("build-2")
      writeEnvironmentReport(dir, client2!)
      expect(readFileSync(join(dir, "package.json"), "utf8")).toBe("{}")
      expect(readEnvironmentReports(dir).map(report => `${report.build}:${report.environment}`)).toEqual(["build-2:client"])
      expect(readFileSync(join(bundleDir, "note.json"), "utf8")).toBe('{"keep":true}\n')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

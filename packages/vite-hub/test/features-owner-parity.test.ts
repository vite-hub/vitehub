import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { readSetupProject, setupStatus } from "@vite-hub/cli/setup"
import { discoverDaemons } from "@vite-hub/internal/build/suffix-definitions"
import { resolveDeploymentPlan } from "@vite-hub/internal/deployment"
import { featureHosts, featureIds, features, featureSupport } from "@vite-hub/internal/features"

import { discoverAgentDefinitions } from "../../agent/src/discovery.ts"
import { discoverAuthExtensions, discoverProjectAuthDefinition } from "../../auth/src/discovery.ts"
import { discoverBrowserDefinitions } from "../../browser/src/discovery.ts"
import { discoverChannelDefinitions } from "../../channels/src/discovery.ts"
import { findCommentsEntry } from "../../comments/src/entry.ts"
import { usesComments } from "../../comments/src/operations-core/vite.ts"
import { discoverConnectionDefinitions } from "../../connections/src/discovery.ts"
import { discoverDatabaseDefinitions, resolveDBViteConfig } from "../../database/src/config.ts"
import { findFlagsFile } from "../../flags/src/vite.ts"
import { discoverForms } from "../../forms/src/vite.ts"
import { findPaymentsEntry } from "../../payments/src/vite.ts"
import { discoverQueueDefinitions } from "../../queue/src/discovery.ts"
import { findQuotasFile } from "../../quotas/src/vite.ts"
import { discoverRealtimeDefinitions } from "../../realtime/src/discovery.ts"
import { discoverScheduleDefinitions } from "../../schedule/src/discovery.ts"
import { discoverSearchIndexes } from "../../search/src/vite.ts"
import { discoverSources } from "../../source/src/internal/source-discovery.ts"
import { findContentEntry } from "../../source/src/vite.ts"
import { discoverSync } from "../../sync/src/vite.ts"
import { discoverWebhooks } from "../../webhooks/src/vite.ts"
import { discoverWorkflowDefinitions } from "../../workflow/src/discovery.ts"
import { discoverViteWorkspaceDefinitions } from "../../workspace/src/build/discovery.ts"
import { supportsHostedDatabaseRuntime } from "../../database/src/internal/vite-build.ts"
import { normalizeQueueOptions } from "../../queue/src/config.ts"
import { normalizeWorkflowOptions } from "../../workflow/src/config.ts"
import { normalizeWorkspaceStoreOptions } from "../../workspace/src/storage/provider.ts"

import type { FeatureId } from "@vite-hub/internal/features"

const presets = featureHosts.filter(host => host !== "dev")

describe("feature catalog parity with owner resolution", () => {
  it.each(presets)("matches the default Workflow driver on %s", (host) => {
    const hosting = resolveDeploymentPlan(host).nitroPreset
    const support = featureSupport("workflow", host)
    if (support.level === "explicit") {
      expect(() => normalizeWorkflowOptions({}, { hosting })).toThrow(host === "aws-lambda" ? /AWS Lambda cannot persist Workflow runs/ : /workflow.driver/)
      return
    }
    expect(support.level).toBe("native")
    if (support.level === "native") expect(support.driver).toBe(normalizeWorkflowOptions({}, { hosting })?.driver)
  })

  it.each(presets)("preserves the %s preset for development Workflow", (preset) => {
    const hosting = resolveDeploymentPlan(preset).nitroPreset
    const support = featureSupport("workflow", "dev", preset)
    if (support.level === "explicit") {
      expect(() => normalizeWorkflowOptions({}, { hosting, inline: true })).toThrow(/workflow.driver/)
      return
    }
    expect(support.level).toBe("native")
    if (support.level === "native") expect(support.driver).toBe(normalizeWorkflowOptions({}, { hosting, inline: true })?.driver)
  })

  it.each(presets)("preserves the %s Deployment Plan for development Queue and Sandbox", (preset) => {
    const plan = resolveDeploymentPlan(preset)
    for (const [id, service] of [["queue", "queue"], ["sandbox", "sandbox"]] as const) {
      const support = featureSupport(id, "dev", preset)
      const policy = plan.services[service]
      if (!policy.supported) {
        expect(support.level, id).toBe(id === "sandbox" && preset === "netlify" ? "explicit" : "unsupported")
        continue
      }
      expect(support, id).toMatchObject({ driver: id === "sandbox" ? "container" : policy.driver, level: "native" })
      const queue = plan.services.queue
      if (id === "queue" && support.level === "native" && queue.supported) {
        expect(support.driver).toBe(normalizeQueueOptions({ driver: queue.driver }, { hosting: plan.nitroPreset })?.driver)
      }
    }
  })

  it.each([undefined, "", "   ", "test-token"])("matches the Vercel Workspace default with Blob token %j", (token) => {
    const env: Record<string, string | undefined> = { BLOB_READ_WRITE_TOKEN: token }
    const support = featureSupport("workspace", "vercel")
    expect(support.level).toBe("native")
    if (support.level !== "native") return
    const provider = support.envOverrides?.find(override => env[override.env]?.trim())?.support ?? support
    const store = normalizeWorkspaceStoreOptions(undefined, { env, hosting: "vercel" })
    expect(provider.driver).toBe(store?.driver)
    expect(provider.guarantee).toBe(store?.driver === "memory" ? "process-local" : "native")
  })

  it.each(presets)("matches the local development Workspace store with the %s preset", (preset) => {
    const hosting = resolveDeploymentPlan(preset).nitroPreset
    const support = featureSupport("workspace", "dev", preset)
    expect(support).toMatchObject({ driver: normalizeWorkspaceStoreOptions(undefined, { dev: true, hosting })?.driver, level: "native" })
  })

  const roots: string[] = []
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true })
  })

  it("requires a hosted Database connection on Vercel", () => {
    const root = mkdtempSync(join(tmpdir(), "vitehub-feature-database-"))
    roots.push(root)
    const local = resolveDBViteConfig(undefined, root, { implicitDefault: true })!
    expect(local.databases.default?.connection?.url).toBe("file:.vitehub/data/database/sqlite.db")
    expect(supportsHostedDatabaseRuntime("vercel", local, {})).toBe(false)
    expect(featureSupport("database", "vercel")).toMatchObject({ level: "explicit", option: "database.connection" })
    const remote = resolveDBViteConfig({ connection: { url: "libsql://example.turso.io" } }, root, { implicitDefault: true })!
    expect(supportsHostedDatabaseRuntime("vercel", remote, {})).toBe(true)
  })

  it.each(["server", "custom-server"])("describes Comments discovery in %s", (directory) => {
    const root = mkdtempSync(join(tmpdir(), "vitehub-feature-discovery-"))
    roots.push(root)
    mkdirSync(join(root, directory))
    const options = { projectRoot: root, ...(directory === "server" ? {} : { serverDirs: [directory] }) }
    expect(usesComments(options)).toBe(false)
    expect(features.comments.enabledByDefault).toBe(false)
    const files = features.comments.enabledByDiscovery
    expect(files).toEqual(["comments.ts", "comments.mts", "comments.js", "comments.mjs"])
    for (const file of files ?? []) {
      const path = join(root, directory, file)
      writeFileSync(path, "export const comments = {}")
      expect(usesComments(options), file).toBe(true)
      rmSync(path)
    }
  })
})

const owners: Record<string, (root: string, dir: string) => unknown> = {
  agent: (root, dir) => discoverAgentDefinitions({ mode: "server-agents", rootDir: root, scanDirs: [join(root, dir)] }).length,
  auth: (root, dir) => discoverProjectAuthDefinition({ projectRoot: root, serverDirs: [join(root, dir)] }) ?? discoverAuthExtensions(root, { serverDirs: [join(root, dir)] }).length,
  browser: (root, dir) => discoverBrowserDefinitions({ rootDir: root, serverDirs: [join(root, dir)] }).length,
  channels: (root, dir) => discoverChannelDefinitions({ mode: "server-channels", scanDirs: [join(root, dir)] }).length,
  comments: (root, dir) => findCommentsEntry(root, [dir]),
  connections: (root, dir) => discoverConnectionDefinitions({ rootDir: root, serverDirs: [join(root, dir)] }).length,
  content: (root, dir) => findContentEntry({ projectRoot: root, serverDirs: [dir] }),
  daemon: (root, dir) => discoverDaemons({ rootDir: root, serverDirs: [dir] }).length,
  database: (root, dir) => discoverDatabaseDefinitions(root, { serverDirs: [join(root, dir)] }).length,
  flags: (root, dir) => findFlagsFile(root, [dir]),
  forms: (root, dir) => discoverForms(root, [dir]).length,
  payments: (root, dir) => findPaymentsEntry(root, [dir]),
  quotas: (root, dir) => findQuotasFile(root, [dir]),
  queue: (root, dir) => discoverQueueDefinitions({ mode: "server-queues", scanDirs: [join(root, dir)] }).length,
  realtime: (root, dir) => discoverRealtimeDefinitions(root, [join(root, dir)]).length,
  schedule: (root, dir) => discoverScheduleDefinitions({ mode: "server-schedules", scanDirs: [join(root, dir)] }).length,
  search: (root, dir) => discoverSearchIndexes(root, [dir]).length,
  source: async (root, dir) => (await discoverSources({ projectRoot: root, serverDirs: [dir] })).length,
  sync: (root, dir) => discoverSync(root, [dir]).length,
  webhooks: (root, dir) => discoverWebhooks(root, [dir]).length,
  workflow: (root, dir) => discoverWorkflowDefinitions({ mode: "server-workflows", scanDirs: [join(root, dir)] }).length,
  workspace: (root, dir) => discoverViteWorkspaceDefinitions(root, { serverDirs: [join(root, dir)] }).length,
}
const discoveryIds = featureIds.filter(id => features[id].enabledByDiscovery)

const definers: Partial<Record<FeatureId, string>> = { auth: "defineAuth", browser: "defineBrowser", channels: "defineChannel", connections: "defineConnection", workspace: "defineWorkspace" }

function definitionSource(id: FeatureId, name: string): string {
  const define = definers[id]
  return features[id].definition?.template(name) ?? (define ? `import { ${define} } from "vite-hub/${id}"\n\nexport default ${define}({})\n` : "export default {}\n")
}

const frameworks = [
  { config: "vite.config.ts", dir: "server", framework: "vite", source: `import { vitehub } from "vite-hub"\n\nexport default { plugins: [vitehub()] }\n` },
  { config: "nuxt.config.ts", dir: "custom", framework: "nuxt", source: `export default defineNuxtConfig({ modules: ["vite-hub/nuxt"], serverDir: "custom" })\n` },
] as const

describe("feature discovery parity between `vitehub status` and owner readers", () => {
  const roots: string[] = []
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true })
  })

  async function discover(setup: (typeof frameworks)[number], write: (root: string) => void) {
    const root = mkdtempSync(join(tmpdir(), "vitehub-owner-parity-"))
    roots.push(root)
    writeFileSync(join(root, setup.config), setup.source)
    writeFileSync(join(root, "package.json"), `{"name":"consumer","type":"module"}`)
    mkdirSync(join(root, setup.dir))
    write(root)
    const status = setupStatus(await readSetupProject(root, {}), {}).features
    const read = await Promise.all(discoveryIds.map(async id => [id, !!await owners[id]!(root, setup.dir)] as const))
    return {
      owners: read.filter(([, on]) => on).map(([id]) => id),
      status: status.filter(feature => feature.enabled === "on" && feature.reason === "default" && discoveryIds.includes(feature.id)).map(feature => feature.id),
      unknown: status.filter(feature => feature.enabled === "unknown").map(feature => feature.id),
    }
  }

  it("has an owner reader for every discovered feature", () => {
    expect(Object.keys(owners).sort()).toEqual([...discoveryIds].sort())
  })

  const changed = [
    ["daemon", "src/demo.daemon"],
    ["daemon", "{dir}/daemons/demo"],
    ["comments", "{dir}/comments"],
    ["flags", "{dir}/flags"],
    ["forms", "{dir}/forms/contact"],
    ["payments", "{dir}/payments"],
    ["search", "{dir}/search/posts"],
    ["sync", "{dir}/sync/todos"],
    ["webhooks", "{dir}/webhooks/notify"],
  ] as const
  const extensions = ["ts", "mts", "js", "mjs", "cts", "cjs", "tsx", "md", "d.ts", "d.mts", "test.ts", "spec.ts", "nested", "empty"]
  const changedCases = frameworks.flatMap(setup => changed.flatMap(([id, base]) => extensions.map(extension => ({ base, extension, id, setup }))))

  it.each(changedCases)("$setup.framework: $id at $base, $extension", async ({ base, extension, id, setup }) => {
    const result = await discover(setup, (root) => {
      const path = join(root, base.replace("{dir}", setup.dir))
      if (extension === "empty") return mkdirSync(path, { recursive: true })
      const file = extension === "nested" ? join(path, "file.ts") : `${path}.${extension}`
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, definitionSource(id, "demo"))
    })
    if (["ts", "mts", "js", "mjs"].includes(extension)) expect(result.owners).toEqual([id])
    expect(result.status).toEqual(result.owners)
    expect(result.unknown).toEqual([])
  })

  const representative = discoveryIds.filter(id => !changed.some(([changedId]) => changedId === id))
  const representativeCases = frameworks.flatMap(setup => representative.flatMap(id => [true, false].map(valid => ({ id, setup, valid }))))

  it.each(representativeCases)("$setup.framework: $id with a Definition: $valid", async ({ id, setup, valid }) => {
    const [entry = ""] = features[id].enabledByDiscovery ?? []
    const flat = /\.[cm]?[jt]s$/.test(entry)
    const result = await discover(setup, (root) => {
      const folder = join(root, setup.dir, flat ? "" : entry)
      mkdirSync(folder, { recursive: true })
      const file = features[id].definition?.file("demo").replace(/^server\//, `${setup.dir}/`) ?? (flat ? join(setup.dir, entry) : join(setup.dir, entry, "demo.ts"))
      if (valid) writeFileSync(join(root, file), definitionSource(id, "demo"))
    })
    expect(result.unknown).toEqual([])
    expect(result.owners).toEqual(valid ? [id] : [])
    expect(result.status).toEqual(result.owners)
  })
})

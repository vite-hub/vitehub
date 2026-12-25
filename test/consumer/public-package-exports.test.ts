import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { availableParallelism, tmpdir } from "node:os"
import { dirname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { describe, expect, it } from "vitest"
import ts from "typescript"
import { array, boolean, type InferOutput, object, optional, parse, record, string } from "valibot"
import { parse as parseYaml } from "yaml"

import { publicPackageBinContracts, publicPackageExportContracts } from "../public-package-exports"
import { bundleEntries } from "./bundle-entries"
import { assertRootDeclarationsAvoidOptionalPeers, packedManifest } from "./packed-app"
import { skipVersionsYoungerThanADay } from "./release-age"
import { type DeclarationDiagnostic, type DeclarationProgram, isPackageDeclarationFile } from "./declaration-diagnostics"
import { readReleaseArtifactTarballs, resolveReleaseArtifactTarball } from "../utils/release-artifacts"
import { packageInfos } from "../utils/repo"

const execFileAsync = promisify(execFile)
const repoRoot = resolve(import.meta.dirname, "../..")
const maxBuffer = 64 * 1024 * 1024
const declarationDiagnosticsScript = join(import.meta.dirname, "declaration-diagnostics.ts")
const markdownEditorTiptapPeers = ["@tiptap/core", "@tiptap/extension-image", "@tiptap/extension-list", "@tiptap/extension-table", "@tiptap/pm", "@tiptap/starter-kit", "@tiptap/vue-3"]
const markdownEditorDragHandlePeers = ["@floating-ui/dom", "@tiptap/extension-drag-handle", "@tiptap/extension-drag-handle-vue-3"]
const optionalPeers = ["@ai-sdk/react", "@ai-sdk/svelte", "@emulators/ai", "@emulators/core", "@formisch/vue", "@json-render/core", "@json-render/vue", "@nuxt/kit", "@nuxt/schema", "@nuxt/ui", ...markdownEditorTiptapPeers, ...markdownEditorDragHandlePeers, "@types/react", "@upstash/redis", "@vueuse/core", "evalite", "evlog", "nuxt", "openworkflow", "playwright-core", "posthog-node", "postgres", "react", "svelte", "vite", "vite-doctor", "vitest", "vue"]
const optionalPeerProbes = optionalPeers.map(peer => peer === "@tiptap/pm" ? "@tiptap/pm/state" : peer === "@types/react" ? "@types/react/package.json" : peer)
const parallelism = availableParallelism()
const processSlots = createLimit(parallelism)
const packagesByExportCount = [...packageInfos].sort((left, right) =>
  exportCount(right.packageName) - exportCount(left.packageName),
)

function exportCount(packageName: string) {
  return publicPackageExportContracts.filter(contract => contract.packageName === packageName).length
}

function createLimit(limit: number) {
  let active = 0
  const waiting: (() => void)[] = []
  return async <T>(task: () => Promise<T>) => {
    if (active < limit) active++
    else await new Promise<void>(resolve => waiting.push(resolve))
    try {
      return await task()
    }
    finally {
      const next = waiting.shift()
      if (next) next()
      else active--
    }
  }
}

const scratchBundleFailures: string[] = []

async function settled<T>(tasks: Iterable<Promise<T>>) {
  const results = await Promise.allSettled(tasks)
  return results.map((result) => {
    if (result.status === "rejected") throw result.reason
    return result.value
  })
}

function isNodeImportable(contract: (typeof publicPackageExportContracts)[number]) {
  return isJavaScriptModule(contract.target) && contract.kind !== "svelte-source"
}

function isJavaScriptModule(target: string) {
  return (target.endsWith(".js") && !target.endsWith(".iife.js")) || target.endsWith(".mjs")
}

function usesNodeDeclarationTypes(contract: (typeof publicPackageExportContracts)[number]) {
  if (contract.packageName === "@vite-hub/auth") return false
  if (contract.subpath.endsWith("/client")) return false
  if (contract.subpath.endsWith("/vue")) return false
  if (["@vite-hub/ui", "@vite-hub/ui/headless", "vite-hub/ui", "vite-hub/ui/headless"].includes(contract.specifier)) return false
  return true
}

const stringRecord = record(string(), string())
const workspaceCatalogsSchema = object({ catalogs: record(string(), stringRecord) })
const packageManifestSchema = object({
  dependencies: optional(stringRecord),
  devDependencies: optional(stringRecord),
  name: optional(string()),
  optionalDependencies: optional(stringRecord),
  peerDependencies: optional(stringRecord),
  peerDependenciesMeta: optional(record(string(), object({ optional: optional(boolean()) }))),
  types: optional(string()),
  version: optional(string()),
})

async function run(command: string, args: string[], cwd: string) {
  try {
    const result = await processSlots(() => execFileAsync(command, args, { cwd, maxBuffer }))
    return { stderr: String(result.stderr || ""), stdout: String(result.stdout || "") }
  }
  catch (error) {
    const failed = error as Error & { stderr?: string | Buffer, stdout?: string | Buffer }
    const output = `${failed.stdout || ""}${failed.stderr || ""}`
    throw new Error(`${command} ${args.join(" ")} failed${output ? `\n${output}` : ""}`, { cause: error })
  }
}

async function workspaceConfig(specs: Record<string, string>) {
  const nuxtUi = createRequire(await realpath(join(repoRoot, "test/fixtures/nuxt-ui-host/node_modules/@nuxt/ui/package.json")))
  const linkCheckerManifest = await realpath(join(repoRoot, "packages/docs/node_modules/nuxt-link-checker/package.json"))
  const linkChecker = createRequire(linkCheckerManifest)
  const doctor = createRequire(await realpath(join(repoRoot, "packages/vite-hub/node_modules/vite-doctor/package.json")))
  const overrides = Object.entries({
    ...specs,
    "@aws-sdk/client-s3": await installedVersion(join(repoRoot, "packages/blob/node_modules/@aws-sdk/client-s3/package.json")),
    "@aws-sdk/lib-storage": await installedVersion(join(repoRoot, "packages/blob/node_modules/@aws-sdk/lib-storage/package.json")),
    "@vite-hub/docs>nuxt-link-checker": await installedVersion(linkCheckerManifest),
    "nuxt-link-checker>@vueuse/core": await installedVersion(linkChecker.resolve("@vueuse/core/package.json")),
    "@tailwindcss/vite": await installedVersion(resolve(dirname(nuxtUi.resolve("@tailwindcss/vite")), "../package.json")),
    "@tanstack/vue-virtual": await installedVersion(nuxtUi.resolve("@tanstack/vue-virtual/package.json")),
    ...Object.fromEntries(await Promise.all(["parser", "scope-manager", "visitor-keys"].map(async (name) => {
      const dependency = `@typescript-eslint/${name}`
      return [`vite-doctor>${dependency}`, await installedVersion(doctor.resolve(`${dependency}/package.json`))]
    }))),
  })
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, spec]) => `  ${JSON.stringify(name)}: ${JSON.stringify(spec)}`)
  return ["packages:", "  - .", ...skipVersionsYoungerThanADay(repoRoot), "overrides:", ...overrides, ""].join("\n")
}

async function readManifest(path: string) {
  const value: unknown = JSON.parse(await readFile(path, "utf8"))
  return parse(packageManifestSchema, value)
}

async function installedVersion(path: string) {
  const version = (await readManifest(path)).version
  if (!version) throw new Error(`${path} must declare a version`)
  return version
}

async function requiredPeerSpecs() {
  const agentCatalog = await catalogDependencySpecs("ai", ["@agntn/web"])
  const browserCatalog = await catalogDependencySpecs("browser", ["@cloudflare/playwright"])
  const chatCatalog = await catalogDependencySpecs("chat", ["@chat-adapter/discord"])
  const vercelCatalog = await catalogDependencySpecs("vercel", ["@vercel/functions"])
  return {
    ...await catalogDependencySpecs("auth", ["better-auth", "@better-auth/drizzle-adapter", "@better-auth/oauth-provider"]),
    ...agentCatalog,
    ...browserCatalog,
    ...chatCatalog,
    ...await catalogDependencySpecs("markdown-ui", ["comark-ui", "markshape"]),
    ...await catalogDependencySpecs("nuxt", ["nuxt"]),
    ...await catalogDependencySpecs("realtime", ["@tiptap/core", "@tiptap/extension-blockquote", "@tiptap/extension-code", "@tiptap/extension-document", "@tiptap/extension-image", "@tiptap/extension-list", "@tiptap/extension-table", "@tiptap/markdown", "@tiptap/pm", "@tiptap/starter-kit", "yjs"]),
    ...await catalogDependencySpecs("runtime", ["zod"]),
    ...vercelCatalog,
    "@comark/html": await installedVersion(join(repoRoot, "packages/docs/node_modules/@comark/html/package.json")),
    "@comark/vue": await installedVersion(join(repoRoot, "packages/docs/node_modules/@comark/vue/package.json")),
    "@nuxt/ui": await installedVersion(join(repoRoot, "test/fixtures/nuxt-ui-host/node_modules/@nuxt/ui/package.json")),
    "@ui-sdk/vue": await installedVersion(join(repoRoot, "packages/agent/node_modules/@ui-sdk/vue/package.json")),
    "@workflow/builders": await installedVersion(join(repoRoot, "packages/workflow/node_modules/@workflow/builders/package.json")),
    ai: await installedVersion(join(repoRoot, "packages/ui/node_modules/ai/package.json")),
    "@types/json-schema": await installedVersion(join(repoRoot, "packages/agent/node_modules/@types/json-schema/package.json")),
    "@types/mdast": await installedVersion(join(repoRoot, "packages/agent/node_modules/@types/mdast/package.json")),
    "@types/node": await installedVersion(join(repoRoot, "node_modules/@types/node/package.json")),
    comark: await installedVersion(join(repoRoot, "packages/docs/node_modules/comark/package.json")),
    "drizzle-kit": await installedVersion(join(repoRoot, "packages/database/node_modules/drizzle-kit/package.json")),
    "drizzle-orm": await installedVersion(join(repoRoot, "packages/database/node_modules/drizzle-orm/package.json")),
    nitro: await installedVersion(join(repoRoot, "packages/vite-hub/node_modules/nitro/package.json")),
    postgres: await installedVersion(join(repoRoot, "packages/database/node_modules/postgres/package.json")),
    vite: requiredDependency(await readManifest(join(repoRoot, "fixtures/consumer/vite-hub/package.json")), "vite"),
    vue: await installedVersion(join(repoRoot, "packages/agent/node_modules/vue/package.json")),
    workflow: await installedVersion(join(repoRoot, "packages/workflow/node_modules/workflow/package.json")),
  }
}

async function catalogDependencySpecs(catalogName: string, names: readonly string[]) {
  const workspace = parse(workspaceCatalogsSchema, parseYaml(await readFile(join(repoRoot, "pnpm-workspace.yaml"), "utf8")))
  const catalog = workspace.catalogs[catalogName]
  if (!catalog) throw new Error(`Missing ${catalogName} dependency catalog`)

  return Object.fromEntries(names.map((name) => {
    const spec = catalog[name]
    if (!spec) throw new Error(`Missing ${name} in ${catalogName} dependency catalog`)
    return [name, spec]
  }))
}

async function resolvedPeerDependencySpecs(peerDependencies: Record<string, string>) {
  const workspace = parse(workspaceCatalogsSchema, parseYaml(await readFile(join(repoRoot, "pnpm-workspace.yaml"), "utf8")))

  return Object.fromEntries(Object.entries(peerDependencies).map(([name, spec]) => {
    if (!spec.startsWith("catalog:")) return [name, spec]

    const catalogName = spec.slice("catalog:".length)
    const catalog = workspace.catalogs[catalogName]
    if (!catalog) throw new Error(`Missing ${catalogName} dependency catalog`)
    const resolvedSpec = catalog[name]
    if (!resolvedSpec) throw new Error(`Missing ${name} in ${catalogName} dependency catalog`)
    return [name, resolvedSpec]
  }))
}

function requiredDependency(manifest: { dependencies?: Record<string, string> }, name: string) {
  const version = manifest.dependencies?.[name]
  if (!version) throw new Error(`Consumer fixture must declare ${name}`)
  return version
}

async function packPublicPackages(packDir: string) {
  const releaseTarballs = readReleaseArtifactTarballs(repoRoot)
  const specs = await settled(packageInfos.map(async (info) => {
    const tarball = await resolveReleaseArtifactTarball(releaseTarballs, info.packageName, async () => {
      const destination = join(packDir, info.name)
      await mkdir(destination)
      await run("corepack", ["pnpm", "--filter", info.packageName, "pack", "--pack-destination", destination], repoRoot)
      const tarballs = await readdir(destination)
      expect(tarballs, `${info.packageName} should produce one tarball`).toHaveLength(1)
      return join(destination, tarballs[0]!)
    })
    await assertPackedTargets(info.packageName, tarball)
    await assertRootDeclarationsAvoidOptionalPeers(tarball, await packedManifest(tarball))
    return [info.packageName, `file:${tarball}`] as const
  }))
  if (releaseTarballs) expect(releaseTarballs.size).toBe(packageInfos.length)
  return Object.fromEntries(specs)
}

function packageExportTargets(value: unknown): string[] {
  if (typeof value === "string") return [value]
  if (Array.isArray(value)) return value.flatMap(packageExportTargets)
  if (value && typeof value === "object") return Object.values(value).flatMap(packageExportTargets)
  return []
}

function packedTargetMatches(files: Set<string>, target: string) {
  const normalized = target.replace(/^\.\//, "")
  const wildcardCount = normalized.split("*").length - 1
  if (wildcardCount === 0) return files.has(`package/${normalized}`)
  const parts = normalized.split("*")
  const escaped = parts.map(part => part.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&"))
  const pattern = new RegExp(`^package/${escaped[0]}(.+)${escaped.slice(1).map((part, index) => index === 0 ? part : `\\1${part}`).join("")}$`)
  return [...files].some(file => pattern.test(file))
}

function manifestEntries(value: unknown): [string, unknown][] {
  if (typeof value === "string" || Array.isArray(value)) return [[".", value]]
  if (value && typeof value === "object") return Object.entries(value)
  return []
}

async function assertPackedTargets(packageName: string, tarball: string) {
  const [{ stdout: listing }, { stdout: manifestSource }] = await Promise.all([
    run("tar", ["-tzf", tarball], repoRoot),
    run("tar", ["-xOf", tarball, "package/package.json"], repoRoot),
  ])
  const files = new Set(listing.split("\n").filter(Boolean))
  const manifest = JSON.parse(manifestSource) as {
    bin?: unknown
    exports?: unknown
  }

  for (const [subpath, value] of manifestEntries(manifest.exports)) {
    for (const target of packageExportTargets(value)) {
      expect(packedTargetMatches(files, target), `${packageName} ${subpath} is missing packed export ${target}`).toBe(true)
    }
  }

  for (const [binName, value] of manifestEntries(manifest.bin)) {
    for (const target of packageExportTargets(value)) {
      expect(packedTargetMatches(files, target), `${packageName} ${binName} is missing packed binary ${target}`).toBe(true)
    }
  }
}

async function writeConsumer(appDir: string, specs: Record<string, string>) {
  const peerSpecs = await requiredPeerSpecs()
  const requiredPeers = {
    ...Object.fromEntries(Object.entries(peerSpecs).filter(([name]) => !optionalPeers.includes(name))),
    typescript: await installedVersion(join(repoRoot, "node_modules/typescript/package.json")),
  }

  await Promise.all([
    writeFile(join(appDir, ".npmrc"), [
      "auto-install-peers=false",
      "hoist=false",
      "node-linker=isolated",
      "public-hoist-pattern[]=",
      "shamefully-hoist=false",
      "strict-peer-dependencies=false",
      "",
    ].join("\n"), "utf8"),
    writeFile(join(appDir, "package.json"), JSON.stringify({
      dependencies: specs,
      devDependencies: requiredPeers,
      packageManager: "pnpm@10.33.0",
      private: true,
      type: "module",
    }, null, 2), "utf8"),
    writeFile(join(appDir, "pnpm-workspace.yaml"), await workspaceConfig(specs), "utf8"),
  ])
}

async function resolveSpecifiers(appDir: string, specifiers: readonly string[]) {
  const script = [
    "const specifiers = JSON.parse(process.argv[1])",
    "process.stdout.write(JSON.stringify(specifiers.map(specifier => import.meta.resolve(specifier))))",
  ].join("\n")
  const { stdout } = await run(process.execPath, ["--input-type=module", "--eval", script, JSON.stringify(specifiers)], appDir)
  const value: unknown = JSON.parse(stdout)
  return parse(array(string()), value)
}

async function importSpecifiers(appDir: string, specifiers: readonly string[], withCloudflareHost = false) {
  await settled(specifiers.map(async (specifier) => {
    const withI18nClient = specifier === "@vite-hub/i18n/vue" || specifier === "vite-hub/i18n/vue"
    const script = [
      ...(withCloudflareHost || withI18nClient
        ? [
            'const { registerHooks } = await import("node:module")',
            "registerHooks({ resolve(specifier, context, nextResolve) {",
            ...(withCloudflareHost ? ['  if (specifier === "cloudflare:workers") return { shortCircuit: true, url: "data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env } }" }'] : []),
            ...(withI18nClient ? ['  if (specifier === "virtual:vite-hub/i18n/client") return { shortCircuit: true, url: "data:text/javascript,export {}" }'] : []),
            "  return nextResolve(specifier, context)",
            "} })",
          ]
        : []),
      "await import(process.argv[1])",
    ].join("\n")
    await run(process.execPath, ["--input-type=module", "--eval", script, specifier], appDir)
  }))
}

async function importPackagesWithoutRootFallback(appDirs: readonly string[], includeOptionalPeers: boolean) {
  const pending = [...packagesByExportCount]
  await settled(appDirs.map(async (appDir) => {
    for (let info = pending.shift(); info; info = pending.shift()) {
      await importPackageWithoutRootFallback(appDir, info, includeOptionalPeers)
    }
  }))
}

async function importPackageWithoutRootFallback(
  appDir: string,
  info: (typeof packageInfos)[number],
  includeOptionalPeers: boolean,
) {
  const packageRoot = await realpath(join(appDir, "node_modules", ...info.packageName.split("/")))
  const manifest = await readManifest(join(packageRoot, "package.json"))
  const requiredPeers = Object.keys(manifest.peerDependencies || {}).filter(name =>
    !manifest.peerDependenciesMeta?.[name]?.optional,
  )
  const runtimeDependencies = [
    ...Object.keys(manifest.dependencies || {}),
    ...Object.keys(manifest.optionalDependencies || {}),
  ]
  const declaredTypeDependencies = packageTypeDependencies(manifest)
  await withoutRootDependencies(appDir, new Set([
    info.packageName,
    ...(info.packageName === "@vite-hub/auth" ? [] : ["@types/node"]),
    ...runtimeDependencies,
    ...declaredTypeDependencies,
    ...requiredPeers,
    ...(includeOptionalPeers ? [...Object.keys(manifest.peerDependencies || {}), ...optionalContractPeers(info.packageName)] : []),
  ]), async () => {
    const runnerDir = join(appDir, ".isolated", info.name)
    const packageNameParts = info.packageName.split("/")
    const linkDir = join(runnerDir, "node_modules", ...packageNameParts.slice(0, -1))
    await rm(runnerDir, { recursive: true, force: true })
    await mkdir(linkDir, { recursive: true })
    const packageDirName = packageNameParts.at(-1)
    if (!packageDirName) throw new Error(`Invalid package name: ${info.packageName}`)
    await symlink(packageRoot, join(linkDir, packageDirName), "dir")
    const packageRequire = createRequire(join(packageRoot, "package.json"))
    for (const dependency of declaredTypeDependencies) {
      const dependencyParts = dependency.split("/")
      const dependencyDirName = dependencyParts.at(-1)
      if (!dependencyDirName) throw new Error(`Invalid dependency name: ${dependency}`)
      const dependencyLinkDir = join(runnerDir, "node_modules", ...dependencyParts.slice(0, -1))
      const dependencyRoot = dirname(packageRequire.resolve(`${dependency}/package.json`))
      await mkdir(dependencyLinkDir, { recursive: true })
      await symlink(dependencyRoot, join(dependencyLinkDir, dependencyDirName), "dir")
    }
    const importableContracts = publicPackageExportContracts
      .filter(contract => contract.packageName === info.packageName
        && isNodeImportable(contract)
        && (includeOptionalPeers || contract.optionalRuntimePeers.length === 0))
    const cloudflareContracts = importableContracts.filter(contract => contract.specifier.endsWith("/cloudflare/state"))
    const bundledEntries = includeOptionalPeers ? [] : await resolveSpecifiers(runnerDir, importableContracts.map(contract => contract.specifier))
    await settled([
      bundleEntries(runnerDir, bundledEntries.map(url => fileURLToPath(url))).catch((error: Error) => {
        scratchBundleFailures.push(`### ${info.packageName} in ${appDir.split("/").slice(-2).join("/")}\n${error.message.split("\n").filter(line => /MISSING_EXPORT|╭─\[|Build failed/.test(line)).join("\n")}`)
      }),
      importSpecifiers(runnerDir, importableContracts
        .filter(contract => !cloudflareContracts.includes(contract))
        .map(contract => contract.specifier)),
      importSpecifiers(runnerDir, cloudflareContracts.map(contract => contract.specifier), true),
      typecheckPackageExports(info.packageName, runnerDir, includeOptionalPeers),
    ])
  })
}

function packageTypeDependencies(manifest: { dependencies?: Record<string, string> }) {
  return Object.keys(manifest.dependencies || {}).filter(name => name.startsWith("@types/"))
}

function optionalContractPeers(packageName: string) {
  return [...new Set(publicPackageExportContracts
    .filter(contract => contract.packageName === packageName)
    .flatMap((contract) => {
      const owner = packageName === "vite-hub"
        ? publicPackageExportContracts.find(candidate => candidate.specifier === contract.specifier.replace(/^vite-hub\//, "@vite-hub/"))
        : undefined
      return [
        ...contract.optionalRuntimePeers,
        ...contract.optionalDeclarationPeers,
        ...(owner?.optionalRuntimePeers ?? []),
        ...(owner?.optionalDeclarationPeers ?? []),
      ]
    }))]
}

async function importPackagesWithoutDeclarationPeer(
  root: string,
  specs: Record<string, string>,
  packedManifests: PackedManifests,
  omittedPeer: string,
  peerSpecs: Record<string, string>,
) {
  const contractsByPackage = Map.groupBy(
    declarationPeerAbsentRuntimeContracts(omittedPeer),
    contract => contract.packageName,
  )

  await settled([...contractsByPackage].map(async ([packageName, contracts]) => {
    const appDir = join(root, "mixed-peers", packageName.replaceAll("/", "-"), `without-${omittedPeer.replaceAll("/", "-")}`)
    const sourceManifest = await readManifest(join(repoRoot, "packages", packageName.replace("@vite-hub/", ""), "package.json"))
    const requiredPeers = Object.keys(sourceManifest.peerDependencies || {}).filter(name =>
      !sourceManifest.peerDependenciesMeta?.[name]?.optional,
    )
    const declaredPeers = [
      ...Object.keys(sourceManifest.peerDependencies || {}),
      ...optionalContractPeers(packageName),
      ...[...await workspaceDependencyClosure(packageName, specs, packedManifests, omittedPeer)].filter(name => name !== packageName),
    ]
    const sourcePeerSpecs = await resolvedPeerDependencySpecs(sourceManifest.peerDependencies || {})
    const devDependencies = mixedPeerFixtureSpecs(
      packageName,
      omittedPeer,
      requiredPeers,
      declaredPeers,
      specs,
      { ...sourcePeerSpecs, ...peerSpecs },
    )
    await mkdir(appDir, { recursive: true })
    await Promise.all([
      writeFile(join(appDir, ".npmrc"), [
        "auto-install-peers=false",
        "hoist=false",
        "node-linker=isolated",
        "public-hoist-pattern[]=",
        "shamefully-hoist=false",
        "strict-peer-dependencies=false",
        "",
      ].join("\n"), "utf8"),
      writeFile(join(appDir, "package.json"), JSON.stringify({
        dependencies: { [packageName]: specs[packageName] },
        devDependencies,
        packageManager: "pnpm@10.33.0",
        private: true,
        type: "module",
      }, null, 2), "utf8"),
      writeFile(join(appDir, "pnpm-workspace.yaml"), await workspaceConfig(specs), "utf8"),
    ])
    await run("corepack", ["pnpm", "install", "--ignore-scripts"], appDir)
    await importSpecifiers(appDir, contracts.map(contract => contract.specifier))
  }))
}

function mixedPeerFixtureSpecs(
  packageName: string,
  omittedPeer: string,
  requiredPeers: readonly string[],
  declaredPeers: readonly string[],
  specs: Record<string, string>,
  peerSpecs: Record<string, string>,
) {
  return Object.fromEntries([...new Set([
    ...(packageName === "@vite-hub/auth" ? [] : ["@types/node"]),
    ...requiredPeers,
    ...declaredPeers.filter(peer => peer !== omittedPeer),
  ])].map((name) => {
    const spec = specs[name] || peerSpecs[name]
    if (!spec) throw new Error(`Missing peer spec for ${name}`)
    return [name, spec]
  }))
}

function declarationPeerAbsentRuntimeContracts(omittedPeer: string) {
  return publicPackageExportContracts.filter(contract =>
    isJavaScriptModule(contract.target)
    && contract.optionalDeclarationPeers.includes(omittedPeer)
    && !contract.optionalRuntimePeers.includes(omittedPeer),
  )
}

type PackedManifests = Map<string, InferOutput<typeof packageManifestSchema>>

async function readPackedManifests(specs: Record<string, string>): Promise<PackedManifests> {
  return new Map(await settled(Object.entries(specs).map(async ([packageName, spec]) => {
    const { stdout } = await run("tar", ["-xOf", spec.slice("file:".length), "package/package.json"], repoRoot)
    return [packageName, parse(packageManifestSchema, JSON.parse(stdout))] as const
  })))
}

async function workspaceDependencyClosure(packageName: string, specs: Record<string, string>, packedManifests: PackedManifests, omittedPeer?: string) {
  const workspaceDependencies = new Set<string>()
  const pending = [packageName]
  while (pending.length) {
    const current = pending.pop()!
    if (workspaceDependencies.has(current)) continue
    workspaceDependencies.add(current)
    const dependencyInfo = packageInfos.find(candidate => candidate.packageName === current)
    if (!dependencyInfo) continue
    const dependencyManifest = await readManifest(join(repoRoot, "packages", dependencyInfo.name, "package.json"))
    const packedManifest = packedManifests.get(current) || {}
    const dependencies = [
      ...Object.keys(dependencyManifest.dependencies || {}),
      ...Object.keys(dependencyManifest.optionalDependencies || {}),
      ...Object.keys(dependencyManifest.peerDependencies || {}).filter(name =>
        !dependencyManifest.peerDependenciesMeta?.[name]?.optional || (omittedPeer !== undefined && name !== omittedPeer),
      ),
      ...Object.keys(packedManifest.dependencies || {}),
      ...Object.keys(packedManifest.optionalDependencies || {}),
      ...Object.keys(packedManifest.peerDependencies || {}).filter(name =>
        !packedManifest.peerDependenciesMeta?.[name]?.optional || (omittedPeer !== undefined && name !== omittedPeer),
      ),
    ]
    for (const dependency of dependencies) {
      if (specs[dependency]) pending.push(dependency)
    }
  }
  return workspaceDependencies
}

async function exercisePackagesWithoutOptionalPeers(root: string, specs: Record<string, string>, packedManifests: PackedManifests) {
  const requiredPeerVersions = await requiredPeerSpecs()

  await settled(packagesByExportCount.map(async (info) => {
    const appDir = join(root, "absent-peers", info.name)
    const sourceManifest = await readManifest(join(repoRoot, "packages", info.name, "package.json"))
    const requiredPeers = Object.keys(sourceManifest.peerDependencies || {}).filter(name =>
      !sourceManifest.peerDependenciesMeta?.[name]?.optional,
    )
    const workspaceDependencies = await workspaceDependencyClosure(info.packageName, specs, packedManifests)
    const workspaceSpecs = Object.fromEntries([...workspaceDependencies].map(name => [name, specs[name]!]))
    await mkdir(appDir, { recursive: true })
    await Promise.all([
      writeFile(join(appDir, ".npmrc"), [
        "auto-install-peers=false",
        "hoist=false",
        "node-linker=isolated",
        "public-hoist-pattern[]=",
        "shamefully-hoist=false",
        "strict-peer-dependencies=false",
        "",
      ].join("\n"), "utf8"),
      writeFile(join(appDir, "package.json"), JSON.stringify({
        dependencies: { [info.packageName]: specs[info.packageName] },
        devDependencies: Object.fromEntries([
          ...(info.packageName === "@vite-hub/auth" ? [] : ["@types/node"]),
          ...requiredPeers,
          ...workspaceDependencies,
        ].map(name => {
          const spec = specs[name] || requiredPeerVersions[name as keyof typeof requiredPeerVersions]
          if (!spec) throw new Error(`Missing required peer spec for ${name}`)
          return [name, spec]
        })),
        packageManager: "pnpm@10.33.0",
        private: true,
        type: "module",
      }, null, 2), "utf8"),
      writeFile(join(appDir, "pnpm-workspace.yaml"), await workspaceConfig(workspaceSpecs), "utf8"),
    ])
    await run("corepack", ["pnpm", "install", "--ignore-scripts"], appDir)
    await importPackageWithoutRootFallback(appDir, info, false)
  }))
}

async function cloneConsumer(appDir: string, cloneDir: string) {
  await mkdir(cloneDir)
  await Promise.all([".npmrc", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"].map(file =>
    copyFile(join(appDir, file), join(cloneDir, file)),
  ))
  await run("corepack", ["pnpm", "install", "--frozen-lockfile", "--offline", "--ignore-scripts"], cloneDir)
}

async function withoutRootDependencies(appDir: string, allowed: Set<string>, runIsolated: () => Promise<void>) {
  const manifest = await readManifest(join(appDir, "package.json"))
  const rootDependencies = [...new Set([
    ...Object.keys(manifest.dependencies || {}),
    ...Object.keys(manifest.devDependencies || {}),
  ])].filter(name => !allowed.has(name))
  const hiddenRoot = join(appDir, ".root-dependencies")
  const moved: string[] = []

  try {
    for (const name of rootDependencies) {
      const parts = name.split("/")
      const destination = join(hiddenRoot, ...parts)
      await mkdir(dirname(destination), { recursive: true })
      await rename(join(appDir, "node_modules", ...parts), destination)
      moved.push(name)
    }
    await runIsolated()
  }
  finally {
    for (const name of moved.reverse()) {
      const parts = name.split("/")
      await rename(join(hiddenRoot, ...parts), join(appDir, "node_modules", ...parts))
    }
    await rm(hiddenRoot, { recursive: true, force: true })
  }
}

async function assertResolution(appDir: string, specifiers: readonly string[], expected: boolean) {
  const script = [
    "const specifiers = JSON.parse(process.argv[1])",
    "const resolved = specifiers.map(specifier => {",
    "  try { import.meta.resolve(specifier); return true } catch { return false }",
    "})",
    "process.stdout.write(JSON.stringify(resolved))",
  ].join("\n")
  const { stdout } = await run(process.execPath, ["--conditions=svelte", "--input-type=module", "--eval", script, JSON.stringify(specifiers)], appDir)
  expect(JSON.parse(stdout)).toEqual(specifiers.map(() => expected))
}

async function addOptionalPeers(appDir: string) {
  const agentManifest = await readManifest(join(appDir, "node_modules/@vite-hub/agent/package.json"))
  const tiptapVersion = await installedVersion(join(repoRoot, "packages/ui/node_modules/@tiptap/vue-3/package.json"))
  const peers = {
    "@ai-sdk/react": await installedVersion(join(repoRoot, "packages/agent/node_modules/@ai-sdk/react/package.json")),
    "@ai-sdk/svelte": await installedVersion(join(repoRoot, "packages/agent/node_modules/@ai-sdk/svelte/package.json")),
    "@emulators/ai": agentManifest.peerDependencies!["@emulators/ai"]!,
    "@emulators/core": agentManifest.peerDependencies!["@emulators/core"]!,
    "@formisch/vue": await installedVersion(join(repoRoot, "packages/forms/node_modules/@formisch/vue/package.json")),
    "@json-render/core": await installedVersion(join(repoRoot, "packages/vite-hub/node_modules/@json-render/core/package.json")),
    "@json-render/vue": await installedVersion(join(repoRoot, "packages/vite-hub/node_modules/@json-render/vue/package.json")),
    "@nuxt/kit": await installedVersion(join(repoRoot, "packages/kit/node_modules/@nuxt/kit/package.json")),
    "@nuxt/schema": await installedVersion(join(repoRoot, "packages/kit/node_modules/@nuxt/schema/package.json")),
    "@nuxt/ui": await installedVersion(join(repoRoot, "test/fixtures/nuxt-ui-host/node_modules/@nuxt/ui/package.json")),
    ...Object.fromEntries(markdownEditorTiptapPeers.map(name => [name, tiptapVersion])),
    ...Object.fromEntries(await Promise.all(markdownEditorDragHandlePeers.map(async name => [name, await installedVersion(join(repoRoot, `packages/ui/node_modules/${name}/package.json`))]))),
    "@types/react": (await readManifest(join(appDir, "node_modules/@vite-hub/auth/package.json"))).peerDependencies!["@types/react"]!,
    "@upstash/redis": await installedVersion(join(repoRoot, "packages/kv/node_modules/@upstash/redis/package.json")),
    "@vueuse/core": await installedVersion(join(repoRoot, "packages/vite-hub/node_modules/@vueuse/core/package.json")),
    evalite: await installedVersion(join(repoRoot, "packages/agent/node_modules/evalite/package.json")),
    evlog: agentManifest.peerDependencies!.evlog!,
    ...await catalogDependencySpecs("nuxt", ["nuxt"]),
    openworkflow: await installedVersion(join(repoRoot, "packages/workflow/node_modules/openworkflow/package.json")),
    "playwright-core": await installedVersion(join(repoRoot, "packages/browser/node_modules/playwright-core/package.json")),
    "posthog-node": agentManifest.peerDependencies!["posthog-node"]!,
    postgres: await installedVersion(join(repoRoot, "packages/database/node_modules/postgres/package.json")),
    react: agentManifest.peerDependencies!.react!,
    svelte: agentManifest.peerDependencies!.svelte!,
    vite: requiredDependency(await readManifest(join(repoRoot, "fixtures/consumer/vite-hub/package.json")), "vite"),
    "vite-doctor": await installedVersion(join(repoRoot, "packages/vite-hub/node_modules/vite-doctor/package.json")),
    vitest: agentManifest.peerDependencies!.vitest!,
    vue: await installedVersion(join(repoRoot, "packages/agent/node_modules/vue/package.json")),
  }
  const args = Object.entries(peers).map(([name, version]) => `${name}@${version}`)
  await run("corepack", ["pnpm", "add", "--save-dev", "--ignore-scripts", ...args], appDir)
  return peers
}

async function typecheckPackageExports(packageName: string, runnerDir: string, includeOptionalPeers: boolean) {
  const manifest = await readManifest(join(runnerDir, "node_modules", ...packageName.split("/"), "package.json"))
  const declaredTypes = packageTypeDependencies(manifest)
  const modules = publicPackageExportContracts
    .filter(contract =>
      contract.packageName === packageName
      && isJavaScriptModule(contract.target)
      && (includeOptionalPeers || contract.optionalDeclarationPeers.length === 0),
    )
    .map((contract, index) => ({ contract, index }))
  const groups = Map.groupBy(modules, ({ contract }) => {
    const isolation = contract.specifier.endsWith("/virtual") ? contract.specifier : "shared"
    return `${usesNodeDeclarationTypes(contract)}:${usesCloudflareHost(contract)}:${isolation}`
  })
  await settled([...groups.values()].map(async (group) => {
    const diagnostics = await packageModulesDiagnostics(
      packageName,
      runnerDir,
      group,
      usesCloudflareHost(group[0]!.contract),
      declaredTypes,
    )
    expect(
      diagnostics.map(diagnostic => diagnostic.text).join(""),
      `${packageName} should expose valid declarations with its own dependency closure: ${group.map(({ contract }) => contract.specifier).join(", ")}`,
    ).toBe("")
  }))
}

function usesCloudflareHost(contract: (typeof publicPackageExportContracts)[number]) {
  return contract.specifier.endsWith("/cloudflare/state")
}

function packageModuleDiagnostics(
  packageName: string,
  runnerDir: string,
  contract: (typeof publicPackageExportContracts)[number],
  index: number,
  withCloudflareHost: boolean,
  declaredTypes: readonly string[] = [],
  includeDependencyDiagnostics = false,
) {
  return packageModulesDiagnostics(packageName, runnerDir, [{ contract, index }], withCloudflareHost, declaredTypes, includeDependencyDiagnostics)
}

async function packageModulesDiagnostics(
  packageName: string,
  runnerDir: string,
  modules: readonly { contract: (typeof publicPackageExportContracts)[number], index: number }[],
  withCloudflareHost: boolean,
  declaredTypes: readonly string[] = [],
  includeDependencyDiagnostics = false,
) {
  const nodeDeclarationTypes = new Set(modules.map(({ contract }) => usesNodeDeclarationTypes(contract)))
  if (nodeDeclarationTypes.size !== 1) throw new Error(`${packageName} modules must share one declaration types configuration`)
  const ambientModules: Record<string, readonly string[]> = {
    "@vite-hub/blob": ["#vitehub/blob/config"],
    "@vite-hub/database": ["#vitehub/database/schema", "#vitehub/database/databases", "#vitehub/database/migrations", "#vitehub/database/definition-defaults"],
    "@vite-hub/env": ["#vitehub/env/public", "#vitehub/env/server"],
    "@vite-hub/kv": ["#vitehub/kv/config"],
  }
  const rootNames: string[] = []
  for (const { contract, index } of modules) {
    const ambientModuleSpecifiers = contract.specifier === `${packageName}/virtual`
      ? ambientModules[packageName] || []
      : []
    const source = [
      `import type * as PackageExport from ${JSON.stringify(contract.specifier)}`,
      "declare const packageExport: typeof PackageExport",
      "void packageExport",
      ...ambientModuleSpecifiers.map((specifier, ambientIndex) => [
        `import type * as AmbientModule${ambientIndex} from ${JSON.stringify(specifier)}`,
        `void (undefined as unknown as typeof AmbientModule${ambientIndex})`,
      ].join("\n")),
    ].join("\n")
    const sourcePath = join(runnerDir, `export-${index}.ts`)
    await writeFile(sourcePath, `${source}\n`, "utf8")
    rootNames.push(sourcePath)
  }
  let hostTypesPath: string | undefined
  if (withCloudflareHost) {
    hostTypesPath = join(runnerDir, "cloudflare-workers.d.ts")
    await writeFile(hostTypesPath, [
      "export class DurableObject<Env = unknown> {",
      "  protected ctx: unknown",
      "  protected env: Env",
      "  constructor(ctx: unknown, env: Env)",
      "}",
      "",
    ].join("\n"), "utf8")
    rootNames.push(hostTypesPath)
  }
  const paths: ts.CompilerOptions["paths"] = {}
  if (hostTypesPath) {
    paths["cloudflare:workers"] = [hostTypesPath]
  }
  const typeDependencies = await packageTypeDependenciesFrom(runnerDir, packageName, declaredTypes)
  const options: ts.CompilerOptions = {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true,
    paths,
    skipLibCheck: false,
    strict: true,
    target: ts.ScriptTarget.ESNext,
    typeRoots: typeDependencies.roots,
    types: [...new Set([
      ...(nodeDeclarationTypes.has(true) ? ["node"] : []),
      ...declaredTypes.map(dependency => dependency.replace(/^@types\//, "")),
    ])],
  }
  const program: DeclarationProgram = {
    displayDirectory: runnerDir,
    options,
    packageName: includeDependencyDiagnostics ? undefined : packageName,
    rootNames,
  }
  const { stdout } = await run(process.execPath, [declarationDiagnosticsScript, JSON.stringify(program)], process.cwd())
  return JSON.parse(stdout) as DeclarationDiagnostic[]
}

async function packageTypeDependenciesFrom(runnerDir: string, packageName: string, declaredTypes: readonly string[] = []) {
  const packageManifestPath = await realpath(join(runnerDir, "node_modules", ...packageName.split("/"), "package.json"))
  const requireFromPackage = createRequire(packageManifestPath)
  const declarations = await Promise.all(declaredTypes.map(async (dependency) => {
    const dependencyManifestPath = requireFromPackage.resolve(`${dependency}/package.json`)
    const dependencyManifest = await readManifest(dependencyManifestPath)
    if (!dependencyManifest.types) throw new Error(`${dependency} must declare its types entry`)
    return dirname(dirname(dependencyManifestPath))
  }))
  return {
    roots: [...new Set([
      join(runnerDir, "node_modules/@types"),
      resolve(runnerDir, "../../node_modules/@types"),
      ...declarations,
    ])],
  }
}

describe("published declaration diagnostics", () => {
  it("keeps the S3 client and upload helper on the workspace versions", async () => {
    const config = await workspaceConfig({})
    for (const name of ["client-s3", "lib-storage"]) {
      const version = await installedVersion(join(repoRoot, `packages/blob/node_modules/@aws-sdk/${name}/package.json`))
      expect(config).toContain(`"@aws-sdk/${name}": "${version}"`)
    }
  })

  it("uses packed optional workspace peers in mixed fixtures only", async () => {
    const specs = {
      "@vite-hub/agent": "file:agent.tgz",
      "@vite-hub/workspace": "file:workspace.tgz",
      "@vite-hub/shell": "file:shell.tgz",
    }
    const mixed = await workspaceDependencyClosure("@vite-hub/agent", specs, new Map(), "@emulators/ai")
    const absent = await workspaceDependencyClosure("@vite-hub/agent", specs, new Map())
    expect(mixed).toContain("@vite-hub/shell")
    expect(absent).not.toContain("@vite-hub/shell")
  })

  it("keeps Vite Doctor's TypeScript ESLint packages on the workspace versions", async () => {
    const config = await workspaceConfig({})
    const doctor = createRequire(await realpath(join(repoRoot, "packages/vite-hub/node_modules/vite-doctor/package.json")))
    for (const name of ["parser", "scope-manager", "visitor-keys"]) {
      const dependency = `@typescript-eslint/${name}`
      const version = await installedVersion(doctor.resolve(`${dependency}/package.json`))
      expect(config).toContain(`"vite-doctor>${dependency}": "${version}"`)
    }
  })

  it("resolves the Svelte SDK under its framework condition", async () => {
    await assertResolution(join(repoRoot, "packages/agent"), ["@ai-sdk/svelte"], true)
  })

  it("probes optional peers that only export subpaths", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-peer-probe-"))
    const probe = optionalPeerProbes[optionalPeers.indexOf("@tiptap/pm")]!
    try {
      await assertResolution(root, [probe], false)
      await mkdir(join(root, "node_modules/@tiptap"), { recursive: true })
      await symlink(await realpath(join(repoRoot, "packages/ui/node_modules/@tiptap/pm")), join(root, "node_modules/@tiptap/pm"), "dir")
      await assertResolution(root, [probe], true)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("reports package diagnostics without adopting dependency diagnostics", () => {
    expect(isPackageDeclarationFile("/consumer/node_modules/@vite-hub/ui/dist/index.d.ts", "@vite-hub/ui")).toBe(true)
    expect(isPackageDeclarationFile("/consumer/node_modules/@comark/vue/dist/index.d.ts", "@vite-hub/ui")).toBe(false)
    expect(isPackageDeclarationFile("/consumer/export.ts", "@vite-hub/ui")).toBe(true)
  })

  it("keeps declared type dependencies visible from a packed pnpm package", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-packed-types-"))
    const packageRoot = join(root, "node_modules/.pnpm/@vite-hub+queue@0.0.1/node_modules/@vite-hub/queue")
    const packageLink = join(root, "node_modules/@vite-hub/queue")
    const nodeTypesDir = join(root, "node_modules/@types/node")
    const typesDir = join(root, "node_modules/.pnpm/@vite-hub+queue@0.0.1/node_modules/@types/ws")
    const dependencies = packageTypeDependencies({
      dependencies: { "@types/ws": "^8.18.1", ws: "^8.21.0" },
    })
    expect(dependencies).toEqual(["@types/ws"])

    try {
      await Promise.all([
        mkdir(join(packageRoot, "dist"), { recursive: true }),
        mkdir(dirname(packageLink), { recursive: true }),
        mkdir(nodeTypesDir, { recursive: true }),
        mkdir(typesDir, { recursive: true }),
      ])
      await Promise.all([
        writeFile(join(packageRoot, "package.json"), JSON.stringify({ name: "@vite-hub/queue", types: "dist/index.d.ts" })),
        writeFile(join(packageRoot, "dist/index.d.ts"), '/// <reference types="ws" />\nexport type { WebSocket as Socket } from "ws"\n'),
        writeFile(join(nodeTypesDir, "package.json"), JSON.stringify({ name: "@types/node", types: "index.d.ts" })),
        writeFile(join(nodeTypesDir, "index.d.ts"), "export {}\n"),
        writeFile(join(typesDir, "package.json"), JSON.stringify({ name: "@types/ws", types: "index.d.ts" })),
        writeFile(join(typesDir, "index.d.ts"), "export type WebSocket = MissingReadyState\n"),
        symlink(packageRoot, packageLink, "dir"),
      ])

      const contract = publicPackageExportContracts.find(item => item.specifier === "@vite-hub/queue")
      expect(contract).toBeDefined()
      const diagnostics = await packageModuleDiagnostics("@vite-hub/queue", root, contract!, 0, false, dependencies, true)
      expect(diagnostics.filter(diagnostic => diagnostic.code === 2688)).toEqual([])
      expect(diagnostics.filter(diagnostic => diagnostic.code === 7016)).toEqual([])
      expect(diagnostics.filter(diagnostic => diagnostic.code === 2304).map(diagnostic => diagnostic.fileName)).toContain(
        join(typesDir, "index.d.ts"),
      )
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("keeps other runtime peers while omitting a declaration-only peer", () => {
    const withoutVite = declarationPeerAbsentRuntimeContracts("vite")
    const withoutNuxtUi = declarationPeerAbsentRuntimeContracts("@nuxt/ui")

    expect(withoutVite.map(contract => contract.specifier)).toContain("@vite-hub/kv/vite")
    expect(withoutVite.map(contract => contract.specifier)).not.toContain("@vite-hub/ui/vite")
    expect(withoutVite.map(contract => contract.specifier)).not.toContain("vite-hub/ui/vite")
    expect(withoutNuxtUi.map(contract => contract.specifier)).not.toContain("@vite-hub/ui/vite")
    expect(withoutNuxtUi.map(contract => contract.specifier)).not.toContain("vite-hub/ui/vite")

    const fixtureSpecs = mixedPeerFixtureSpecs(
      "@vite-hub/ui",
      "vite",
      ["ai"],
      ["ai", "@nuxt/ui", "vite"],
      {},
      { ai: "1.0.0", "@nuxt/ui": "1.0.0", "@types/node": "1.0.0", evalite: "1.0.0", vite: "1.0.0" },
    )
    expect(fixtureSpecs).toMatchObject({ ai: "1.0.0", "@nuxt/ui": "1.0.0", "@types/node": "1.0.0" })
    expect(fixtureSpecs).not.toHaveProperty("evalite")
    expect(fixtureSpecs).not.toHaveProperty("vite")

    const viteHubFixtureSpecs = mixedPeerFixtureSpecs(
      "vite-hub",
      "vite",
      [],
      ["reka-ui", "vite"],
      {},
      { "@types/node": "1.0.0", "reka-ui": "2.10.3", vite: "8.0.8" },
    )
    expect(viteHubFixtureSpecs).toMatchObject({ "@types/node": "1.0.0", "reka-ui": "2.10.3" })
    expect(viteHubFixtureSpecs).not.toHaveProperty("vite")
  })

  it("keeps feature export peers available after the facade stops declaring them", () => {
    expect(optionalContractPeers("vite-hub")).toEqual(expect.arrayContaining(["evalite", "vitest"]))
  })

  it("provides install specs for every facade feature peer", async () => {
    const manifest = await readManifest(join(repoRoot, "packages/vite-hub/package.json"))
    const peerSpecs = {
      ...await resolvedPeerDependencySpecs(manifest.peerDependencies || {}),
      ...await requiredPeerSpecs(),
      ...Object.fromEntries(optionalPeers.map(name => [name, "1.0.0"])),
    }
    const specs = Object.fromEntries(packageInfos.map(info => [info.packageName, `file:${info.name}.tgz`]))
    expect(() => mixedPeerFixtureSpecs(
      "vite-hub",
      "vite",
      [],
      [...Object.keys(manifest.peerDependencies || {}), ...optionalContractPeers("vite-hub")],
      specs,
      peerSpecs,
    )).not.toThrow()
  })

  it("provides install specs for Docs' required external peers", async () => {
    const manifest = await readManifest(join(repoRoot, "packages/docs/package.json"))
    const peers = await resolvedPeerDependencySpecs(manifest.peerDependencies || {})
    const peerSpecs = await requiredPeerSpecs()
    expect(peerSpecs).toHaveProperty("comark-ui", peers["comark-ui"])
    for (const name of Object.keys(peers)) {
      if (manifest.peerDependenciesMeta?.[name]?.optional) continue
      expect(peerSpecs, `Missing required peer spec for ${name}`).toHaveProperty(name)
    }
  })

  it("provides install specs for Workflow's optional declaration peers", async () => {
    const peerSpecs = await requiredPeerSpecs()
    const fixtureSpecs = mixedPeerFixtureSpecs(
      "@vite-hub/workflow",
      "vite",
      [],
      ["@vite-hub/database", "@workflow/builders", "openworkflow", "vite", "workflow"],
      { "@vite-hub/database": "file:database.tgz" },
      { ...peerSpecs, openworkflow: "0.9.0", vite: "8.0.8" },
    )

    expect(fixtureSpecs).toMatchObject({
      "@vite-hub/database": "file:database.tgz",
      "@workflow/builders": await installedVersion(join(repoRoot, "packages/workflow/node_modules/@workflow/builders/package.json")),
      workflow: await installedVersion(join(repoRoot, "packages/workflow/node_modules/workflow/package.json")),
    })
    expect(fixtureSpecs).not.toHaveProperty("vite")
  })

  it("provides install specs for Browser's optional declaration peers", async () => {
    const peerSpecs = await requiredPeerSpecs()
    const fixtureSpecs = mixedPeerFixtureSpecs(
      "@vite-hub/browser",
      "playwright-core",
      [],
      ["@cloudflare/playwright", "playwright-core", "vite"],
      {},
      peerSpecs,
    )

    expect(fixtureSpecs).toMatchObject({ "@cloudflare/playwright": peerSpecs["@cloudflare/playwright"] })
    expect(fixtureSpecs).not.toHaveProperty("playwright-core")
  })

  it("uses local tarballs for transitive workspace peers in mixed fixtures", async () => {
    const specs = Object.fromEntries(packageInfos.map(info => [info.packageName, `file:${info.name}.tgz`]))
    const dependencies = await workspaceDependencyClosure("@vite-hub/agent", specs, new Map(), "@emulators/ai")
    expect(dependencies.has("@vite-hub/shell")).toBe(true)
    const fixture = mixedPeerFixtureSpecs("@vite-hub/agent", "@emulators/ai", [], [...dependencies, "@emulators/ai"], specs, { "@types/node": "1.0.0" })
    expect(fixture["@vite-hub/shell"]).toBe("file:shell.tgz")
    expect(fixture).not.toHaveProperty("@emulators/ai")
    expect(await workspaceDependencyClosure("@vite-hub/agent", specs, new Map())).not.toContain("@vite-hub/shell")
    const withoutShell = await workspaceDependencyClosure("@vite-hub/agent", specs, new Map(), "@vite-hub/shell")
    expect(withoutShell.has("@vite-hub/shell")).toBe(false)
  })

  it("provides install specs for Agent's optional runtime peers", async () => {
    const peerSpecs = await requiredPeerSpecs()
    const fixtureSpecs = mixedPeerFixtureSpecs(
      "@vite-hub/agent",
      "vite",
      ["@types/json-schema", "@types/mdast"],
      ["@agntn/web", "@chat-adapter/discord", "@vercel/functions", "evalite", "vite", "zod"],
      {},
      { ...peerSpecs, evalite: "1.0.0-beta.16", vite: "8.0.8" },
    )

    expect(fixtureSpecs).toMatchObject({
      "@agntn/web": peerSpecs["@agntn/web"],
      "@chat-adapter/discord": peerSpecs["@chat-adapter/discord"],
      "@vercel/functions": peerSpecs["@vercel/functions"],
      zod: expect.any(String),
    })
    expect(fixtureSpecs).not.toHaveProperty("vite")
  })

  it("resolves mixed fixture peers from their package catalogs", async () => {
    const manifest = await readManifest(join(repoRoot, "packages/blob/package.json"))
    const declaredPeers = Object.keys(manifest.peerDependencies || {})
    const peerSpecs = await resolvedPeerDependencySpecs(manifest.peerDependencies || {})
    const fixtureSpecs = mixedPeerFixtureSpecs(
      "@vite-hub/blob",
      "vite",
      [],
      declaredPeers,
      {},
      { ...peerSpecs, "@types/node": "1.0.0" },
    )

    expect(fixtureSpecs).toMatchObject({
      "@aws-sdk/client-s3": peerSpecs["@aws-sdk/client-s3"],
      "@azure/storage-blob": peerSpecs["@azure/storage-blob"],
      "@google-cloud/storage": peerSpecs["@google-cloud/storage"],
      "@types/node": "1.0.0",
    })
    expect(fixtureSpecs).not.toHaveProperty("vite")
  })

  it("keeps browser-only Vue declarations free of Node globals", () => {
    const vueContracts = publicPackageExportContracts.filter(contract => contract.subpath.endsWith("/vue"))

    expect(vueContracts.map(contract => contract.specifier)).toEqual(expect.arrayContaining([
      "@vite-hub/agent/vue",
      "@vite-hub/realtime/vue",
      "vite-hub/agent/vue",
      "vite-hub/realtime/vue",
    ]))
    expect(vueContracts.every(contract => !usesNodeDeclarationTypes(contract))).toBe(true)
  })

  it("imports runtime contracts in isolated processes", async () => {
    const guardedModule = (id: number) => `data:text/javascript,${encodeURIComponent([
      "if (globalThis.__vitehubPublicExportLoaded) throw new Error('shared process')",
      "globalThis.__vitehubPublicExportLoaded = true",
      `export const id = ${id}`,
    ].join("\n"))}`

    await importSpecifiers(tmpdir(), [guardedModule(1), guardedModule(2)])
  })

  it("fails the bundle of a lazy chunk that imports a name from an optional peer the app does not install", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-bundle-entries-"))
    const packageRoot = join(root, "node_modules/@vite-hub/example")
    try {
      await mkdir(packageRoot, { recursive: true })
      await Promise.all([
        writeFile(join(root, "package.json"), JSON.stringify({ private: true, type: "module" })),
        writeFile(join(packageRoot, "package.json"), JSON.stringify({
          imports: { "#vitehub/example/config": "./config.js" },
          name: "@vite-hub/example",
          peerDependencies: { "example-peer": "*" },
          peerDependenciesMeta: { "example-peer": { optional: true } },
          type: "module",
        })),
        writeFile(join(packageRoot, "config.js"), "export default {}\n"),
        writeFile(join(packageRoot, "static.js"), "export const load = () => import(\"./chunk.js\")\n"),
        writeFile(join(packageRoot, "chunk.js"), "import { connect } from \"example-peer/client.js\"\nexport const client = connect\n"),
        writeFile(join(packageRoot, "on-use.js"), [
          "import config from \"#vitehub/example/config\"",
          "import host from \"#vitehub/example/host\"",
          "import { DurableObject } from \"cloudflare:workers\"",
          "export const load = async () => [(await import(\"example-peer/client.js\")).connect, config, host, DurableObject]",
          "",
        ].join("\n")),
      ])
      await expect(bundleEntries(root, [join(packageRoot, "static.js")])).rejects.toThrow(/"connect" is not exported by .*example-peer/)
      await bundleEntries(root, [join(packageRoot, "on-use.js")])
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("forwards non-Cloudflare imports through the host shim", async () => {
    await importSpecifiers(tmpdir(), ["node:path"], true)
  })

  it("imports Vue i18n entries with their Vite client module", async () => {
    await importSpecifiers(join(repoRoot, "packages/vite-hub"), ["@vite-hub/i18n/vue", "vite-hub/i18n/vue"])
  })

  it("reports diagnostics reached through dependency declarations", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-declaration-diagnostics-"))
    const dependencyDir = join(root, "node_modules/@vite-hub/database/dist")
    const nodeTypesDir = join(root, "node_modules/@types/node")
    const typesDir = join(root, "node_modules/@types/example")

    try {
      await Promise.all([
        mkdir(dependencyDir, { recursive: true }),
        mkdir(nodeTypesDir, { recursive: true }),
        mkdir(typesDir, { recursive: true }),
      ])
      await Promise.all([
        writeFile(join(root, "node_modules/@vite-hub/database/package.json"), JSON.stringify({ name: "@vite-hub/database", types: "dist/index.d.ts" })),
        writeFile(join(dependencyDir, "index.d.ts"), 'import type { BrokenTypes } from "example"\nexport type BrokenDependency = MissingDependency | BrokenTypes\n'),
        writeFile(join(nodeTypesDir, "package.json"), JSON.stringify({ name: "@types/node", types: "index.d.ts" })),
        writeFile(join(nodeTypesDir, "index.d.ts"), "export {}\n"),
        writeFile(join(typesDir, "package.json"), JSON.stringify({ name: "@types/example", types: "index.d.ts" })),
        writeFile(join(typesDir, "index.d.ts"), "export type BrokenTypes = MissingTypes\n"),
      ])

      const contract = publicPackageExportContracts.find(item => item.specifier === "@vite-hub/database")
      expect(contract).toBeDefined()
      const diagnostics = await packageModuleDiagnostics(
        "@vite-hub/database",
        root,
        contract!,
        0,
        false,
        ["@types/example"],
        true,
      )
      expect(diagnostics.filter(diagnostic => diagnostic.code === 2688)).toEqual([])
      const diagnosticFiles = diagnostics
        .filter(diagnostic => diagnostic.code === 2304)
        .map(diagnostic => diagnostic.fileName)

      expect(diagnosticFiles).toEqual(expect.arrayContaining([
        join(dependencyDir, "index.d.ts"),
        join(typesDir, "index.d.ts"),
      ]))
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe.skipIf(process.env.VITEHUB_CONSUMER_CONTRACT !== "1")("public package exports from tarballs", () => {
  it("installs and exercises every classified export without workspace visibility", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-public-exports-"))
    const appDir = join(root, "consumer")
    const packDir = join(root, "packs")

    try {
      await Promise.all([mkdir(appDir, { recursive: true }), mkdir(packDir, { recursive: true })])
      const specs = await packPublicPackages(packDir)
      await writeConsumer(appDir, specs)
      await run("corepack", ["pnpm", "install", "--ignore-scripts"], appDir)

      const consumerRoot = await realpath(appDir)
      for (const info of packageInfos) {
        const packageRoot = await realpath(join(appDir, "node_modules", ...info.packageName.split("/")))
        const fromConsumer = relative(consumerRoot, packageRoot)
        expect(fromConsumer === ".." || fromConsumer.startsWith(`..${sep}`), `${info.packageName} should stay inside the consumer`).toBe(false)
        expect(packageRoot, `${info.packageName} should not resolve to a workspace package`).not.toContain(`${sep}packages${sep}${info.name}`)

        const manifest = await readManifest(join(packageRoot, "package.json"))
        for (const section of [manifest.dependencies, manifest.devDependencies, manifest.optionalDependencies, manifest.peerDependencies]) {
          for (const spec of Object.values(section || {})) {
            expect(spec, `${info.packageName} should not publish a workspace-only dependency`).not.toMatch(/^(?:catalog|workspace):/)
          }
        }
      }

      await assertResolution(appDir, optionalPeerProbes, false)
      const packedManifests = await readPackedManifests(specs)
      await exercisePackagesWithoutOptionalPeers(root, specs, packedManifests)

      const optionalPeerSpecs = await addOptionalPeers(appDir)
      const peerSpecs = { ...await requiredPeerSpecs(), ...optionalPeerSpecs }
      expect(Object.keys(optionalPeerSpecs)).toEqual(optionalPeers)
      await assertResolution(appDir, optionalPeerProbes, true)
      await settled(optionalPeers.map(optionalPeer => importPackagesWithoutDeclarationPeer(root, specs, packedManifests, optionalPeer, peerSpecs)))
      const presentPeerContracts = publicPackageExportContracts.filter(isNodeImportable)
      const presentCloudflareContracts = presentPeerContracts.filter(contract => contract.specifier.endsWith("/cloudflare/state"))
      await settled([
        importSpecifiers(appDir, presentPeerContracts
          .filter(contract => !presentCloudflareContracts.includes(contract))
          .map(contract => contract.specifier)),
        importSpecifiers(appDir, presentCloudflareContracts.map(contract => contract.specifier), true),
      ])
      const clones = Array.from(
        { length: Math.min(parallelism, packageInfos.length) - 1 },
        (_, index) => join(root, `consumer-${index + 1}`),
      )
      await settled(clones.map(cloneDir => cloneConsumer(appDir, cloneDir)))
      await importPackagesWithoutRootFallback([appDir, ...clones], true)
      const staticContracts = publicPackageExportContracts.filter(contract => contract.kind === "static-asset")
      const resolved = await resolveSpecifiers(appDir, staticContracts.map(contract => contract.specifier))
      for (const [index, url] of resolved.entries()) {
        const contract = staticContracts[index]!
        const path = fileURLToPath(url)
        expect(existsSync(path), `${contract.specifier} should resolve from the installed package`).toBe(true)
        expect((await readFile(path)).byteLength, `${contract.specifier} should not publish an empty asset`).toBeGreaterThan(0)
      }

      for (const contract of publicPackageBinContracts) {
        const packageRoot = await realpath(join(appDir, "node_modules", ...contract.packageName.split("/")))
        const result = await run(process.execPath, [join(packageRoot, contract.target), "--help"], appDir)
        const usage = contract.packageName === "@vite-hub/codemods" ? "Usage: npx @vite-hub/codemods" : "Usage: vitehub"
        expect(result.stdout, `${contract.packageName} ${contract.binName} should print help`).toContain(usage)
        expect(result.stderr).toBe("")
      }
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
    if (scratchBundleFailures.length) throw new Error(`SCRATCH ${scratchBundleFailures.length} packages\n${scratchBundleFailures.join("\n")}`)
  }, 1_800_000)
})

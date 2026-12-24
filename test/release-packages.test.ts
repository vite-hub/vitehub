import { execFile, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { promisify } from "node:util"
import { gzipSync } from "node:zlib"

import { describe, expect, it, vi } from "vitest"

import {
  createReleaseArtifacts,
  inspectPublishedPackage,
  listReleasePackages,
  publishReleaseArtifacts,
  runReleasePackagesCLI,
  verifyReleaseArtifacts,
} from "../.github/scripts/release-packages.mjs"
import { readReleaseArtifactTarballs, resolveReleaseArtifactTarball } from "./utils/release-artifacts"
import { tempDir } from "./utils/temp-dir"

const execFileAsync = promisify(execFile)
const repoRoot = resolve(import.meta.dirname, "..")
const scriptPath = resolve(repoRoot, ".github/scripts/release-packages.mjs")
const sourceSha = "a".repeat(40)
const sourceRef = "refs/tags/v1.2.3"
const oidcEnv = { ACTIONS_ID_TOKEN_REQUEST_TOKEN: "github-request-token", ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.test/oidc?api-version=2.0" }

interface FixturePackage {
  dependencies?: string[]
  files?: Array<{ content: string, path: string, type?: string }>
  name: string
  version?: string
}

interface ReleaseEntry {
  files: string[]
  integrity: string
  name: string
  sourceManifest: string
  tarball: string
  version: string
  workspaceDependencies: string[]
}

function writeTarString(header: Buffer, offset: number, length: number, value: string) {
  header.write(value, offset, Math.min(length, Buffer.byteLength(value)), "utf8")
}

function writeTarNumber(header: Buffer, offset: number, length: number, value: number) {
  const encoded = value.toString(8).padStart(length - 1, "0")
  header.write(`${encoded}\0`, offset, length, "ascii")
}

function tarEntry(path: string, content: string, type = "0") {
  const body = Buffer.from(content)
  const header = Buffer.alloc(512)
  writeTarString(header, 0, 100, path)
  writeTarNumber(header, 100, 8, 0o644)
  writeTarNumber(header, 108, 8, 0)
  writeTarNumber(header, 116, 8, 0)
  writeTarNumber(header, 124, 12, type === "0" ? body.length : 0)
  writeTarNumber(header, 136, 12, 0)
  header.fill(32, 148, 156)
  header.write(type, 156, 1, "ascii")
  writeTarString(header, 257, 6, "ustar")
  writeTarString(header, 263, 2, "00")
  let checksum = 0
  for (const byte of header) checksum += byte
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii")
  return Buffer.concat([header, body, Buffer.alloc((512 - body.length % 512) % 512)])
}

function tarball(entries: Array<{ content: string, path: string, type?: string }>) {
  return gzipSync(Buffer.concat([
    ...entries.map(entry => tarEntry(entry.path, entry.content, entry.type)),
    Buffer.alloc(1024),
  ]), { level: 9 })
}

function packageJson(pkg: FixturePackage) {
  return JSON.stringify({
    dependencies: Object.fromEntries((pkg.dependencies || []).map(name => [name, pkg.version || "1.2.3"])),
    name: pkg.name,
    version: pkg.version || "1.2.3",
  })
}

function packageTarballName(name: string, version: string) {
  return `${name.replace(/^@/, "").replaceAll("/", "-")}-${version}.tgz`
}

async function writeArtifact(root: string, packages: FixturePackage[]) {
  const artifactRoot = join(root, "artifacts")
  await mkdir(artifactRoot, { recursive: true })
  const entries: ReleaseEntry[] = []
  for (const [index, pkg] of packages.entries()) {
    const version = pkg.version || "1.2.3"
    const members = pkg.files || [
      { content: packageJson(pkg), path: "package/package.json" },
      { content: `export const packageIndex = ${index}\n`, path: "package/dist/index.js" },
    ]
    const bytes = tarball(members)
    const name = packageTarballName(pkg.name, version)
    await writeFile(join(artifactRoot, name), bytes)
    entries.push({
      files: [...new Set(members.filter(member => (member.type || "0") === "0").map(member => member.path))].toSorted(),
      integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
      name: pkg.name,
      sourceManifest: `packages/${pkg.name.split("/").at(-1)}/package.json`,
      tarball: name,
      version,
      workspaceDependencies: [...(pkg.dependencies || [])].toSorted(),
    })
  }
  const manifest = { packages: entries, schemaVersion: 1, source: { repository: "https://github.com/vite-hub/vitehub", sha: sourceSha } }
  const manifestPath = join(artifactRoot, "release-manifest.json")
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  return { artifactRoot, manifest, manifestPath }
}

async function rewriteManifest(manifestPath: string, change: (manifest: any) => void) {
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"))
  change(manifest)
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  return manifest
}

async function replaceTarball(manifestPath: string, packageIndex: number, bytes: Buffer, files?: string[]) {
  const manifest = await rewriteManifest(manifestPath, (value) => {
    value.packages[packageIndex].integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`
    if (files) value.packages[packageIndex].files = files.toSorted()
  })
  await writeFile(join(dirname(manifestPath), manifest.packages[packageIndex].tarball), bytes)
}

async function writeWorkspace(root: string, packages: FixturePackage[]) {
  await writeFile(join(root, "package.json"), JSON.stringify({ packageManager: "pnpm@10.33.0", private: true }))
  await writeFile(join(root, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n")
  for (const pkg of packages) {
    const directory = join(root, "packages", pkg.name.split("/").at(-1)!)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, "index.js"), `export default ${JSON.stringify(pkg.name)}\n`)
    await writeFile(join(directory, "package.json"), `${JSON.stringify({
      dependencies: Object.fromEntries((pkg.dependencies || []).map(name => [name, pkg.version || "1.2.3"])),
      files: ["index.js", "package.json"],
      name: pkg.name,
      version: pkg.version || "1.2.3",
    }, null, 2)}\n`)
  }
}

function response(status: number, body?: unknown) {
  return { json: async () => body, ok: status >= 200 && status < 300, status }
}

function statement(predicateType: string, pkg: ReleaseEntry, predicate: unknown) {
  const subject = [{
    digest: { sha512: Buffer.from(pkg.integrity.slice("sha512-".length), "base64").toString("hex") },
    name: `pkg:npm/${pkg.name.replace(/^@/, "%40")}@${pkg.version}`,
  }]
  return {
    bundle: { dsseEnvelope: { payload: Buffer.from(JSON.stringify({ predicate, predicateType, subject })).toString("base64url") } },
    predicateType,
  }
}

function verifiedRegistryEntry(pkg: ReleaseEntry, tag = "latest") {
  const attestations = [
    statement("https://github.com/npm/attestation/tree/main/specs/publish/v0.1", pkg, {
      name: pkg.name,
      registry: "https://registry.npmjs.org",
      version: pkg.version,
    }),
    statement("https://slsa.dev/provenance/v1", pkg, {
      buildDefinition: {
        externalParameters: { workflow: { path: ".github/workflows/release.yml", ref: sourceRef, repository: "https://github.com/vite-hub/vitehub" } },
        resolvedDependencies: [{
          digest: { gitCommit: sourceSha },
          uri: `git+https://github.com/vite-hub/vitehub@${sourceRef}`,
        }],
      },
    }),
  ]
  return { attestations, integrity: pkg.integrity, tag, version: pkg.version }
}

function fakeRegistryRuntime(packages: ReleaseEntry[], initial = new Map<string, ReturnType<typeof verifiedRegistryEntry>>()) {
  const state = initial
  const distTags = new Map([...initial].map(([name, entry]) => [name, { tag: entry.tag, version: entry.version }]))
  const calls: Array<{ args: string[], command: string, cwd?: string, timeout?: number }> = []
  const events: string[] = []
  let failPublish: string | undefined
  let publishError = ""
  let existing: ReturnType<typeof verifiedRegistryEntry> | undefined
  let failAudit = false
  let installFailures = 0
  let auditFailures = 0
  const unattested = new Set<string>()
  const absentFromNpm = new Set<string>()
  const untrusted = new Set<string>()
  const oidcRequests: Array<{ authorization?: string, method?: string, url: string }> = []
  let sleeps = 0
  const byTarball = new Map(packages.map(pkg => [pkg.tarball, pkg]))
  const runtime = {
    exec: async (command: string, args: string[], options: { cwd?: string, timeout?: number } = {}) => {
      calls.push({ args: [...args], command, cwd: options.cwd, timeout: options.timeout })
      if (command === "npm" && args[0] === "install" && installFailures > 0) {
        installFailures--
        throw new Error("npm error code ETARGET")
      }
      if (command === "npm" && args[0] === "audit") {
        events.push("audit")
        if (auditFailures > 0) {
          auditFailures--
          throw new Error("npm error code E404")
        }
        if (failAudit) throw new Error("signature audit failed")
      }
      if (command === "npm" && args[0] === "publish" && !args.includes("--dry-run")) {
        const pkg = byTarball.get(args[1]!.slice(2))!
        if (pkg.name === failPublish) {
          if (existing) {
            state.set(pkg.name, existing)
            distTags.set(pkg.name, { tag: existing.tag, version: existing.version })
          }
          throw new Error(publishError || `publish failed for ${pkg.name}`)
        }
        const tag = args[args.indexOf("--tag") + 1]!
        const entry = verifiedRegistryEntry(pkg, tag)
        if (unattested.has(pkg.name)) entry.attestations = []
        state.set(pkg.name, entry)
        distTags.set(pkg.name, { tag, version: pkg.version })
      }
      return { stderr: "", stdout: "" }
    },
    env: oidcEnv,
    fetch: async (input: string, init: { headers?: Record<string, string>, method?: string } = {}) => {
      const url = new URL(input)
      if (url.origin === "https://token.actions.test") {
        oidcRequests.push({ authorization: init.headers?.authorization, method: init.method, url: url.href })
        return response(200, { value: "github-id-token" })
      }
      if (url.pathname.startsWith("/-/npm/v1/oidc/token/exchange/package/")) {
        oidcRequests.push({ authorization: init.headers?.authorization, method: init.method, url: url.href })
        const name = decodeURIComponent(url.pathname.slice("/-/npm/v1/oidc/token/exchange/package/".length))
        return untrusted.has(name) ? response(404, { message: "No matching trusted publisher" }) : response(201, { token: "npm-publish-token" })
      }
      for (const pkg of packages) {
        const encoded = encodeURIComponent(pkg.name)
        const entry = state.get(pkg.name)
        if (url.href === `https://registry.npmjs.org/${encoded}/${pkg.version}`) {
          return entry
            ? response(200, { dist: { attestations: { url: `https://registry.npmjs.org/-/npm/v1/attestations/${encoded}@${pkg.version}` }, integrity: entry.integrity } })
            : response(404)
        }
        if (url.href === `https://registry.npmjs.org/${encoded}`) {
          if (absentFromNpm.has(pkg.name)) return response(404)
          const tagged = distTags.get(pkg.name)
          return response(200, { "dist-tags": tagged ? { [tagged.tag]: tagged.version } : {} })
        }
        if (url.href === `https://registry.npmjs.org/-/npm/v1/attestations/${encoded}@${pkg.version}`) {
          if (entry) events.push(`verified:${pkg.name}`)
          return response(200, { attestations: entry?.attestations || [] })
        }
      }
      throw new Error(`Unexpected registry request: ${url.href}`)
    },
    sleep: async () => { sleeps++ },
  }
  return {
    calls,
    events,
    getSleeps: () => sleeps,
    oidcRequests,
    runtime,
    setAbsentFromNpm: (name: string) => { absentFromNpm.add(name) },
    setUntrusted: (name: string) => { untrusted.add(name) },
    setFailAudit: (value = true) => { failAudit = value },
    setFailPublish: (name?: string, message = "", entry?: ReturnType<typeof verifiedRegistryEntry>) => {
      failPublish = name
      publishError = message
      existing = entry
    },
    setAuditFailures: (count: number) => { auditFailures = count },
    setUnattested: (name: string) => { unattested.add(name) },
    setInstallFailures: (count: number) => { installFailures = count },
    setDistTag: (name: string, tag: string, version: string) => distTags.set(name, { tag, version }),
    state,
  }
}

describe("release package artifacts", () => {
  it("packs twice, produces canonical stable bytes, and verifies the workspace graph", async () => {
    const root = await tempDir("vitehub-release-pack-")
    await writeWorkspace(root, [
      { name: "@vite-hub/runtime" },
      { dependencies: ["@vite-hub/runtime"], name: "@vite-hub/app" },
    ])

    const manifestPath = await createReleaseArtifacts({
      output: join(root, ".release/npm"),
      reproductionDelayMs: 1,
      sourceSha,
      verifyReproducible: true,
      workspace: root,
    })
    const source = await readFile(manifestPath, "utf8")
    const manifest = JSON.parse(source)

    expect(source).toBe(`${JSON.stringify(manifest, null, 2)}\n`)
    expect(manifest.packages.map((pkg: ReleaseEntry) => pkg.name)).toEqual(["@vite-hub/runtime", "@vite-hub/app"])
    expect(manifest.packages[1].workspaceDependencies).toEqual(["@vite-hub/runtime"])
    await expect(verifyReleaseArtifacts({ manifestPath, sourceSha, workspace: root })).resolves.toMatchObject({ releaseVersion: "1.2.3" })
  }, 30_000)

  it("rejects pre-existing and symlinked outputs", async () => {
    const root = await tempDir("vitehub-release-output-")
    await writeWorkspace(root, [{ name: "@vite-hub/runtime" }])
    const existing = join(root, "existing")
    await mkdir(existing)
    await expect(createReleaseArtifacts({ output: existing, sourceSha, workspace: root })).rejects.toThrow("already exists")

    const target = join(root, "target")
    const link = join(root, "link")
    await mkdir(target)
    await symlink(target, link, "dir")
    await expect(createReleaseArtifacts({ output: link, sourceSha, workspace: root })).rejects.toThrow("already exists")
  })

  it("removes owned staging after a pack command failure", async () => {
    const root = await tempDir("vitehub-release-pack-failure-")
    await writeWorkspace(root, [{ name: "@vite-hub/runtime" }])
    const output = join(root, ".release/npm")
    const runtime = {
      exec: async () => { throw new Error("pack failed") },
      fetch,
      sleep: async () => {},
    }

    await expect(createReleaseArtifacts({ output, runtime, sourceSha, workspace: root })).rejects.toThrow("pack failed")
    await expect(lstat(output)).rejects.toMatchObject({ code: "ENOENT" })
    expect((await readdir(dirname(output))).filter(name => name.startsWith("npm.tmp-"))).toEqual([])
  })

  it("excludes private packages from the ordered release set", async () => {
    const root = await tempDir("vitehub-release-graph-")
    await writeWorkspace(root, [
      { name: "@vite-hub/a" },
      { name: "@vite-hub/private" },
    ])
    const privatePath = join(root, "packages/private/package.json")
    const privateManifest = JSON.parse(await readFile(privatePath, "utf8"))
    privateManifest.private = true
    await writeFile(privatePath, JSON.stringify(privateManifest))
    await expect(listReleasePackages(root)).resolves.toMatchObject([{ name: "@vite-hub/a" }])
  })

  it("rejects a public package dependency cycle", async () => {
    const root = await tempDir("vitehub-release-cycle-")
    await writeWorkspace(root, [
      { dependencies: ["@vite-hub/b"], name: "@vite-hub/a" },
      { dependencies: ["@vite-hub/a"], name: "@vite-hub/b" },
    ])
    await expect(listReleasePackages(root)).rejects.toThrow("Circular public package dependency")
  })

  it("packs and verifies an optional peer back to its consumer", async () => {
    const root = await tempDir("vitehub-release-optional-peer-")
    await writeWorkspace(root, [
      { dependencies: ["@vite-hub/env"], name: "@vite-hub/agent" },
      { name: "@vite-hub/env" },
    ])
    const envPath = join(root, "packages/env/package.json")
    const envManifest = JSON.parse(await readFile(envPath, "utf8"))
    envManifest.peerDependencies = { "@vite-hub/agent": "^1.2.3" }
    envManifest.peerDependenciesMeta = { "@vite-hub/agent": { optional: true } }
    await writeFile(envPath, JSON.stringify(envManifest))

    await expect(listReleasePackages(root)).resolves.toMatchObject([
      { name: "@vite-hub/env", workspaceDependencies: [] },
      { name: "@vite-hub/agent", workspaceDependencies: ["@vite-hub/env"] },
    ])
    const manifestPath = await createReleaseArtifacts({
      output: join(root, ".release/npm"), sourceSha, workspace: root,
    })
    await expect(verifyReleaseArtifacts({ manifestPath, sourceSha, workspace: root }))
      .resolves.toMatchObject({ releaseVersion: "1.2.3" })

    envManifest.dependencies = { "@vite-hub/agent": "1.2.3" }
    await writeFile(envPath, JSON.stringify(envManifest))
    await expect(listReleasePackages(root)).rejects.toThrow("Circular public package dependency")
    delete envManifest.dependencies
    envManifest.peerDependenciesMeta["@vite-hub/agent"].optional = false
    await writeFile(envPath, JSON.stringify(envManifest))
    await expect(listReleasePackages(root)).rejects.toThrow("Circular public package dependency")
  }, 30_000)

  it.each([
    ["missing member", [{ content: packageJson({ name: "@vite-hub/runtime" }), path: "package/package.json" }]],
    ["extra member", [
      { content: packageJson({ name: "@vite-hub/runtime" }), path: "package/package.json" },
      { content: "ok", path: "package/dist/index.js" },
      { content: "extra", path: "package/extra.js" },
    ]],
    ["duplicate member", [
      { content: packageJson({ name: "@vite-hub/runtime" }), path: "package/package.json" },
      { content: "one", path: "package/dist/index.js" },
      { content: "two", path: "package/dist/index.js" },
    ]],
    ["symlink member", [
      { content: packageJson({ name: "@vite-hub/runtime" }), path: "package/package.json" },
      { content: "", path: "package/dist/index.js", type: "2" },
    ]],
    ["absolute member", [
      { content: packageJson({ name: "@vite-hub/runtime" }), path: "package/package.json" },
      { content: "bad", path: "/package/dist/index.js" },
    ]],
    ["parent traversal member", [
      { content: packageJson({ name: "@vite-hub/runtime" }), path: "package/package.json" },
      { content: "bad", path: "package/../escape.js" },
    ]],
  ])("rejects an actual tar archive with a %s", async (_name, members) => {
    const root = await tempDir("vitehub-release-tar-")
    const artifact = await writeArtifact(root, [{ name: "@vite-hub/runtime" }])
    const bytes = tarball(members)
    await replaceTarball(artifact.manifestPath, 0, bytes)
    await expect(verifyReleaseArtifacts({ manifestPath: artifact.manifestPath, sourceSha })).rejects.toThrow(/Tarball|tarball/)
  })

  it("rejects corrupt gzip, missing and extra tarballs, and symlinked tarballs", async () => {
    const root = await tempDir("vitehub-release-files-")
    const corrupt = await writeArtifact(join(root, "corrupt"), [{ name: "@vite-hub/runtime" }])
    await replaceTarball(corrupt.manifestPath, 0, Buffer.from("not gzip"))
    await expect(verifyReleaseArtifacts({ manifestPath: corrupt.manifestPath, sourceSha })).rejects.toThrow("Invalid or oversized gzip")

    const missing = await writeArtifact(join(root, "missing"), [{ name: "@vite-hub/runtime" }])
    await unlink(join(missing.artifactRoot, missing.manifest.packages[0].tarball))
    await expect(verifyReleaseArtifacts({ manifestPath: missing.manifestPath, sourceSha })).rejects.toThrow("unlisted entries")

    const extra = await writeArtifact(join(root, "extra"), [{ name: "@vite-hub/runtime" }])
    await writeFile(join(extra.artifactRoot, "extra.tgz"), "extra")
    await expect(verifyReleaseArtifacts({ manifestPath: extra.manifestPath, sourceSha })).rejects.toThrow("unlisted entries")

    const linked = await writeArtifact(join(root, "linked"), [{ name: "@vite-hub/runtime" }])
    const packagePath = join(linked.artifactRoot, linked.manifest.packages[0].tarball)
    const target = join(root, "target.tgz")
    await cp(packagePath, target)
    await unlink(packagePath)
    await symlink(target, packagePath)
    await expect(verifyReleaseArtifacts({ manifestPath: linked.manifestPath, sourceSha })).rejects.toThrow("Unexpected release artifact entry")
  })

  it.each([
    ["dependencies", "https://pkg.pr.new/onmax/ai-harnesses/ai-harnesses@abc"],
    ["dependencies", "http://example.com/pkg.tgz"],
    ["optionalDependencies", "git+https://github.com/onmax/ai-harnesses.git"],
    ["peerDependencies", "github:onmax/ai-harnesses"],
    ["dependencies", "file:../ai-harnesses"],
  ])("rejects a packed %s specifier %s", async (section, specifier) => {
    const root = await tempDir("vitehub-release-url-dependency-")
    const content = JSON.stringify({ [section]: { "ai-harnesses": specifier }, name: "@vite-hub/agent", version: "1.2.3" })
    const { manifestPath } = await writeArtifact(root, [{ files: [{ content, path: "package/package.json" }], name: "@vite-hub/agent" }])

    await expect(verifyReleaseArtifacts({ manifestPath, sourceSha }))
      .rejects.toThrow(`Packed ${section} specifier for @vite-hub/agent -> ai-harnesses is ${specifier}`)
  })

  it.each(["0.1.0-beta.14", "4.45.0", "=1.2.3", "= 1.2.3"])("rejects an exact packed peer %s", async (specifier) => {
    const root = await tempDir("vitehub-release-exact-peer-")
    const content = JSON.stringify({ name: "@vite-hub/agent", peerDependencies: { "@ui-sdk/vue": specifier }, version: "1.2.3" })
    const { manifestPath } = await writeArtifact(root, [{ files: [{ content, path: "package/package.json" }], name: "@vite-hub/agent" }])

    await expect(verifyReleaseArtifacts({ manifestPath, sourceSha }))
      .rejects.toThrow(`Packed peerDependencies specifier for @vite-hub/agent -> @ui-sdk/vue is the exact version ${specifier}. Declare a range`)
  })

  it("accepts registry specifiers and URL specifiers that installers ignore", async () => {
    const root = await tempDir("vitehub-release-registry-dependency-")
    const content = JSON.stringify({
      dependencies: { "aliased": "npm:effect@4.0.1", "effect": "4.0.1", "yaml": "^2.9.0" },
      devDependencies: { forges: "https://pkg.pr.new/danielroe/forges@abc" },
      name: "@vite-hub/agent",
      peerDependencies: { vite: "*" },
      repository: { type: "git", url: "git+https://github.com/vite-hub/vitehub.git" },
      version: "1.2.3",
    })
    const { manifestPath } = await writeArtifact(root, [{ files: [{ content, path: "package/package.json" }], name: "@vite-hub/agent" }])

    await expect(verifyReleaseArtifacts({ manifestPath, sourceSha })).resolves.toMatchObject({ releaseVersion: "1.2.3" })
  })

  it("rejects symlinked and oversized manifests before parsing", async () => {
    const root = await tempDir("vitehub-release-manifest-file-")
    const artifact = await writeArtifact(root, [{ name: "@vite-hub/runtime" }])
    const linkedManifest = join(root, "linked-manifest.json")
    await symlink(artifact.manifestPath, linkedManifest)
    await expect(verifyReleaseArtifacts({ manifestPath: linkedManifest, sourceSha })).rejects.toThrow("not a regular file")

    const oversizedManifest = join(root, "oversized-manifest.json")
    await writeFile(oversizedManifest, Buffer.alloc(2 * 1024 * 1024 + 1))
    await expect(verifyReleaseArtifacts({ manifestPath: oversizedManifest, sourceSha })).rejects.toThrow("exceeds")
  })

  it("rejects manifest tampering, duplicates, and workspace package or graph drift", async () => {
    const root = await tempDir("vitehub-release-manifest-")
    const packages = [
      { name: "@vite-hub/runtime" },
      { dependencies: ["@vite-hub/runtime"], name: "@vite-hub/zapp" },
    ]
    await writeWorkspace(root, packages)
    const baseline = await writeArtifact(root, packages)

    const duplicate = join(root, "duplicate")
    await cp(baseline.artifactRoot, duplicate, { recursive: true })
    await rewriteManifest(join(duplicate, "release-manifest.json"), value => value.packages.push(value.packages[0]))
    await expect(verifyReleaseArtifacts({ manifestPath: join(duplicate, "release-manifest.json"), sourceSha })).rejects.toThrow("Duplicate")

    const reordered = join(root, "reordered")
    await cp(baseline.artifactRoot, reordered, { recursive: true })
    await rewriteManifest(join(reordered, "release-manifest.json"), value => value.packages.reverse())
    await expect(verifyReleaseArtifacts({ manifestPath: join(reordered, "release-manifest.json"), sourceSha })).rejects.toThrow("must precede")

    const missing = join(root, "missing-package")
    await cp(baseline.artifactRoot, missing, { recursive: true })
    await rewriteManifest(join(missing, "release-manifest.json"), value => value.packages.pop())
    await unlink(join(missing, baseline.manifest.packages[1].tarball))
    await expect(verifyReleaseArtifacts({ manifestPath: join(missing, "release-manifest.json"), sourceSha, workspace: root })).rejects.toThrow("package count")

    const driftedWorkspace = await tempDir("vitehub-release-drifted-")
    await cp(join(root, "package.json"), join(driftedWorkspace, "package.json"))
    await cp(join(root, "pnpm-workspace.yaml"), join(driftedWorkspace, "pnpm-workspace.yaml"))
    await cp(join(root, "packages"), join(driftedWorkspace, "packages"), { recursive: true })
    const appManifestPath = join(driftedWorkspace, "packages/zapp/package.json")
    const appManifest = JSON.parse(await readFile(appManifestPath, "utf8"))
    delete appManifest.dependencies
    await writeFile(appManifestPath, JSON.stringify(appManifest))
    await expect(verifyReleaseArtifacts({ manifestPath: baseline.manifestPath, sourceSha, workspace: driftedWorkspace })).rejects.toThrow("dependencies do not match")

    const extraWorkspace = await tempDir("vitehub-release-extra-")
    await writeWorkspace(extraWorkspace, [...packages, { name: "@vite-hub/extra" }])
    await expect(verifyReleaseArtifacts({ manifestPath: baseline.manifestPath, sourceSha, workspace: extraWorkspace })).rejects.toThrow("package count")
  })

  it.each([
    ["integrity", (value: any) => { value.packages[0].integrity = `sha512-${Buffer.alloc(64, 1).toString("base64")}` }],
    ["files", (value: any) => { value.packages[0].files = ["package/missing.js", "package/package.json"] }],
    ["dependency list", (value: any) => { value.packages[1].workspaceDependencies = [] }],
    ["source SHA", (value: any) => { value.source.sha = "b".repeat(40) }],
    ["source path escape", (value: any) => { value.packages[0].sourceManifest = "../package.json" }],
    ["tarball path escape", (value: any) => { value.packages[0].tarball = "../package.tgz" }],
    ["duplicate name", (value: any) => { value.packages[1].name = value.packages[0].name }],
    ["duplicate source manifest", (value: any) => { value.packages[1].sourceManifest = value.packages[0].sourceManifest }],
    ["duplicate tarball", (value: any) => { value.packages[1].tarball = value.packages[0].tarball }],
  ])("rejects %s manifest tampering", async (_name, mutate) => {
    const root = await tempDir("vitehub-release-tamper-")
    const artifact = await writeArtifact(root, [
      { name: "@vite-hub/runtime" },
      { dependencies: ["@vite-hub/runtime"], name: "@vite-hub/app" },
    ])
    await rewriteManifest(artifact.manifestPath, mutate)
    await expect(verifyReleaseArtifacts({ manifestPath: artifact.manifestPath, sourceSha })).rejects.toThrow()
  })

  it.each([
    ["name", { name: "@vite-hub/forged", version: "1.2.3" }],
    ["version", { name: "@vite-hub/runtime", version: "9.9.9" }],
  ])("rejects packed %s substitution", async (_field, identity) => {
    const root = await tempDir("vitehub-release-packed-identity-")
    const artifact = await writeArtifact(root, [{ name: "@vite-hub/runtime" }])
    const members = [
      { content: packageJson(identity), path: "package/package.json" },
      { content: "forged", path: "package/dist/index.js" },
    ]
    const bytes = tarball(members)
    await replaceTarball(artifact.manifestPath, 0, bytes, members.map(member => member.path))
    await expect(verifyReleaseArtifacts({ manifestPath: artifact.manifestPath, sourceSha })).rejects.toThrow("Packed manifest identity mismatch")
  })

  it("reuses every exact manifest tarball without invoking the pack fallback", async () => {
    const root = await tempDir("vitehub-release-reuse-")
    const artifact = await writeArtifact(root, [
      { name: "@vite-hub/runtime" },
      { name: "@vite-hub/app" },
    ])
    const previous = process.env.VITEHUB_RELEASE_MANIFEST
    process.env.VITEHUB_RELEASE_MANIFEST = artifact.manifestPath
    try {
      const releaseTarballs = readReleaseArtifactTarballs(root)
      const pack = async () => { throw new Error("pnpm pack must not run") }
      for (const pkg of artifact.manifest.packages) {
        expect(resolveReleaseArtifactTarball(releaseTarballs, pkg.name, pack)).toBe(join(artifact.artifactRoot, pkg.tarball))
      }
      expect(releaseTarballs?.size).toBe(artifact.manifest.packages.length)
    }
    finally {
      if (previous === undefined) delete process.env.VITEHUB_RELEASE_MANIFEST
      else process.env.VITEHUB_RELEASE_MANIFEST = previous
    }
  })

  it("compares trusted source membership using the release version override", async () => {
    const root = await tempDir("vitehub-release-trusted-source-")
    const packages = [{ name: "@vite-hub/runtime", version: "1.2.3" }]
    const artifact = await writeArtifact(root, packages)
    const trusted = await tempDir("vitehub-release-trusted-workspace-")
    await writeWorkspace(trusted, [{ name: "@vite-hub/runtime", version: "0.0.1" }])

    await expect(verifyReleaseArtifacts({
      manifestPath: artifact.manifestPath,
      sourceSha,
      workspace: trusted,
      workspaceVersion: "1.2.3",
    })).resolves.toMatchObject({ releaseVersion: "1.2.3" })
    await expect(verifyReleaseArtifacts({ manifestPath: artifact.manifestPath, sourceSha, workspace: trusted }))
      .rejects.toThrow("package order does not match")
  })
})

describe("release publication", () => {
  it("rejects an invalid artifact set before any registry or npm call", async () => {
    const root = await tempDir("vitehub-release-invalid-publish-")
    const artifact = await writeArtifact(root, [{ name: "@vite-hub/runtime" }])
    await rewriteManifest(artifact.manifestPath, value => {
      value.packages[0].integrity = `sha512-${Buffer.alloc(64, 1).toString("base64")}`
    })
    let execCalls = 0
    let fetchCalls = 0
    const runtime = {
      exec: async () => { execCalls++; return { stderr: "", stdout: "" } },
      fetch: async () => { fetchCalls++; return response(500) },
      sleep: async () => {},
    }

    await expect(publishReleaseArtifacts({ manifestPath: artifact.manifestPath, runtime, sourceRef, sourceSha, tag: "latest" }))
      .rejects.toThrow("Tarball integrity mismatch")
    expect({ execCalls, fetchCalls }).toEqual({ execCalls: 0, fetchCalls: 0 })
  })

  it("dry-runs only exact manifest tarballs in order and makes no registry request", async () => {
    const root = await tempDir("vitehub-release-dry-run-")
    const artifact = await writeArtifact(root, [
      { name: "@vite-hub/runtime" },
      { dependencies: ["@vite-hub/runtime"], name: "@vite-hub/app" },
    ])
    const registry = fakeRegistryRuntime(artifact.manifest.packages)
    let fetches = 0
    const runtime = { ...registry.runtime, fetch: async (...args: Parameters<typeof fetch>) => { fetches++; return registry.runtime.fetch(String(args[0])) } }

    await publishReleaseArtifacts({ dryRun: true, manifestPath: artifact.manifestPath, runtime, sourceSha, tag: "latest" })

    expect(fetches).toBe(0)
    expect(registry.calls.every(call => call.timeout === 120_000)).toBe(true)
    expect(registry.calls.map(call => [call.command, call.args])).toEqual(artifact.manifest.packages.map((pkg: ReleaseEntry) => [
      "npm",
      ["publish", `./${pkg.tarball}`, "--access", "public", "--tag", "latest", "--ignore-scripts", "--no-git-checks", "--registry=https://registry.npmjs.org/", "--dry-run", "--force"],
    ]))
  })

  it("preflights the full registry before mutation", async () => {
    const root = await tempDir("vitehub-release-preflight-")
    const artifact = await writeArtifact(root, [
      { name: "@vite-hub/runtime" },
      { dependencies: ["@vite-hub/runtime"], name: "@vite-hub/app" },
    ])
    const bad = verifiedRegistryEntry(artifact.manifest.packages[1])
    bad.integrity = `sha512-${Buffer.alloc(64, 1).toString("base64")}`
    const registry = fakeRegistryRuntime(artifact.manifest.packages, new Map([[artifact.manifest.packages[1].name, bad]]))

    await expect(publishReleaseArtifacts({ manifestPath: artifact.manifestPath, runtime: registry.runtime, sourceRef, sourceSha, tag: "latest" }))
      .rejects.toThrow("Registry integrity mismatch")
    expect(registry.calls).toEqual([])
  })

  it.each([
    ["latest", "1.2.4"],
    ["alpha", "1.2.3-alpha.2"],
    ["beta", "1.2.3-beta.2"],
    ["rc", "1.2.3-rc.2"],
    ["next", "1.2.3-preview.2"],
  ])("rejects a stale queued %s release before mutation", async (tag, newerVersion) => {
    const root = await tempDir("vitehub-release-stale-tag-")
    const candidateVersion = tag === "latest" ? "1.2.3" : `1.2.3-${tag === "next" ? "preview" : tag}.1`
    const artifact = await writeArtifact(root, [
      { name: "@vite-hub/runtime", version: candidateVersion },
      { name: "@vite-hub/app", version: candidateVersion },
    ])
    const registry = fakeRegistryRuntime(artifact.manifest.packages)
    registry.setDistTag("@vite-hub/app", tag, newerVersion)

    await expect(publishReleaseArtifacts({
      manifestPath: artifact.manifestPath,
      runtime: registry.runtime,
      sourceRef: `refs/tags/v${candidateVersion}`,
      sourceSha,
      tag,
    })).rejects.toThrow(`already points to newer @vite-hub/app@${newerVersion}`)
    expect(registry.calls).toEqual([])
    expect(registry.state).toEqual(new Map())
  })

  it("checks that every unpublished package exists and trusts this workflow before mutation", async () => {
    const root = await tempDir("vitehub-release-trusted-publisher-")
    const artifact = await writeArtifact(root, [
      { name: "@vite-hub/runtime" },
      { dependencies: ["@vite-hub/runtime"], name: "@vite-hub/app" },
      { dependencies: ["@vite-hub/app"], name: "@vite-hub/new" },
    ])
    const registry = fakeRegistryRuntime(artifact.manifest.packages)
    registry.setUntrusted("@vite-hub/app")
    registry.setAbsentFromNpm("@vite-hub/new")

    const failure = publishReleaseArtifacts({ manifestPath: artifact.manifestPath, runtime: registry.runtime, sourceRef, sourceSha, tag: "latest" })
    await expect(failure).rejects.toThrow("Release preflight failed. This run published nothing.")
    await expect(failure).rejects.toThrow("npm rejected this workflow as the trusted publisher of @vite-hub/app (404: No matching trusted publisher)")
    await expect(failure).rejects.toThrow("@vite-hub/new does not exist on npm")
    await expect(failure).rejects.toThrow("node .github/scripts/claim-npm-packages.mjs @vite-hub/new")
    await expect(failure).rejects.not.toThrow(/github-id-token|npm-publish-token|github-request-token/)
    expect(registry.calls).toEqual([])
    expect(registry.oidcRequests).toEqual([
      { authorization: "Bearer github-request-token", method: undefined, url: "https://token.actions.test/oidc?api-version=2.0&audience=npm%3Aregistry.npmjs.org" },
      { authorization: "Bearer github-id-token", method: "POST", url: "https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/@vite-hub%2fruntime" },
      { authorization: "Bearer github-request-token", method: undefined, url: "https://token.actions.test/oidc?api-version=2.0&audience=npm%3Aregistry.npmjs.org" },
      { authorization: "Bearer github-id-token", method: "POST", url: "https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/@vite-hub%2fapp" },
    ])

    const withoutOidc = fakeRegistryRuntime(artifact.manifest.packages)
    await expect(publishReleaseArtifacts({ manifestPath: artifact.manifestPath, runtime: { ...withoutOidc.runtime, env: {} }, sourceRef, sourceSha, tag: "latest" }))
      .rejects.toThrow("Publication needs GitHub Actions OIDC")
    expect(withoutOidc.calls).toEqual([])
    expect(withoutOidc.oidcRequests).toEqual([])
  })

  it("stops on a staged version with a review step, then resumes once it is published and verified", async () => {
    const root = await tempDir("vitehub-release-staged-")
    const artifact = await writeArtifact(root, [
      { name: "@vite-hub/runtime" },
      { dependencies: ["@vite-hub/runtime"], name: "@vite-hub/agent" },
      { dependencies: ["@vite-hub/agent"], name: "@vite-hub/final" },
    ])
    const agent = artifact.manifest.packages[1]
    const registry = fakeRegistryRuntime(artifact.manifest.packages)
    registry.setFailPublish(agent.name, "npm error code E409\nnpm error 409 Conflict - PUT https://registry.npmjs.org/@vite-hub%2fagent - Cannot publish over previously staged version \"1.2.3\".")

    const failure = publishReleaseArtifacts({ manifestPath: artifact.manifestPath, runtime: registry.runtime, sourceRef, sourceSha, tag: "latest" })
    await expect(failure).rejects.toThrow("@vite-hub/agent@1.2.3 is staged on npm but not published")
    await expect(failure).rejects.toThrow(`downloaded tarball has integrity ${agent.integrity}`)
    await expect(failure).rejects.toThrow("compare the staged dist-tag with latest using `npm stage view <stage-id>`")
    await expect(failure).rejects.toThrow(`verify release.yml provenance for ${sourceRef} at ${sourceSha}`)
    await expect(failure).rejects.toThrow("Cannot publish over previously staged version")
    expect(registry.calls.filter(call => call.args[0] === "publish").map(call => call.args[1])).toEqual([
      `./${artifact.manifest.packages[0].tarball}`,
      `./${agent.tarball}`,
    ])
    expect(registry.events).not.toContain("audit")

    registry.setFailPublish()
    registry.state.set(agent.name, verifiedRegistryEntry(agent))
    registry.calls.splice(0)
    registry.setDistTag(agent.name, "next", agent.version)
    await expect(publishReleaseArtifacts({ manifestPath: artifact.manifestPath, runtime: registry.runtime, sourceRef, sourceSha, tag: "latest" }))
      .rejects.toThrow("Registry dist-tag latest does not point to @vite-hub/agent@1.2.3")
    expect(registry.calls).toEqual([])

    registry.setDistTag(agent.name, "latest", agent.version)
    await publishReleaseArtifacts({ manifestPath: artifact.manifestPath, runtime: registry.runtime, sourceRef, sourceSha, tag: "latest" })
    expect(registry.calls.filter(call => call.args[0] === "publish").map(call => call.args[1])).toEqual([`./${artifact.manifest.packages[2].tarball}`])
  })

  it("stops after a publish failure and resumes from verified registry state", async () => {
    const root = await tempDir("vitehub-release-resume-")
    const artifact = await writeArtifact(root, [
      { name: "@vite-hub/runtime" },
      { dependencies: ["@vite-hub/runtime"], name: "@vite-hub/app" },
      { dependencies: ["@vite-hub/app"], name: "@vite-hub/final" },
    ])
    const registry = fakeRegistryRuntime(artifact.manifest.packages)
    registry.setFailPublish("@vite-hub/app")

    await expect(publishReleaseArtifacts({ manifestPath: artifact.manifestPath, runtime: registry.runtime, sourceRef, sourceSha, tag: "latest" }))
      .rejects.toThrow("publish failed")
    expect(registry.calls.filter(call => call.args[0] === "publish").map(call => call.args[1])).toEqual([
      `./${artifact.manifest.packages[0].tarball}`,
      `./${artifact.manifest.packages[1].tarball}`,
    ])

    registry.setFailPublish()
    registry.calls.splice(0)
    registry.oidcRequests.splice(0)
    await publishReleaseArtifacts({ manifestPath: artifact.manifestPath, runtime: registry.runtime, sourceRef, sourceSha, tag: "latest" })
    expect(registry.oidcRequests.filter(request => request.method === "POST").map(request => request.url)).toEqual([
      "https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/@vite-hub%2fapp",
      "https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/@vite-hub%2ffinal",
    ])
    expect(registry.calls.filter(call => call.args[0] === "publish").map(call => call.args[1])).toEqual([
      `./${artifact.manifest.packages[1].tarball}`,
      `./${artifact.manifest.packages[2].tarball}`,
    ])
    const auditInstall = registry.calls.find(call => call.args[0] === "install")
    expect(auditInstall?.args).toContain("--ignore-scripts")
    expect(auditInstall?.args).not.toContain("--package-lock-only")
    expect(registry.calls.some(call => call.args[0] === "audit" && call.args[1] === "signatures")).toBe(true)
    expect(registry.calls.every(call => call.args.includes("--registry=https://registry.npmjs.org/"))).toBe(true)
  })

  it("publishes the whole set without waiting between packages, then verifies every package", async () => {
    const root = await tempDir("vitehub-release-no-wait-")
    const artifact = await writeArtifact(root, [
      { name: "@vite-hub/runtime" },
      { dependencies: ["@vite-hub/runtime"], name: "@vite-hub/app" },
    ])
    const registry = fakeRegistryRuntime(artifact.manifest.packages)

    await publishReleaseArtifacts({ manifestPath: artifact.manifestPath, runtime: registry.runtime, sourceRef, sourceSha, tag: "latest" })

    expect(registry.getSleeps()).toBe(0)
    expect(registry.events).toEqual(["verified:@vite-hub/runtime", "verified:@vite-hub/app", "audit"])
    expect(registry.calls.filter(call => call.args[0] === "publish").map(call => call.args[1])).toEqual(artifact.manifest.packages.map(pkg => `./${pkg.tarball}`))

    const unattested = fakeRegistryRuntime(artifact.manifest.packages)
    unattested.setUnattested("@vite-hub/app")
    await expect(publishReleaseArtifacts({ attempts: 1, manifestPath: artifact.manifestPath, runtime: unattested.runtime, sourceRef, sourceSha, tag: "latest" }))
      .rejects.toThrow("Registry attestations are incomplete for @vite-hub/app@1.2.3")
    expect(unattested.events).not.toContain("audit")
  })

  it("keeps checking a delayed npm attestation within the verification window", async () => {
    const root = await tempDir("vitehub-release-attestation-")
    const artifact = await writeArtifact(root, [{ name: "@vite-hub/runtime" }])
    const registry = fakeRegistryRuntime(artifact.manifest.packages)
    const runtime = {
      ...registry.runtime,
      fetch: async (url: string, init?: Parameters<typeof registry.runtime.fetch>[1]) => {
        if (url.includes("/attestations/") && registry.getSleeps() < 20) return response(404)
        return registry.runtime.fetch(url, init)
      },
    }

    await publishReleaseArtifacts({ manifestPath: artifact.manifestPath, runtime, sourceRef, sourceSha, tag: "latest" })
    expect(registry.events).toEqual(["verified:@vite-hub/runtime", "audit"])
    expect(registry.calls.some(call => call.args.includes("--force"))).toBe(false)
  })

  it("shares one verification window across the whole published set", async () => {
    const root = await tempDir("vitehub-release-shared-window-")
    const artifact = await writeArtifact(root, [
      { name: "@vite-hub/runtime" },
      { dependencies: ["@vite-hub/runtime"], name: "@vite-hub/app" },
      { dependencies: ["@vite-hub/app"], name: "@vite-hub/final" },
    ])
    const registry = fakeRegistryRuntime(artifact.manifest.packages)
    for (const pkg of artifact.manifest.packages) registry.setUnattested(pkg.name)

    await expect(publishReleaseArtifacts({ attempts: 3, manifestPath: artifact.manifestPath, runtime: registry.runtime, sourceRef, sourceSha, tag: "latest" }))
      .rejects.toThrow("Registry attestations are incomplete for @vite-hub/runtime@1.2.3")
    expect(registry.getSleeps()).toBe(2)
  })

  it("stops the whole-set verification at its deadline, even inside a round", async () => {
    const root = await tempDir("vitehub-release-deadline-")
    const artifact = await writeArtifact(root, [
      { name: "@vite-hub/runtime" },
      { dependencies: ["@vite-hub/runtime"], name: "@vite-hub/app" },
      { dependencies: ["@vite-hub/app"], name: "@vite-hub/final" },
    ])
    const registry = fakeRegistryRuntime(artifact.manifest.packages)
    for (const pkg of artifact.manifest.packages) registry.setUnattested(pkg.name)
    let now = 1_000_000
    let published = 0
    const requests: string[] = []
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now)
    const runtime = {
      ...registry.runtime,
      exec: async (command: string, args: string[], options?: { cwd?: string, timeout?: number }) => {
        if (args[0] === "publish") published++
        return registry.runtime.exec(command, args, options)
      },
      fetch: async (input: string) => {
        if (published === artifact.manifest.packages.length) requests.push(input)
        now += 400
        return registry.runtime.fetch(input)
      },
    }
    try {
      await expect(publishReleaseArtifacts({ attempts: 20, verifyTimeoutMs: 1_000, manifestPath: artifact.manifestPath, runtime, sourceRef, sourceSha, tag: "latest" }))
        .rejects.toThrow("Registry attestations are incomplete for @vite-hub/runtime@1.2.3")
    }
    finally {
      clock.mockRestore()
    }
    expect(requests).toHaveLength(3)
    expect(registry.getSleeps()).toBe(0)
  })

  it("shares one verification deadline between a conflict and the final set", async () => {
    const root = await tempDir("vitehub-release-release-deadline-")
    const artifact = await writeArtifact(root, [
      { name: "@vite-hub/runtime" },
      { dependencies: ["@vite-hub/runtime"], name: "@vite-hub/app" },
    ])
    const [runtimePackage] = artifact.manifest.packages
    const registry = fakeRegistryRuntime(artifact.manifest.packages)
    registry.setFailPublish(runtimePackage.name, "npm error code EPUBLISHCONFLICT", verifiedRegistryEntry(runtimePackage))
    registry.setUnattested("@vite-hub/app")
    let now = 1_000_000
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now)
    const runtime = {
      ...registry.runtime,
      fetch: async (input: string) => {
        now += 400
        return registry.runtime.fetch(input)
      },
    }
    try {
      await expect(publishReleaseArtifacts({ attempts: 20, verifyTimeoutMs: 1_500, manifestPath: artifact.manifestPath, runtime, sourceRef, sourceSha, tag: "latest" }))
        .rejects.toThrow("Registry request failed for @vite-hub/app")
    }
    finally {
      clock.mockRestore()
    }
    expect(registry.getSleeps()).toBe(0)
  })

  it("verifies an already published version before its dependents and stops on other publish conflicts", async () => {
    const root = await tempDir("vitehub-release-conflict-")
    const artifact = await writeArtifact(root, [
      { name: "@vite-hub/runtime" },
      { dependencies: ["@vite-hub/runtime"], name: "@vite-hub/app" },
    ])
    const [runtimePackage] = artifact.manifest.packages
    const conflict = "npm error code EPUBLISHCONFLICT\nnpm error cannot publish over the previously published versions: 1.2.3."

    const matching = fakeRegistryRuntime(artifact.manifest.packages)
    matching.setFailPublish(runtimePackage.name, conflict, verifiedRegistryEntry(runtimePackage))
    await publishReleaseArtifacts({ manifestPath: artifact.manifestPath, runtime: matching.runtime, sourceRef, sourceSha, tag: "latest" })
    expect(matching.calls.filter(call => call.args[0] === "publish").map(call => call.args[1])).toEqual(artifact.manifest.packages.map(pkg => `./${pkg.tarball}`))
    expect(matching.events).toEqual([`verified:${runtimePackage.name}`, "verified:@vite-hub/app", "audit"])

    const foreign = verifiedRegistryEntry(runtimePackage)
    foreign.integrity = `sha512-${Buffer.alloc(64, 1).toString("base64")}`
    const different = fakeRegistryRuntime(artifact.manifest.packages)
    different.setFailPublish(runtimePackage.name, conflict, foreign)
    await expect(publishReleaseArtifacts({ attempts: 1, manifestPath: artifact.manifestPath, runtime: different.runtime, sourceRef, sourceSha, tag: "latest" }))
      .rejects.toThrow("Registry integrity mismatch")
    expect(different.calls.filter(call => call.args[0] === "publish").map(call => call.args[1])).toEqual([`./${runtimePackage.tarball}`])

    const missing = fakeRegistryRuntime(artifact.manifest.packages)
    missing.setFailPublish(runtimePackage.name, conflict)
    await expect(publishReleaseArtifacts({ attempts: 1, manifestPath: artifact.manifestPath, runtime: missing.runtime, sourceRef, sourceSha, tag: "latest" }))
      .rejects.toThrow(`Registry does not show ${runtimePackage.name}@1.2.3`)

    const processing = fakeRegistryRuntime(artifact.manifest.packages)
    processing.setFailPublish(runtimePackage.name, "npm error code E409\nnpm error 409 Conflict")
    await expect(publishReleaseArtifacts({ manifestPath: artifact.manifestPath, runtime: processing.runtime, sourceRef, sourceSha, tag: "latest" }))
      .rejects.toThrow("E409")
    expect(processing.events).not.toContain("audit")
  })

  it("retries the signature audit while npm catches up, then reports audit failures", async () => {
    const root = await tempDir("vitehub-release-audit-retry-")
    const artifact = await writeArtifact(root, [{ name: "@vite-hub/runtime" }])
    const delayed = fakeRegistryRuntime(artifact.manifest.packages)
    delayed.setInstallFailures(2)
    await publishReleaseArtifacts({ manifestPath: artifact.manifestPath, runtime: delayed.runtime, sourceRef, sourceSha, tag: "latest" })
    expect(delayed.getSleeps()).toBe(2)
    expect(delayed.events).toEqual(["verified:@vite-hub/runtime", "audit"])

    const unsigned = fakeRegistryRuntime(artifact.manifest.packages)
    unsigned.setAuditFailures(2)
    await publishReleaseArtifacts({ manifestPath: artifact.manifestPath, runtime: unsigned.runtime, sourceRef, sourceSha, tag: "latest" })
    expect(unsigned.getSleeps()).toBe(2)
    expect(unsigned.events).toEqual(["verified:@vite-hub/runtime", "audit", "audit", "audit"])

    const exhausted = fakeRegistryRuntime(artifact.manifest.packages)
    exhausted.setInstallFailures(3)
    await expect(publishReleaseArtifacts({ attempts: 2, manifestPath: artifact.manifestPath, runtime: exhausted.runtime, sourceRef, sourceSha, tag: "latest" }))
      .rejects.toThrow("ETARGET")
    expect(exhausted.events).not.toContain("audit")

    const auditRoot = await tempDir("vitehub-release-audit-failure-")
    const audit = await writeArtifact(auditRoot, [{ name: "@vite-hub/runtime" }])
    const registry = fakeRegistryRuntime(audit.manifest.packages)
    registry.setFailAudit()
    await expect(publishReleaseArtifacts({ manifestPath: audit.manifestPath, runtime: registry.runtime, sourceRef, sourceSha, tag: "latest" }))
      .rejects.toThrow("signature audit failed")
    expect(registry.events).toEqual(["verified:@vite-hub/runtime", "audit"])
  })

  it("bounds a registry request that never settles", async () => {
    const root = await tempDir("vitehub-release-timeout-")
    const artifact = await writeArtifact(root, [{ name: "@vite-hub/runtime" }])
    const never = (_input: string, init?: { signal?: AbortSignal }) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true })
    })

    await expect(inspectPublishedPackage(artifact.manifest.packages[0], {
      requestTimeoutMs: 5,
      runtime: { exec: execFileAsync, fetch: never, sleep: async () => {} },
      sourceRef,
      sourceSha,
      tag: "latest",
    })).rejects.toThrow("Registry request failed")
  })

  it.each([
    ["publish registry", (entry: ReturnType<typeof verifiedRegistryEntry>, pkg: ReleaseEntry) => {
      entry.attestations[0] = statement("https://github.com/npm/attestation/tree/main/specs/publish/v0.1", pkg, { name: pkg.name, registry: "https://registry.example.invalid", version: pkg.version })
    }],
    ["provenance URI", (entry: ReturnType<typeof verifiedRegistryEntry>, pkg: ReleaseEntry) => {
      entry.attestations[1] = statement("https://slsa.dev/provenance/v1", pkg, { buildDefinition: { externalParameters: { workflow: { path: ".github/workflows/release.yml", ref: sourceRef, repository: "https://github.com/vite-hub/vitehub" } }, resolvedDependencies: [{ digest: { gitCommit: sourceSha }, uri: "git+https://example.invalid/forged" }] } })
    }],
  ])("rejects mismatched %s attestation", async (_name, mutate) => {
    const root = await tempDir("vitehub-release-provenance-")
    const artifact = await writeArtifact(root, [{ name: "@vite-hub/runtime" }])
    const pkg = artifact.manifest.packages[0]
    const entry = verifiedRegistryEntry(pkg)
    mutate(entry, pkg)
    const registry = fakeRegistryRuntime(artifact.manifest.packages, new Map([[pkg.name, entry]]))
    await expect(inspectPublishedPackage(pkg, { runtime: registry.runtime, sourceRef, sourceSha, tag: "latest" })).rejects.toThrow()
  })
})

describe("release package CLI", () => {
  it.each([
    ["unknown flag", ["files", "--manifest", "manifest.json", "--wat"]],
    ["duplicate flag", ["files", "--manifest", "a", "--manifest", "b"]],
    ["missing required flag", ["verify", "--manifest", "manifest.json"]],
    ["unknown command", ["unknown"]],
  ])("returns usage status 2 for an %s", async (_name, args) => {
    const stdout: string[] = []
    const stderr: string[] = []
    const status = await runReleasePackagesCLI(args, {
      stderr: { write: (value: string) => { stderr.push(value) } },
      stdout: { write: (value: string) => { stdout.push(value) } },
    })
    expect(status).toBe(2)
    expect(stdout).toEqual([])
    expect(stderr.join("")).toContain("Usage:")
  })

  it("runs the real executable help contract", () => {
    const result = spawnSync(process.execPath, [scriptPath, "--help"], { encoding: "utf8" })
    expect(result).toMatchObject({ status: 0, stderr: "" })
    expect(result.stdout).toContain("release-packages.mjs pack")
  })

  it("returns operational status 1 and successful status 0", async () => {
    const output = { stderr: { write: () => {} }, stdout: { write: () => {} } }
    await expect(runReleasePackagesCLI(["files", "--manifest", "/missing/release-manifest.json"], output)).resolves.toBe(1)
    const root = await tempDir("vitehub-release-cli-")
    const artifact = await writeArtifact(root, [{ name: "@vite-hub/runtime" }])
    await expect(runReleasePackagesCLI(["files", "--manifest", artifact.manifestPath], output)).resolves.toBe(0)
  })
})

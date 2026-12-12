import { spawnSync } from "node:child_process"
import { existsSync, realpathSync, rmSync } from "node:fs"
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rename, rm, symlink, writeFile } from "node:fs/promises"
import { fileURLToPath, pathToFileURL } from "node:url"
import { tmpdir } from "node:os"
import { dirname, join, relative, sep } from "node:path"

import { afterEach, expect, it, vi } from "vitest"

import { bundleEsmEntry } from "../src/build/rolldown.ts"
import { providerOutputAliasSources, publishProviderSourcesToDeploymentOutputs, rebasePublishedProviderSourceLinks, replaceProviderOutputDir, retainProviderOutputAliases, retainProviderOutputSources, rewriteRetainedProviderSourcePaths } from "../src/build/provider-output-sources.ts"

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>()
  return { ...actual, existsSync: vi.fn(actual.existsSync) }
})

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(directory => rm(directory, { force: true, recursive: true })))
})

it("rewrites JSON-escaped paths when publishing retained Provider Output sources", () => {
  const retainedSourcesDir = String.raw`C:\project\.vitehub\agent-generations\test\sources`
  const publishedSourcesDir = String.raw`C:\project\.vitehub\agent\sources`
  const contents = `import agent from ${JSON.stringify(`${retainedSourcesDir}\\server\\agents\\support\\agent.ts`)}`
  const workspaceRoot = JSON.stringify(`${retainedSourcesDir}\\server\\agents\\support`)

  expect(rewriteRetainedProviderSourcePaths(contents, retainedSourcesDir, publishedSourcesDir)).toBe(
    `import agent from ${JSON.stringify(`${publishedSourcesDir}\\server\\agents\\support\\agent.ts`)}`,
  )
  expect(rewriteRetainedProviderSourcePaths(workspaceRoot, retainedSourcesDir, publishedSourcesDir))
    .toBe(JSON.stringify(`${publishedSourcesDir}\\server\\agents\\support`))
  expect(rewriteRetainedProviderSourcePaths(`${retainedSourcesDir}-external\\agent.ts`, retainedSourcesDir, publishedSourcesDir))
    .toBe(`${retainedSourcesDir}-external\\agent.ts`)
})

it("normalizes Windows source separators for POSIX deployment paths", () => {
  const retainedSourcesDir = String.raw`C:\project\.vitehub\workflow\sources`
  const publishedSourcesDir = "./.vitehub/workflow/sources"
  const serializedSource = JSON.stringify(`${retainedSourcesDir}\\0\\server\\workflow.ts`)

  expect(rewriteRetainedProviderSourcePaths(serializedSource, retainedSourcesDir, publishedSourcesDir))
    .toBe(JSON.stringify("./.vitehub/workflow/sources/0/server/workflow.ts"))
})

it("rewrites relative imports when publishing retained Provider Output sources", () => {
  const generatedFile = "/project/.vitehub/agent/netlify-function.mjs"
  const retainedSourcesDir = "/project/.vitehub/agent-generations/test/sources"
  const publishedSourcesDir = "/project/.vitehub/agent/sources"
  const contents = 'import agent from "../agent-generations/test/sources/0/server/agents/support/agent.ts"'

  expect(rewriteRetainedProviderSourcePaths(contents, retainedSourcesDir, publishedSourcesDir, {
    published: generatedFile,
    retained: generatedFile,
  })).toBe('import agent from "./sources/0/server/agents/support/agent.ts"')
})

it("copies published sources into deployment artifacts and rewrites their runtime path", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-deployed-provider-sources-"))
  tempDirs.push(rootDir)
  const publishedSourcesDir = join(rootDir, ".vitehub", "workflow", "sources")
  const deployedSourcesDir = join(rootDir, ".vercel", "output", "functions", "__server.func", ".vitehub", "workflow", "sources")
  const bundleFile = join(rootDir, ".vercel", "output", "functions", "__server.func", "index.mjs")
  await mkdir(join(publishedSourcesDir, "0", "server", "agents", "review", "workspace"), { recursive: true })
  await mkdir(dirname(bundleFile), { recursive: true })
  await writeFile(join(publishedSourcesDir, "0", "server", "agents", "review", "workspace", "context.md"), "deployed\n")
  await writeFile(bundleFile, `const sourceRootDir = ${JSON.stringify(join(publishedSourcesDir, "0", "server", "agents", "review", "workspace"))}\n`)

  await publishProviderSourcesToDeploymentOutputs({
    destinations: [{
      files: [bundleFile],
      runtimeSourcesDir: "./.vitehub/workflow/sources",
      sourcesDir: deployedSourcesDir,
    }],
    publishedSourcesDir,
  })

  await expect(readFile(join(deployedSourcesDir, "0", "server", "agents", "review", "workspace", "context.md"), "utf8"))
    .resolves.toBe("deployed\n")
  await expect(readFile(bundleFile, "utf8")).resolves.toContain("./.vitehub/workflow/sources/0/server/agents/review/workspace")
  await expect(readFile(bundleFile, "utf8")).resolves.not.toContain(publishedSourcesDir)
})

it.each(["json", "single", "template", "file-url"] as const)("publishes Workspace paths containing spaces (%s)", async (form) => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-spaced-provider-sources-"))
  tempDirs.push(rootDir)
  const publishedSourcesDir = join(rootDir, "sources")
  const workspaceDir = join(publishedSourcesDir, "0", "My App", "My Workspace")
  const deployedSourcesDir = join(rootDir, "deployed")
  const bundleFile = join(rootDir, "index.mjs")
  await mkdir(workspaceDir, { recursive: true })
  await writeFile(join(workspaceDir, "context.md"), "deployed\n")
  const literals = {
    "file-url": JSON.stringify(pathToFileURL(workspaceDir).href),
    "json": JSON.stringify(workspaceDir),
    "single": `'${workspaceDir}'`,
    "template": `\`${workspaceDir}/\${name}\``,
  }
  const literal = literals[form]
  await writeFile(bundleFile, `const workspace = ${literal}\n`)

  await publishProviderSourcesToDeploymentOutputs({
    destinations: [{ files: [bundleFile], runtimeSourcesDir: "./deployed", sourcesDir: deployedSourcesDir }],
    publishedSourcesDir,
  })

  await expect(readFile(join(deployedSourcesDir, "0", "My App", "My Workspace", "context.md"), "utf8"))
    .resolves.toBe("deployed\n")
  await expect(readFile(bundleFile, "utf8")).resolves.not.toContain(publishedSourcesDir)
})

it("copies only the published sources that deployment files name, without dotenv files", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-deployed-provider-source-files-"))
  tempDirs.push(rootDir)
  const publishedSourcesDir = join(rootDir, ".vitehub", "workflow", "sources")
  const appDir = join(publishedSourcesDir, "0", "app")
  const workspaceDir = join(appDir, "server", "agents", "review", "workspace")
  const deployedSourcesDir = join(rootDir, "deployment", ".vitehub", "workflow", "sources")
  const bundleFile = join(rootDir, "deployment", "index.mjs")
  const fileUrlBundleFile = join(rootDir, "deployment", "worker.mjs")
  await Promise.all([mkdir(workspaceDir, { recursive: true }), mkdir(join(appDir, "notes"), { recursive: true }), mkdir(dirname(bundleFile), { recursive: true })])
  await Promise.all([
    writeFile(join(appDir, ".env"), "APP_SECRET=fake-test-value\n"),
    writeFile(join(appDir, ".env.local"), "VERCEL_OIDC_TOKEN=fake-test-value\n"),
    writeFile(join(appDir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n"),
    writeFile(join(appDir, "notes", "private.txt"), "not part of the app\n"),
    writeFile(join(appDir, "server", "agents", "review", "agent.ts"), "export default {}\n"),
    writeFile(join(workspaceDir, "context.md"), "deployed\n"),
    writeFile(join(workspaceDir, ".env"), "WORKSPACE_SECRET=fake-test-value\n"),
    writeFile(join(appDir, "template.md"), "template\n"),
  ])
  await writeFile(bundleFile, [
    `const sourceRootDir = ${JSON.stringify(workspaceDir)}`,
    `const dotenv = ${JSON.stringify(join(appDir, ".env.local"))}`,
    `const computed = \`${appDir}/server/\${name}\``,
    "",
  ].join("\n"))
  await writeFile(fileUrlBundleFile, `const template = new URL(${JSON.stringify(pathToFileURL(join(appDir, "template.md")).href)})\n`)

  await publishProviderSourcesToDeploymentOutputs({
    destinations: [{
      files: [bundleFile, fileUrlBundleFile],
      runtimeSourcesDir: "./.vitehub/workflow/sources",
      sourcesDir: deployedSourcesDir,
    }],
    publishedSourcesDir,
  })

  const deployed = (await readdir(deployedSourcesDir, { recursive: true })).map(path => path.split(sep).join("/")).sort()
  expect(deployed).toEqual([
    "0",
    "0/app",
    "0/app/server",
    "0/app/server/agents",
    "0/app/server/agents/review",
    "0/app/server/agents/review/agent.ts",
    "0/app/server/agents/review/workspace",
    "0/app/server/agents/review/workspace/context.md",
    "0/app/template.md",
  ])
  await expect(readFile(bundleFile, "utf8")).resolves.toContain("./.vitehub/workflow/sources/0/app/server/agents/review/workspace")

  const rootBundleFile = join(rootDir, "root-deployment", "index.mjs")
  const rootSourcesDir = join(rootDir, "root-deployment", "sources")
  await mkdir(dirname(rootBundleFile), { recursive: true })
  await writeFile(rootBundleFile, `const sourceRootDir = ${JSON.stringify(appDir)}\n`)
  await publishProviderSourcesToDeploymentOutputs({
    destinations: [{ files: [rootBundleFile], runtimeSourcesDir: "./sources", sourcesDir: rootSourcesDir }],
    publishedSourcesDir,
  })
  const rootSources = (await readdir(rootSourcesDir, { recursive: true })).map(path => path.split(sep).join("/"))
  expect(rootSources).toContain("0/app/notes/private.txt")
  expect(rootSources.filter(path => path.split("/").at(-1)!.startsWith(".env"))).toEqual([])
})

it("leaves local secret files out of the retained source snapshot", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-retained-provider-dotenv-"))
  tempDirs.push(rootDir)
  const entry = join(rootDir, "server", "entry.mjs")
  await mkdir(dirname(entry), { recursive: true })
  await Promise.all([
    writeFile(join(rootDir, "package.json"), '{"type":"module"}\n'),
    writeFile(entry, 'export const value = "retained"\n'),
    writeFile(join(rootDir, ".env"), "APP_SECRET=fake-test-value\n"),
    writeFile(join(rootDir, ".env.local"), "VERCEL_OIDC_TOKEN=fake-test-value\n"),
    writeFile(join(rootDir, ".dev.vars"), "WRANGLER_SECRET=fake-test-value\n"),
    writeFile(join(rootDir, "server", ".env.production"), "SERVER_SECRET=fake-test-value\n"),
    writeFile(join(rootDir, ".npmrc"), "//registry.example.test/:_authToken=fake-test-value\n"),
  ])
  const artifactDir = join(rootDir, ".vitehub", "workflow", "sources")

  const retained = await retainProviderOutputSources({ artifactDir, paths: [entry], roots: [rootDir] })

  const snapshot = (await readdir(artifactDir, { recursive: true })).map(path => path.split(sep).join("/").split("/").at(-1)!)
  expect(snapshot).toContain("entry.mjs")
  expect(snapshot.filter(name => name.startsWith(".env") || name.startsWith(".dev.vars") || name === ".npmrc")).toEqual([])
  await expect(import(pathToFileURL(retained.resolve(entry)).href)).resolves.toMatchObject({ value: "retained" })
})

it("rebases published dependency links before retained generation cleanup", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-published-provider-links-"))
  tempDirs.push(rootDir)
  const retainedSourcesDir = join(rootDir, "agent-generations", "one", "sources")
  const retainedPackageDir = join(retainedSourcesDir, "0", "packages", "fixture")
  const retainedLink = join(retainedSourcesDir, "0", "node_modules", "fixture")
  const stagedSourcesDir = join(rootDir, "agent.next", "sources")
  const publishedSourcesDir = join(rootDir, "agent", "sources")
  await Promise.all([
    mkdir(retainedPackageDir, { recursive: true }),
    mkdir(dirname(retainedLink), { recursive: true }),
  ])
  await writeFile(join(retainedPackageDir, "index.mjs"), 'export const value = "published"\n')
  await symlink(retainedPackageDir, retainedLink, process.platform === "win32" ? "junction" : "dir")
  await cp(retainedSourcesDir, stagedSourcesDir, { recursive: true })

  await rebasePublishedProviderSourceLinks(stagedSourcesDir, retainedSourcesDir, publishedSourcesDir)
  await mkdir(dirname(publishedSourcesDir), { recursive: true })
  await rename(stagedSourcesDir, publishedSourcesDir)
  await rm(join(rootDir, "agent-generations"), { force: true, recursive: true })

  expect(realpathSync(join(publishedSourcesDir, "0", "node_modules", "fixture"))).toBe(join(publishedSourcesDir, "0", "packages", "fixture"))
  await expect(readFile(join(publishedSourcesDir, "0", "node_modules", "fixture", "index.mjs"), "utf8"))
    .resolves.toContain("published")
})

it("leaves unrelated dangling links unchanged while publishing retained sources", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-published-provider-dangling-links-"))
  tempDirs.push(rootDir)
  const retainedSourcesDir = join(rootDir, "agent-generations", "one", "sources")
  const retainedLink = join(retainedSourcesDir, "0", "workspace", "optional")
  const stagedSourcesDir = join(rootDir, "agent.next", "sources")
  const publishedSourcesDir = join(rootDir, "agent", "sources")
  await mkdir(dirname(retainedLink), { recursive: true })
  await symlink(join(retainedSourcesDir, "0", "workspace", "missing"), retainedLink, process.platform === "win32" ? "junction" : "dir")
  await cp(retainedSourcesDir, stagedSourcesDir, { recursive: true })

  await expect(rebasePublishedProviderSourceLinks(stagedSourcesDir, retainedSourcesDir, publishedSourcesDir)).resolves.toBeUndefined()
  await expect(readlink(join(stagedSourcesDir, "0", "workspace", "optional"))).resolves.toBeTruthy()
})

it("publishes absolute links into captured source trees without live checkout references", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-absolute-source-link-"))
  tempDirs.push(rootDir)
  const workspaceDir = join(rootDir, "server", "agents", "support", "workspace")
  const target = join(workspaceDir, "context.md")
  const link = join(workspaceDir, "linked.md")
  const targetDir = join(workspaceDir, "context")
  const directoryLink = join(workspaceDir, "linked-context")
  const retainedSourcesDir = join(rootDir, ".vitehub", "agent-generations", "one", "sources")
  const stagedSourcesDir = join(rootDir, ".vitehub", "agent.next", "sources")
  const publishedSourcesDir = join(rootDir, ".vitehub", "agent", "sources")
  await mkdir(workspaceDir, { recursive: true })
  await writeFile(target, "captured\n")
  await mkdir(targetDir)
  await writeFile(join(targetDir, "details.md"), "directory captured\n")
  await symlink(target, link, "file")
  await symlink(targetDir, directoryLink, process.platform === "win32" ? "junction" : "dir")

  const retained = await retainProviderOutputSources({
    artifactDir: retainedSourcesDir,
    paths: [workspaceDir],
    roots: [rootDir],
  })
  expect(realpathSync(retained.resolve(directoryLink))).toBe(retained.resolve(targetDir))
  await cp(retainedSourcesDir, stagedSourcesDir, { recursive: true })
  await rebasePublishedProviderSourceLinks(stagedSourcesDir, retainedSourcesDir, publishedSourcesDir)
  await mkdir(dirname(publishedSourcesDir), { recursive: true })
  await rename(stagedSourcesDir, publishedSourcesDir)
  await rm(workspaceDir, { force: true, recursive: true })
  await rm(retainedSourcesDir, { force: true, recursive: true })

  const publishedLink = join(publishedSourcesDir, relative(retainedSourcesDir, retained.resolve(link)))
  const publishedDirectoryLink = join(publishedSourcesDir, relative(retainedSourcesDir, retained.resolve(directoryLink)))
  await expect(readFile(publishedLink, "utf8")).resolves.toBe("captured\n")
  await expect(readFile(join(publishedDirectoryLink, "details.md"), "utf8")).resolves.toBe("directory captured\n")
  expect((await readlink(publishedLink)).includes(rootDir)).toBe(false)
  expect(realpathSync(publishedDirectoryLink)).toBe(join(publishedSourcesDir, relative(retainedSourcesDir, retained.resolve(targetDir))))
})

it("retains absolute alias keys with their copied source trees", () => {
  const aliases = retainProviderOutputAliases({
    "/app/src": "/app/replacements",
    "#server": "/app/server.ts",
  }, {
    resolve: path => path.startsWith("/app/") ? path.replace("/app/", "/retained/") : path,
  })

  expect(aliases).toEqual({
    "/app/src": "/retained/replacements",
    "/retained/src": "/retained/replacements",
    "#server": "/retained/server.ts",
  })
})

it("preserves the first alias when absolute keys share a retained path", () => {
  const aliases = retainProviderOutputAliases({
    "/project/src": "/project/first",
    "/project/a/../src": "/project/second",
    "/project/src/__vitehub_alias_prefix__0": "/project/first/",
    "/project/a/../src/__vitehub_alias_prefix__1": "/project/second/",
  }, {
    resolve: path => path.replace("/project/a/../", "/project/").replace("/project/", "/retained/"),
  })

  expect(aliases["/retained/src"]).toBe("/retained/first")
  expect(aliases["/retained/src/__vitehub_alias_prefix__0"]).toBe("/retained/first/")
})

it.each([false, true])("retains project alias targets and reads dependency alias targets in place (nested manifests: %s)", async (nestedManifests) => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-dependency-alias-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "app")
  const generated = join(rootDir, ".vitehub", "agent", "registry.mjs")
  const installed = join(rootDir, "node_modules", ".pnpm", "@vite-hub+agent@1.0.0", "node_modules", "@vite-hub", "agent", "dist", "index.js")
  const linked = join(workspace, "packages", "vite-hub", "dist", "runtime.js")
  await Promise.all([dirname(generated), dirname(installed), dirname(linked)].map(directory => mkdir(directory, { recursive: true })))
  await Promise.all([
    writeFile(join(rootDir, "package.json"), '{"name":"app"}\n'),
    writeFile(generated, 'export const registry = "generated"\n'),
    writeFile(join(installed, "../../package.json"), '{"name":"@vite-hub/agent"}\n'),
    writeFile(installed, 'export const agent = "installed"\n'),
    writeFile(join(linked, "../../package.json"), '{"name":"vite-hub"}\n'),
    writeFile(linked, 'export const runtime = "linked"\n'),
  ])
  if (nestedManifests) {
    await Promise.all([generated, installed, linked].map(path => writeFile(join(dirname(path), "package.json"), '{"type":"module"}\n')))
  }
  const aliases = {
    "#vitehub/agent/registry": generated,
    "@vite-hub/agent": installed,
    "vite-hub/runtime": linked,
  }

  const sources = providerOutputAliasSources(aliases, [rootDir])
  expect(sources).toEqual([generated])
  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "schedule-generations", "one", "sources"),
    paths: sources,
    roots: [rootDir],
  })
  await writeFile(generated, 'export const registry = "next generation"\n')

  const retainedAliases = retainProviderOutputAliases(aliases, retained)
  await expect(readFile(retainedAliases["#vitehub/agent/registry"]!, "utf8")).resolves.toContain('"generated"')
  expect(retainedAliases["@vite-hub/agent"]).toBe(installed)
  expect(retainedAliases["vite-hub/runtime"]).toBe(linked)
})

it("retains a generation's source-root layout and generated dependencies", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-sources-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "agents", "support.ts")
  const shared = join(rootDir, "server", "shared.ts")
  const schema = join(rootDir, ".vitehub", "database", "schema.ts")
  await Promise.all([mkdir(join(rootDir, "server", "agents"), { recursive: true }), mkdir(join(rootDir, ".vitehub", "database"), { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(handler, 'export { value } from "../shared"\n'),
    writeFile(shared, 'export const value = "old"\n'),
    writeFile(schema, 'export const schema = "old"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "agent-generations", "one", "sources"),
    paths: [handler, schema],
    roots: [rootDir],
  })
  await Promise.all([writeFile(shared, 'export const value = "new"\n'), writeFile(schema, 'export const schema = "new"\n')])

  await expect(readFile(join(dirname(dirname(retained.resolve(handler))), "shared.ts"), "utf8")).resolves.toContain("old")
  await expect(readFile(retained.resolve(schema), "utf8")).resolves.toContain("old")
})

it("excludes transient Drizzle generation directories from retained workspaces", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-transient-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "app")
  const handler = join(rootDir, "server.ts")
  const transientFile = join(workspace, "packages", "database", "test", ".drizzle-generate-one", "migration.sql")
  await Promise.all([mkdir(rootDir, { recursive: true }), mkdir(dirname(transientFile), { recursive: true })])
  await Promise.all([
    writeFile(join(workspace, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n"),
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(handler, "export default {}\n"),
    writeFile(transientFile, "select 1;\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "agent-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  await expect(readFile(retained.resolve(handler), "utf8")).resolves.toContain("export default")
  await expect(readFile(join(dirname(dirname(retained.resolve(handler))), "packages", "database", "test", ".drizzle-generate-one", "migration.sql"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
})

it("excludes nested generated output directories from retained workspaces", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-nested-output-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "app")
  const handler = join(rootDir, "server.ts")
  const generatedTest = join(workspace, "packages", "workflow", "examples", "vite", ".vitehub", "workflow", "sources", "test.ts")
  const temporaryTest = join(workspace, "playground", "vite", ".vitest-tmp", "project", "test.ts")
  await Promise.all([mkdir(rootDir, { recursive: true }), mkdir(dirname(generatedTest), { recursive: true }), mkdir(dirname(temporaryTest), { recursive: true })])
  await Promise.all([
    writeFile(join(workspace, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n"),
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(handler, "export default {}\n"),
    writeFile(generatedTest, "throw new Error('generated test must not be retained')\n"),
    writeFile(temporaryTest, "throw new Error('temporary test must not be retained')\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })
  const retainedWorkspace = dirname(dirname(retained.resolve(handler)))

  await expect(readFile(retained.resolve(handler), "utf8")).resolves.toContain("export default")
  await expect(readFile(join(retainedWorkspace, "packages", "workflow", "examples", "vite", ".vitehub", "workflow", "sources", "test.ts"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  await expect(readFile(join(retainedWorkspace, "playground", "vite", ".vitest-tmp", "project", "test.ts"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
})

it("retains only the monorepo packages that an app references, without generated folders at any depth", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-monorepo-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "apps", "web")
  const handler = join(rootDir, "server", "workflow.mjs")
  const appOutput = join(rootDir, "server", "assets", "dist", "stale.mjs")
  const sharedDir = join(workspace, "packages", "shared")
  const sharedEntry = join(sharedDir, "src", "greeting.mjs")
  const sharedTemplate = join(sharedDir, "templates", "welcome.md")
  const sharedBuild = join(sharedDir, "dist", "index.mjs")
  const sharedOutputs = [".nuxt", ".output", "coverage", join("src", "dist"), join("src", ".nuxt")]
    .map(folder => join(sharedDir, folder, "stale.mjs"))
  const unrelated = join(workspace, "packages", "docs", "src", "index.mjs")
  const unrelatedBuild = join(workspace, "packages", "docs", "dist", "index.mjs")
  await Promise.all([handler, appOutput, sharedEntry, sharedTemplate, sharedBuild, ...sharedOutputs, unrelated, unrelatedBuild].map(file => mkdir(dirname(file), { recursive: true })))
  await Promise.all([
    writeFile(join(workspace, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n  - packages/*\n"),
    writeFile(join(rootDir, "package.json"), "{\"name\":\"web\",\"type\":\"module\"}\n"),
    writeFile(join(sharedDir, "package.json"), "{\"name\":\"shared\",\"type\":\"module\"}\n"),
    writeFile(join(workspace, "packages", "docs", "package.json"), "{\"name\":\"docs\",\"type\":\"module\"}\n"),
    writeFile(handler, 'export { greeting } from "../../../packages/shared/src/greeting.mjs"\n'),
    writeFile(sharedEntry, 'export const greeting = "hello"\n'),
    writeFile(sharedTemplate, "# Welcome\n"),
    writeFile(sharedBuild, 'export const greeting = "built"\n'),
    writeFile(unrelatedBuild, "throw new Error('unreferenced package must not be retained')\n"),
    writeFile(appOutput, "throw new Error('app output must not be retained')\n"),
    ...sharedOutputs.map(file => writeFile(file, "throw new Error('package output must not be retained')\n")),
    writeFile(unrelated, "throw new Error('unreferenced package must not be retained')\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })
  const retainedWorkspace = join(retained.resolve(rootDir), "..", "..")
  const retainedPath = (file: string) => join(retainedWorkspace, relative(workspace, file))

  await expect(import(pathToFileURL(retained.resolve(handler)).href)).resolves.toMatchObject({ greeting: "hello" })
  expect(existsSync(retainedPath(sharedEntry))).toBe(true)
  expect(existsSync(retainedPath(sharedTemplate))).toBe(true)
  expect(existsSync(retainedPath(sharedBuild))).toBe(true)
  expect(existsSync(retained.resolve(appOutput))).toBe(false)
  expect(sharedOutputs.filter(file => existsSync(retainedPath(file)))).toEqual([])
  expect(existsSync(retainedPath(dirname(dirname(unrelated))))).toBe(false)
})

it("retains only the published files of a referenced monorepo package with a files list", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-published-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "apps", "web")
  const handler = join(rootDir, "server", "workflow.mjs")
  const kitDir = join(workspace, "packages", "kit")
  const kitBuild = join(kitDir, "dist", "index.mjs")
  const kitChunk = join(kitDir, "dist", "chunks", "greeting.mjs")
  const kitSource = join(kitDir, "src", "index.ts")
  const kitFixture = join(kitDir, "test", ".content-cms-1", "server", "content.ts")
  await Promise.all([handler, kitChunk, kitSource, kitFixture].map(file => mkdir(dirname(file), { recursive: true })))
  await Promise.all([
    writeFile(join(workspace, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n  - packages/*\n"),
    writeFile(join(rootDir, "package.json"), "{\"name\":\"web\",\"type\":\"module\"}\n"),
    writeFile(join(kitDir, "package.json"), "{\"name\":\"kit\",\"type\":\"module\",\"files\":[\"dist\"]}\n"),
    writeFile(join(kitDir, "README.md"), "# kit\n"),
    writeFile(handler, 'export { greeting } from "../../../packages/kit/dist/index.mjs"\n'),
    writeFile(kitBuild, 'export { greeting } from "./chunks/greeting.mjs"\n'),
    writeFile(kitChunk, 'export const greeting = "hello"\n'),
    writeFile(kitSource, "throw new Error('package source must not be retained')\n"),
    writeFile(kitFixture, "throw new Error('package test fixture must not be retained')\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })
  const retainedWorkspace = join(retained.resolve(rootDir), "..", "..")
  const retainedPath = (file: string) => join(retainedWorkspace, relative(workspace, file))

  await expect(import(pathToFileURL(retained.resolve(handler)).href)).resolves.toMatchObject({ greeting: "hello" })
  for (const file of [kitBuild, kitChunk, join(kitDir, "package.json"), join(kitDir, "README.md")]) {
    expect(existsSync(retainedPath(file)), file).toBe(true)
  }
  expect(existsSync(retainedPath(join(kitDir, "src")))).toBe(false)
  expect(existsSync(retainedPath(join(kitDir, "test")))).toBe(false)
})

it("keeps sibling sources when an enumerated directory vanishes before copying", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-vanished-"))
  tempDirs.push(rootDir)
  const vanished = join(rootDir, "vanished")
  const handler = join(rootDir, "handler.mjs")
  await mkdir(vanished)
  await writeFile(join(vanished, "fixture.txt"), "temporary\n")
  await writeFile(handler, 'export const value = "retained"\n')
  const originalExists = (await vi.importActual<typeof import("node:fs")>("node:fs")).existsSync
  let removed = false
  vi.mocked(existsSync).mockImplementation(path => {
    if (path === join(vanished, ".git")) {
      rmSync(vanished, { force: true, recursive: true })
      removed = true
    }
    return originalExists(path)
  })
  try {
    const retained = await retainProviderOutputSources({
      artifactDir: join(rootDir, ".vitehub", "sources"),
      paths: [handler],
      roots: [rootDir],
    })
    expect(removed).toBe(true)
    expect(existsSync(retained.resolve(vanished))).toBe(false)
    await expect(import(pathToFileURL(retained.resolve(handler)).href)).resolves.toMatchObject({ value: "retained" })
  }
  finally {
    vi.mocked(existsSync).mockReset()
  }
})

it("retains configured roots beneath nested generated output directories", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-nested-root-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, ".vitest-tmp", "project")
  const handler = join(rootDir, "server", "workflows", "support.ts")
  const shared = join(rootDir, "server", "shared.ts")
  const nestedGenerated = join(rootDir, ".vitehub", "workflow", "sources", "stale.ts")
  const nestedTemporary = join(rootDir, ".vitest-tmp", "stale.ts")
  const unrelated = join(workspace, "packages", "workflow", ".vitehub", "workflow", "sources", "test.ts")
  await Promise.all([
    mkdir(dirname(handler), { recursive: true }),
    mkdir(dirname(nestedGenerated), { recursive: true }),
    mkdir(dirname(nestedTemporary), { recursive: true }),
    mkdir(dirname(unrelated), { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(workspace, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n"),
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(handler, 'export { value } from "../../shared"\n'),
    writeFile(shared, 'export const value = "retained"\n'),
    writeFile(nestedGenerated, "throw new Error('generated descendant must not be retained')\n"),
    writeFile(nestedTemporary, "throw new Error('temporary descendant must not be retained')\n"),
    writeFile(unrelated, "throw new Error('generated test must not be retained')\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })
  const retainedWorkspace = join(retained.resolve(rootDir), "..", "..")

  await expect(readFile(retained.resolve(handler), "utf8")).resolves.toContain("../../shared")
  await expect(readFile(retained.resolve(shared), "utf8")).resolves.toContain("retained")
  await expect(readFile(retained.resolve(nestedGenerated), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  await expect(readFile(retained.resolve(nestedTemporary), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  await expect(readFile(join(retainedWorkspace, "packages", "workflow", ".vitehub", "workflow", "sources", "test.ts"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
})

it("retains sibling dependencies for configured roots beneath ignored directories", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-ignored-root-sibling-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, ".vitest-tmp", "project", "vite")
  const handler = join(rootDir, "server", "workflows", "support.ts")
  const shared = join(workspace, ".vitest-tmp", "project", "_shared", "support.ts")
  const siblingGenerated = join(workspace, ".vitest-tmp", "project", "_shared", ".vitehub", "data", "secret.txt")
  const siblingIgnored = [
    join(workspace, ".vitest-tmp", "project", "_shared", ".git", "config"),
    join(workspace, ".vitest-tmp", "project", "_shared", ".vercel", "output", "config.json"),
    join(workspace, ".vitest-tmp", "project", "_shared", "dist", "secret.js"),
  ]
  const nestedGenerated = join(rootDir, ".vitehub", "workflow", "sources", "stale.ts")
  await Promise.all([handler, shared, siblingGenerated, ...siblingIgnored, nestedGenerated].map(file => mkdir(dirname(file), { recursive: true })))
  await Promise.all([
    writeFile(join(workspace, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n"),
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(handler, 'export { value } from "../../../_shared/support"\n'),
    writeFile(shared, 'export const value = "retained"\n'),
    writeFile(siblingGenerated, "local data must not be retained\n"),
    ...siblingIgnored.map(file => writeFile(file, "ignored output must not be retained\n")),
    writeFile(nestedGenerated, "throw new Error('generated descendant must not be retained')\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  await expect(readFile(retained.resolve(shared), "utf8")).resolves.toContain("retained")
  await expect(readFile(retained.resolve(siblingGenerated), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  await Promise.all(siblingIgnored.map(file => expect(readFile(retained.resolve(file), "utf8")).rejects.toMatchObject({ code: "ENOENT" })))
  await expect(readFile(retained.resolve(nestedGenerated), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
})

it("excludes ignored output directories beneath a configured closure root", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-standalone-root-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.ts")
  const ignoredFiles = [
    join(rootDir, ".git", "config"),
    join(rootDir, ".vercel", "output", "config.json"),
    join(rootDir, ".nuxt", "manifest.json"),
    join(rootDir, ".output", "server", "index.mjs"),
    join(rootDir, ".vitehub", "workflow", "sources", "stale.ts"),
    join(rootDir, ".vitest-tmp", "project", "test.ts"),
    join(rootDir, "coverage", "coverage.json"),
    join(rootDir, "dist", "index.js"),
  ]
  await Promise.all([mkdir(dirname(handler), { recursive: true }), ...ignoredFiles.map(file => mkdir(dirname(file), { recursive: true }))])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(handler, "export default {}\n"),
    ...ignoredFiles.map(file => writeFile(file, "stale\n")),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  await expect(readFile(retained.resolve(handler), "utf8")).resolves.toContain("export default")
  await Promise.all(ignoredFiles.map(file => expect(readFile(retained.resolve(file), "utf8")).rejects.toMatchObject({ code: "ENOENT" })))
})

it("retains Nuxt build tsconfigs without retaining other generated output", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-nuxt-tsconfig-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.ts")
  const tsconfig = join(rootDir, ".nuxt", "tsconfig.app.json")
  const manifest = join(rootDir, ".nuxt", "manifest.json")
  const requestedAliasTarget = join(rootDir, ".nuxt", "dist", "server.mjs")
  await Promise.all([mkdir(dirname(handler), { recursive: true }), mkdir(dirname(requestedAliasTarget), { recursive: true })])
  await Promise.all([
    writeFile(handler, "export default {}\n"),
    writeFile(tsconfig, "{}\n"),
    writeFile(manifest, "{}\n"),
    writeFile(requestedAliasTarget, "export const generated = true\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [rootDir, handler, requestedAliasTarget],
    roots: [rootDir],
  })

  await expect(readFile(retained.resolve(tsconfig), "utf8")).resolves.toBe("{}\n")
  await expect(readFile(retained.resolve(manifest), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  await expect(readFile(retained.resolve(requestedAliasTarget), "utf8")).resolves.toContain("generated = true")
})

it("does not copy earlier generations when a requested directory contains the app output", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-requested-app-dir-"))
  tempDirs.push(workspace)
  const appDir = join(workspace, "apps", "web")
  const srcDir = join(appDir, "app")
  const handler = join(appDir, "server", "workflow.ts")
  const published = join(appDir, ".vitehub", "schedule", "sources", "0", "server", "workflow.ts")
  const earlier = join(appDir, ".vitehub", "schedule-generations", "earlier", "sources", "0", "server", "workflow.ts")
  const output = join(appDir, ".output", "server", "index.mjs")
  await Promise.all([srcDir, dirname(handler), dirname(published), dirname(earlier), dirname(output)].map(directory => mkdir(directory, { recursive: true })))
  await Promise.all([
    writeFile(join(workspace, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n"),
    writeFile(join(appDir, "package.json"), "{\"type\":\"module\"}\n"),
    writeFile(join(srcDir, "app.vue"), "<template><div /></template>\n"),
    writeFile(handler, "export const value = \"retained\"\n"),
    writeFile(published, "export const value = \"published\"\n"),
    writeFile(earlier, "export const value = \"earlier\"\n"),
    writeFile(output, "export default {}\n"),
  ])

  const artifactDir = join(appDir, ".vitehub", "schedule-generations", "next", "sources")
  const retained = await retainProviderOutputSources({ artifactDir, paths: [handler, appDir], roots: [srcDir] })

  await expect(readFile(retained.resolve(handler), "utf8")).resolves.toContain("retained")
  const retainedFiles = await readdir(artifactDir, { recursive: true })
  expect(retainedFiles.filter(file => file.split(sep).some(segment => segment === ".vitehub" || segment === ".output"))).toEqual([])
})

it("retains the tsconfig project references of a Nuxt app outside its source root", async () => {
  const appDir = await mkdtemp(join(tmpdir(), "vitehub-provider-tsconfig-references-"))
  tempDirs.push(appDir)
  const srcDir = join(appDir, "app")
  const handler = join(appDir, "server", "workflow.ts")
  const appTsconfig = join(appDir, ".nuxt", "tsconfig.app.json")
  const serverTsconfig = join(appDir, ".nuxt", "tsconfig.server.json")
  await Promise.all([mkdir(srcDir, { recursive: true }), mkdir(dirname(handler), { recursive: true }), mkdir(dirname(appTsconfig), { recursive: true })])
  await Promise.all([
    writeFile(join(appDir, "package.json"), "{\"type\":\"module\"}\n"),
    writeFile(join(appDir, "tsconfig.json"), JSON.stringify({ files: [], references: [{ path: "./.nuxt/tsconfig.app.json" }, { path: "./.nuxt/tsconfig.server.json" }] })),
    writeFile(appTsconfig, "{}\n"),
    writeFile(serverTsconfig, "{}\n"),
    writeFile(join(srcDir, "app.vue"), "<template><div /></template>\n"),
    writeFile(handler, "export const value: string = \"retained\"\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(appDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [srcDir],
  })

  await expect(readFile(retained.resolve(appTsconfig), "utf8")).resolves.toBe("{}\n")
  await expect(readFile(retained.resolve(serverTsconfig), "utf8")).resolves.toBe("{}\n")
  const outfile = join(appDir, ".vitehub", "bundle.mjs")
  await bundleEsmEntry(retained.resolve(handler), outfile, { platform: "node" })
  await expect(import(pathToFileURL(outfile).href)).resolves.toMatchObject({ value: "retained" })
})

it("resolves tsconfig project references relative to the config and reads a directory as its tsconfig.json", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-tsconfig-project-paths-"))
  tempDirs.push(workspace)
  const appDir = join(workspace, "app")
  const srcDir = join(appDir, "app")
  const handler = join(appDir, "server", "workflow.ts")
  const custom = join(appDir, "shared", "custom.json")
  const sharedConfig = join(workspace, "shared", "tsconfig.json")
  const sharedFile = join(workspace, "shared", "unrelated.txt")
  const base = join(workspace, "config", "base.json")
  await Promise.all([srcDir, dirname(handler), dirname(custom), dirname(sharedConfig), dirname(base)].map(directory => mkdir(directory, { recursive: true })))
  await Promise.all([
    writeFile(join(appDir, "package.json"), "{\"type\":\"module\"}\n"),
    writeFile(join(appDir, "tsconfig.json"), JSON.stringify({ files: [], references: [{ path: "shared/custom.json" }, { path: "../shared" }] })),
    writeFile(custom, "{}\n"),
    writeFile(sharedConfig, JSON.stringify({ extends: "../config/base.json" })),
    writeFile(sharedFile, "not a config\n"),
    writeFile(base, "{}\n"),
    writeFile(join(srcDir, "app.vue"), "<template><div /></template>\n"),
    writeFile(handler, "export const value: string = \"retained\"\n"),
  ])

  const artifactDir = join(appDir, ".vitehub", "workflow-generations", "one", "sources")
  const retained = await retainProviderOutputSources({ artifactDir, paths: [handler], roots: [srcDir] })

  await expect(readFile(retained.resolve(custom), "utf8")).resolves.toBe("{}\n")
  await expect(readFile(retained.resolve(sharedConfig), "utf8")).resolves.toContain("../config/base.json")
  await expect(readFile(retained.resolve(base), "utf8")).resolves.toBe("{}\n")
  const retainedFiles = await readdir(artifactDir, { recursive: true })
  expect(retainedFiles.some(file => file.endsWith("unrelated.txt"))).toBe(false)
  const outfile = join(appDir, ".vitehub", "bundle.mjs")
  await bundleEsmEntry(retained.resolve(handler), outfile, { platform: "node" })
  await expect(import(pathToFileURL(outfile).href)).resolves.toMatchObject({ value: "retained" })
})

it.each([{}, { files: ["dist"] }])("relinks nested workspace dependency trees (publish options: %j)", async (publishOptions) => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-nested-dependencies-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "apps", "web")
  const handler = join(rootDir, "server", "workflow.mjs")
  const nestedPackage = join(workspace, "packages", "docs")
  const nestedEntry = join(nestedPackage, "src", "index.mjs")
  const nestedDependencyRoot = join(nestedPackage, "node_modules", "fixture-dependency")
  const nestedDependency = join(nestedDependencyRoot, "index.mjs")
  await Promise.all([
    mkdir(dirname(handler), { recursive: true }),
    mkdir(dirname(nestedDependency), { recursive: true }),
    mkdir(dirname(nestedEntry), { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(workspace, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n  - packages/*\n"),
    writeFile(join(rootDir, "package.json"), "{\"type\":\"module\"}\n"),
    writeFile(join(nestedPackage, "package.json"), JSON.stringify({ type: "module", ...publishOptions })),
    writeFile(join(nestedDependencyRoot, "package.json"), "{\"exports\":\"./index.mjs\",\"type\":\"module\"}\n"),
    writeFile(handler, 'export { value } from "../../../packages/docs/src/index.mjs"\n'),
    writeFile(nestedEntry, 'export { value } from "fixture-dependency"\n'),
    writeFile(nestedDependency, 'export const value = "nested dependency"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  await expect(import(pathToFileURL(retained.resolve(handler)).href)).resolves.toMatchObject({ value: "nested dependency" })
  expect((await lstat(retained.resolve(nestedDependencyRoot))).isSymbolicLink()).toBe(true)
})

it("retains relative dependencies beside a requested output entry", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-requested-output-"))
  tempDirs.push(rootDir)
  const entry = join(rootDir, "dist", "index.js")
  const chunk = join(rootDir, "dist", "chunk.js")
  const unrelatedOutput = join(rootDir, ".output", "server", "index.mjs")
  await Promise.all([mkdir(dirname(entry), { recursive: true }), mkdir(dirname(unrelatedOutput), { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), '{"type":"module"}\n'),
    writeFile(entry, 'export { value } from "./chunk.js"\n'),
    writeFile(chunk, 'export const value = "retained"\n'),
    writeFile(unrelatedOutput, "export default {}\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [entry],
    roots: [rootDir],
  })

  await expect(import(pathToFileURL(retained.resolve(entry)).href)).resolves.toMatchObject({ value: "retained" })
  await expect(readFile(retained.resolve(unrelatedOutput), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
})

it("scopes markerless generated inputs to their provider output", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-markerless-output-"))
  tempDirs.push(rootDir)
  const entry = join(rootDir, ".vitehub", "database", "schema", "default.ts")
  const chunk = join(rootDir, ".vitehub", "database", "schema", "chunk.ts")
  const unrelatedWorkflow = join(rootDir, ".vitehub", "workflow", "sources", "stale.ts")
  const unrelatedData = join(rootDir, ".vitehub", "data", "database", "sqlite.db")
  await Promise.all([entry, chunk, unrelatedWorkflow, unrelatedData].map(file => mkdir(dirname(file), { recursive: true })))
  await Promise.all([
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(entry, 'export { value } from "./chunk"\n'),
    writeFile(chunk, 'export const value = "retained"\n'),
    writeFile(unrelatedWorkflow, "throw new Error('unrelated output must not be retained')\n"),
    writeFile(unrelatedData, "local data must not be retained\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "database-generations", "one", "sources"),
    paths: [entry],
    roots: [rootDir],
  })

  await expect(readFile(retained.resolve(entry), "utf8")).resolves.toContain("./chunk")
  await expect(readFile(retained.resolve(chunk), "utf8")).resolves.toContain("retained")
  await expect(readFile(retained.resolve(unrelatedWorkflow), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  await expect(readFile(retained.resolve(unrelatedData), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
})

it("preserves aliases that import above a directory named sources", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-custom-alias-"))
  tempDirs.push(rootDir)
  const entry = join(rootDir, ".vitehub", "custom", "sources", "entry.mjs")
  const shared = join(rootDir, ".vitehub", "custom", "shared.mjs")
  const unrelated = join(rootDir, ".vitehub", "workflow", "sources", "stale.mjs")
  await Promise.all([entry, shared, unrelated].map(file => mkdir(dirname(file), { recursive: true })))
  await Promise.all([
    writeFile(join(rootDir, "package.json"), '{"type":"module"}\n'),
    writeFile(entry, 'export { value } from "../shared.mjs"\n'),
    writeFile(shared, 'export const value = "retained"\n'),
    writeFile(unrelated, "throw new Error('unrelated output must not be retained')\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [entry],
    roots: [rootDir],
  })

  await expect(import(pathToFileURL(retained.resolve(entry)).href)).resolves.toMatchObject({ value: "retained" })
  await expect(readFile(retained.resolve(unrelated), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
})

it("retains explicitly requested sources in transient Drizzle generation directories", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-requested-transient-"))
  tempDirs.push(rootDir)
  const requestedFile = join(rootDir, ".drizzle-generate-one", "runtime.mjs")
  await mkdir(dirname(requestedFile), { recursive: true })
  await Promise.all([
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(requestedFile, 'export const generation = "retained"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "database-generations", "one", "sources"),
    paths: [requestedFile],
    roots: [rootDir],
  })

  await expect(readFile(retained.resolve(requestedFile), "utf8")).resolves.toContain("retained")
})

it("retains an aliased package with its relative import base", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-alias-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "app")
  const packageDir = join(workspace, "email")
  const alias = join(packageDir, "src", "definition.ts")
  const config = join(packageDir, "src", "config.ts")
  await Promise.all([mkdir(rootDir, { recursive: true }), mkdir(dirname(alias), { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(join(packageDir, "package.json"), "{}\n"),
    writeFile(alias, 'export { value } from "./config"\n'),
    writeFile(config, 'export const value = "old"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "schedule-generations", "one", "sources"),
    paths: [alias],
    roots: [rootDir],
  })
  await writeFile(config, 'export const value = "new"\n')

  await expect(readFile(join(dirname(retained.resolve(alias)), "config.ts"), "utf8")).resolves.toContain("old")
})

it("bounds provider staging while retaining temporary-root package metadata", async () => {
  const previousTemporaryDirectories = {
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    TMPDIR: process.env.TMPDIR,
  }
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-staging-boundary-"))
  tempDirs.push(workspace)
  try {
    process.env.TEMP = workspace
    process.env.TMP = workspace
    process.env.TMPDIR = workspace
    const rootDir = join(workspace, "apps", "web")
    const handler = join(rootDir, "server", "agent.ts")
    const policy = join(workspace, "shared", "policy.js")
    const unrelated = join(workspace, "unrelated.txt")
    await Promise.all([mkdir(dirname(handler), { recursive: true }), mkdir(dirname(policy), { recursive: true })])
    await Promise.all([
      writeFile(join(workspace, "package.json"), '{"private":true,"type":"commonjs"}\n'),
      writeFile(handler, "export default {}\n"),
      writeFile(policy, 'module.exports = "retained policy"\n'),
      writeFile(unrelated, "not retained\n"),
    ])

    const retained = await retainProviderOutputSources({
      artifactDir: join(rootDir, ".vitehub", "agent-generations", "one", "sources"),
      paths: [handler, policy],
      roots: [rootDir],
    })
    await writeFile(join(workspace, "package.json"), '{"private":true,"type":"module"}\n')

    await expect(readFile(retained.resolve(handler), "utf8")).resolves.toContain("export default")
    const retainedPackageJson = retained.resolve(join(workspace, "package.json"))
    await expect(readFile(retainedPackageJson, "utf8")).resolves.toContain('"type":"commonjs"')
    await expect(readFile(join(dirname(retainedPackageJson), "unrelated.txt"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
    const execution = spawnSync(process.execPath, [retained.resolve(policy)], { encoding: "utf8" })
    expect(execution.stderr).toBe("")
    expect(execution.status).toBe(0)
  }
  finally {
    for (const [name, value] of Object.entries(previousTemporaryDirectories)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

it("retains package siblings imported by an aliased output entry", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-package-output-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "app")
  const packageDir = join(workspace, "package")
  const entry = join(packageDir, "dist", "index.js")
  const asset = join(packageDir, "assets", "value.js")
  await Promise.all([mkdir(rootDir, { recursive: true }), mkdir(dirname(entry), { recursive: true }), mkdir(dirname(asset), { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(join(packageDir, "package.json"), '{"type":"module"}\n'),
    writeFile(entry, 'export { value } from "../assets/value.js"\n'),
    writeFile(asset, 'export const value = "retained"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [entry],
    roots: [rootDir],
  })

  await expect(import(pathToFileURL(retained.resolve(entry)).href)).resolves.toMatchObject({ value: "retained" })
})

it("retains sibling chunks behind an installed package alias", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-package-chunk-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "app")
  const packageDir = join(rootDir, "node_modules", "fixture-package")
  const entry = join(packageDir, "dist", "index.js")
  const chunk = join(packageDir, "dist", "chunk.js")
  await mkdir(dirname(entry), { recursive: true })
  await Promise.all([
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(join(packageDir, "package.json"), '{"type":"module"}\n'),
    writeFile(entry, 'export { value } from "./chunk.js"\n'),
    writeFile(chunk, 'export const value = "retained"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "agent-generations", "one", "sources"),
    paths: [entry],
    roots: [rootDir],
  })
  await writeFile(chunk, 'export const value = "changed"\n')

  await expect(import(pathToFileURL(retained.resolve(entry)).href)).resolves.toMatchObject({ value: "retained" })
})

it("retains package closures behind an earlier retained source", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-nested-retained-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "app")
  const packageDir = join(rootDir, ".vitehub", "queue-generations", "one", "sources", "2")
  const dependencyDir = join(rootDir, "node_modules", "fixture-dependency")
  const entry = join(packageDir, "dist", "index.js")
  const chunk = join(packageDir, "dist", "chunk.js")
  await Promise.all([mkdir(dirname(entry), { recursive: true }), mkdir(dependencyDir, { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(join(packageDir, "package.json"), '{"type":"module"}\n'),
    writeFile(entry, 'export { value } from "./chunk.js"\nexport { dependency } from "fixture-dependency"\n'),
    writeFile(chunk, 'export const value = "retained"\n'),
    writeFile(join(dependencyDir, "package.json"), '{"exports":"./index.js","type":"module"}\n'),
    writeFile(join(dependencyDir, "index.js"), 'export const dependency = "linked"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "queue-generations", "one", "runtime-sources"),
    paths: [entry],
    roots: [rootDir],
  })

  await expect(import(pathToFileURL(retained.resolve(entry)).href)).resolves.toMatchObject({
    dependency: "linked",
    value: "retained",
  })
})

it("preserves workspace-relative imports from generated sources without their own package", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-generated-workspace-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "app")
  const entry = join(rootDir, ".vitehub", "blob-generations", "one", "sources", "runtime.mjs")
  const dependency = join(workspace, "packages", "blob", "dist", "runtime.js")
  const unrelatedOutput = join(rootDir, ".vitehub", "workflow", "sources", "stale.ts")
  await Promise.all([mkdir(dirname(entry), { recursive: true }), mkdir(dirname(dependency), { recursive: true }), mkdir(dirname(unrelatedOutput), { recursive: true })])
  await Promise.all([
    writeFile(join(workspace, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n"),
    writeFile(join(rootDir, "package.json"), '{"type":"module"}\n'),
    writeFile(entry, 'export { value } from "../../../../../packages/blob/dist/runtime.js"\n'),
    writeFile(dependency, 'export const value = "retained"\n'),
    writeFile(unrelatedOutput, "throw new Error('unrelated output must not be retained')\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "queue-generations", "one", "runtime-sources"),
    paths: [entry],
    roots: [rootDir],
  })

  await expect(import(pathToFileURL(retained.resolve(entry)).href)).resolves.toMatchObject({ value: "retained" })
  await expect(readFile(retained.resolve(unrelatedOutput), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
})

it("retains pnpm package roots referenced by generated Provider Output", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-pnpm-output-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "app")
  const packageRoot = join(rootDir, "node_modules", "parent", "node_modules", ".pnpm", "@vite-hub+database@fixture", "node_modules", "@vite-hub", "database")
  const runtime = join(packageRoot, "dist", "runtime", "agent.js")
  const entry = join(rootDir, ".vitehub", "database-generations", "one", "output", "cloudflare-runtime.mjs")
  const outfile = join(workspace, "bundle.mjs")
  await Promise.all([mkdir(dirname(entry), { recursive: true }), mkdir(dirname(runtime), { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), '{"type":"module"}\n'),
    writeFile(join(packageRoot, "package.json"), '{"name":"@vite-hub/database","type":"module"}\n'),
    writeFile(runtime, 'export const runtime = "retained"\n'),
    writeFile(entry, `export { runtime } from ${JSON.stringify(relative(dirname(entry), runtime))}\n`),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [entry],
    roots: [rootDir],
  })
  const retainedEntry = retained.resolve(entry)
  const retainedPackageRoot = join(dirname(retainedEntry), "../../../../node_modules/parent/node_modules/.pnpm/@vite-hub+database@fixture")

  expect(existsSync(retainedPackageRoot)).toBe(true)
  await bundleEsmEntry(retainedEntry, outfile, { platform: "node" })
  await expect(import(pathToFileURL(outfile).href)).resolves.toMatchObject({ runtime: "retained" })
})

it.each([false, true])("publishes external pnpm runtime imports without the workspace (symlink: %s)", async (linked) => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-external-pnpm-"))
  const deployment = await mkdtemp(join(tmpdir(), "vitehub-provider-pnpm-deployment-"))
  tempDirs.push(workspace, deployment)
  const rootDir = join(workspace, "app")
  const packageRoot = join(workspace, "node_modules", ".pnpm", "database@fixture", "node_modules", "database")
  const runtime = join(packageRoot, "dist", "runtime.mjs")
  const entry = join(rootDir, ".vitehub", "database-generations", "one", "output", "runtime.mjs")
  await Promise.all([mkdir(dirname(entry), { recursive: true }), mkdir(dirname(runtime), { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/app.git\n"),
    writeFile(join(rootDir, "package.json"), '{"type":"module"}\n'),
    writeFile(join(packageRoot, "package.json"), '{"name":"database","type":"module"}\n'),
    writeFile(runtime, 'export { value } from "./value.mjs"\n'),
    writeFile(join(dirname(runtime), "value.mjs"), 'export const value = "retained"\n'),
  ])
  const dependency = linked ? join(rootDir, "node_modules", "database", "dist", "runtime.mjs") : runtime
  if (linked) {
    await mkdir(join(rootDir, "node_modules"), { recursive: true })
    await symlink(packageRoot, join(rootDir, "node_modules", "database"), "dir")
  }
  await writeFile(entry, `export { value } from ${JSON.stringify(relative(dirname(entry), dependency))}\n`)
  const artifactDir = join(rootDir, ".vitehub", "workflow-generations", "one", "sources")
  const retained = await retainProviderOutputSources({ artifactDir, paths: [entry], roots: [rootDir] })
  const deployedEntry = join(deployment, relative(artifactDir, retained.resolve(entry)))
  const bundleFile = join(await mkdtemp(join(tmpdir(), "vitehub-provider-pnpm-bundle-")), "index.mjs")
  tempDirs.push(dirname(bundleFile))
  await writeFile(bundleFile, `const sources = ${JSON.stringify(join(artifactDir, "0"))}\n`)
  await publishProviderSourcesToDeploymentOutputs({
    publishedSourcesDir: artifactDir,
    destinations: [{ files: [bundleFile], runtimeSourcesDir: "./sources", sourcesDir: deployment }],
  })
  await rm(workspace, { recursive: true, force: true })
  await expect(import(pathToFileURL(deployedEntry).href)).resolves.toMatchObject({ value: "retained" })
})

it("retains only the requested UUID generation for a generated runtime alias", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-generation-alias-"))
  tempDirs.push(rootDir)
  const entry = join(rootDir, ".vitehub", "blob-generations", "requested", "vercel-runtime.mjs")
  const dependency = join(dirname(entry), "runtime-chunk.mjs")
  const stale = join(rootDir, ".vitehub", "blob-generations", "stale", "vercel-runtime.mjs")
  await Promise.all([mkdir(dirname(entry), { recursive: true }), mkdir(dirname(stale), { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), '{"type":"module"}\n'),
    writeFile(entry, 'export { value } from "./runtime-chunk.mjs"\n'),
    writeFile(dependency, 'export const value = "retained"\n'),
    writeFile(stale, "throw new Error('stale generation must not be retained')\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "queue-generations", "one", "runtime-sources"),
    paths: [entry],
    roots: [rootDir],
  })

  await expect(import(pathToFileURL(retained.resolve(entry)).href)).resolves.toMatchObject({ value: "retained" })
  await expect(readFile(retained.resolve(stale), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
})

it("preserves the import base for nested generation-like aliases", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-nested-generation-alias-"))
  tempDirs.push(rootDir)
  const entry = join(rootDir, ".vitehub", "custom", "tool-generations", "one", "runtime.mjs")
  const shared = join(rootDir, ".vitehub", "custom", "shared.mjs")
  const stale = join(rootDir, ".vitehub", "blob-generations", "stale", "vercel-runtime.mjs")
  await Promise.all([entry, shared, stale].map(file => mkdir(dirname(file), { recursive: true })))
  await Promise.all([
    writeFile(join(rootDir, "package.json"), '{"type":"module"}\n'),
    writeFile(entry, 'export { value } from "../../shared.mjs"\n'),
    writeFile(shared, 'export const value = "retained"\n'),
    writeFile(stale, "throw new Error('stale generation must not be retained')\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "queue-generations", "one", "runtime-sources"),
    paths: [entry],
    roots: [rootDir],
  })

  await expect(import(pathToFileURL(retained.resolve(entry)).href)).resolves.toMatchObject({ value: "retained" })
  await expect(readFile(retained.resolve(stale), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
})

it("retains relative imports that escape a package-scoped Vite root", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-workspace-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "apps", "web")
  const handler = join(rootDir, "server", "queues", "sync.ts")
  const shared = join(workspace, "packages", "shared", "src", "index.ts")
  await Promise.all([mkdir(dirname(handler), { recursive: true }), mkdir(dirname(shared), { recursive: true })])
  await Promise.all([
    writeFile(join(workspace, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n  - packages/*\n"),
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(handler, 'export { value } from "../../../../packages/shared/src/index"\n'),
    writeFile(shared, 'export const value = "old"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "queue-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })
  await writeFile(shared, 'export const value = "new"\n')

  const retainedHandler = retained.resolve(handler)
  await expect(readFile(join(dirname(retainedHandler), "../../../../packages/shared/src/index.ts"), "utf8")).resolves.toContain("old")
  expect(retained.resolve(rootDir)).toBe(dirname(dirname(dirname(retainedHandler))))
})

it("retains static imports outside the nearest source closure", async () => {
  const container = await mkdtemp(join(tmpdir(), "vitehub-provider-escaped-source-"))
  tempDirs.push(container)
  const rootDir = join(container, "app")
  const handler = join(rootDir, "server", "handler.mjs")
  const shared = join(container, "shared", "value.mjs")
  await Promise.all([mkdir(dirname(handler), { recursive: true }), mkdir(dirname(shared), { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/app.git\n"),
    writeFile(join(rootDir, "package.json"), "{\"type\":\"module\"}\n"),
    writeFile(handler, 'export { value } from "../../shared/value.mjs"\n'),
    writeFile(shared, 'export const value = "captured"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })
  await writeFile(shared, 'export const value = "changed"\n')

  await expect(import(pathToFileURL(retained.resolve(handler)).href)).resolves.toMatchObject({ value: "captured" })
  await expect(readFile(retained.resolve(shared), "utf8")).resolves.toContain("captured")
})

it("preserves dependencies for imports outside the nearest source closure", async () => {
  const container = await mkdtemp(join(tmpdir(), "vitehub-provider-escaped-dependency-"))
  tempDirs.push(container)
  const rootDir = join(container, "app")
  const handler = join(rootDir, "server", "handler.mjs")
  const shared = join(container, "shared", "value.mjs")
  const dependency = join(container, "node_modules", "fixture-dependency")
  await Promise.all([
    mkdir(dirname(handler), { recursive: true }),
    mkdir(dirname(shared), { recursive: true }),
    mkdir(dependency, { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/app.git\n"),
    writeFile(join(rootDir, "package.json"), "{\"type\":\"module\"}\n"),
    writeFile(handler, 'export { value } from "../../shared/value.mjs"\n'),
    writeFile(shared, 'export { value } from "fixture-dependency"\n'),
    writeFile(join(dependency, "package.json"), '{"exports":"./index.mjs","type":"module"}\n'),
    writeFile(join(dependency, "index.mjs"), 'export const value = "retained"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  await expect(import(pathToFileURL(retained.resolve(handler)).href)).resolves.toMatchObject({ value: "retained" })
})

it.each(["installed", "pnpm", "linked"])("snapshots descendants of explicitly requested dependency directories (%s)", async (layout) => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-dependency-directory-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "app")
  const packageDir = layout === "linked"
    ? join(workspace, "packages", "fixture-package")
    : layout === "pnpm"
      ? join(rootDir, "node_modules", ".pnpm", "fixture-package@1.0.0", "node_modules", "fixture-package")
      : join(rootDir, "node_modules", "fixture-package")
  const entry = join(packageDir, "dist", "index.js")
  await Promise.all([mkdir(rootDir, { recursive: true }), mkdir(dirname(entry), { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), '{"name":"app"}\n'),
    writeFile(join(packageDir, "package.json"), '{"name":"fixture-package","type":"module"}\n'),
    writeFile(entry, 'export const value = "captured"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [packageDir],
    roots: [rootDir],
  })
  await writeFile(entry, 'export const value = "changed"\n')

  await expect(readFile(retained.resolve(entry), "utf8")).resolves.toContain('"captured"')
  expect(retained.resolve(entry)).toBe(join(retained.resolve(packageDir), "dist", "index.js"))
  await rm(packageDir, { recursive: true })
  await expect(readFile(retained.resolve(entry), "utf8")).resolves.toContain('"captured"')
})

it.each(["installed", "pnpm"])("reads installed dependencies in place when the project root is requested (%s)", async (layout) => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-requested-root-"))
  tempDirs.push(rootDir)
  const packageDir = layout === "pnpm"
    ? join(rootDir, "node_modules", ".pnpm", "vite-hub@1.0.0", "node_modules", "vite-hub")
    : join(rootDir, "node_modules", "vite-hub")
  const runtime = join(packageDir, "dist", "runtime.js")
  const handler = join(rootDir, "server", "workflows", "welcome.ts")
  await Promise.all([dirname(runtime), dirname(handler)].map(directory => mkdir(directory, { recursive: true })))
  await Promise.all([
    writeFile(join(rootDir, "package.json"), '{"name":"app"}\n'),
    writeFile(join(packageDir, "package.json"), '{"name":"vite-hub","type":"module"}\n'),
    writeFile(runtime, 'export const runtime = "installed"\n'),
    writeFile(handler, 'export default () => "welcome"\n'),
  ])
  const aliases = { "vite-hub/runtime": runtime }

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [...providerOutputAliasSources(aliases, [rootDir]), rootDir, join(rootDir, "server"), handler],
    roots: [rootDir],
  })

  expect(retained.resolve(handler)).toBe(join(retained.resolve(rootDir), "server", "workflows", "welcome.ts"))
  expect(retained.resolve(runtime)).toBe(runtime)
  expect(retainProviderOutputAliases(aliases, retained)["vite-hub/runtime"]).toBe(runtime)
})

it.each([false, true])("prefers explicitly retained dependency directories over importing roots (directory first: %s)", async (directoryFirst) => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-competing-roots-"))
  tempDirs.push(workspace)
  const roots = [join(workspace, "app-one"), join(workspace, "app-two")]
  const packageDir = join(workspace, "packages", "fixture-package")
  const entry = join(packageDir, "dist", "index.js")
  const handlers = roots.map(root => join(root, "handler.js"))
  await Promise.all([...roots, dirname(entry)].map(directory => mkdir(directory, { recursive: true })))
  await Promise.all([
    ...roots.map(root => writeFile(join(root, "package.json"), '{"type":"module"}\n')),
    ...handlers.map(handler => writeFile(handler, `export { value } from ${JSON.stringify(entry)}\n`)),
    writeFile(join(packageDir, "package.json"), '{"name":"fixture-package","type":"module"}\n'),
    writeFile(entry, 'export const value = "captured"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(workspace, "sources"),
    paths: directoryFirst ? [packageDir, ...handlers] : [...handlers, packageDir],
    roots,
  })
  await rm(packageDir, { recursive: true })

  expect(retained.resolve(entry)).toBe(join(retained.resolve(packageDir), relative(packageDir, entry)))
  await expect(readFile(retained.resolve(entry), "utf8")).resolves.toContain('"captured"')
})

it("preserves installed package dependency resolution", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-package-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "app")
  const packageDir = join(rootDir, "node_modules", "fixture-package")
  const dependencyDir = join(rootDir, "node_modules", "fixture-dependency")
  const entry = join(packageDir, "dist", "index.js")
  await Promise.all([mkdir(dirname(entry), { recursive: true }), mkdir(dependencyDir, { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(join(rootDir, "node_modules", ".package-lock.json"), "{}\n"),
    writeFile(join(packageDir, "package.json"), '{"type":"module"}\n'),
    writeFile(entry, 'export { value } from "fixture-dependency"\n'),
    writeFile(join(dependencyDir, "package.json"), '{"exports":"./index.js","type":"module"}\n'),
    writeFile(join(dependencyDir, "index.js"), 'export const value = "retained"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [entry],
    roots: [rootDir],
  })

  await expect(import(pathToFileURL(retained.resolve(entry)).href)).resolves.toMatchObject({ value: "retained" })
})

it("bounds installed package dependencies to the package's containing node_modules", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-package-boundary-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "app")
  const packageNodeModules = join(rootDir, "node_modules", ".pnpm", "fixture-package@1.0.0", "node_modules")
  const packageDir = join(packageNodeModules, "fixture-package")
  const dependencyDir = join(packageNodeModules, "fixture-dependency")
  const unrelatedDependencyDir = join(rootDir, "node_modules", "fixture-unrelated")
  const installedPackageDir = join(rootDir, "node_modules", "fixture-package")
  const entry = join(installedPackageDir, "dist", "index.js")
  await Promise.all([
    mkdir(join(packageDir, "dist"), { recursive: true }),
    mkdir(dependencyDir, { recursive: true }),
    mkdir(unrelatedDependencyDir, { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(join(packageDir, "package.json"), '{"type":"module"}\n'),
    writeFile(join(packageDir, "dist", "index.js"), 'export { value } from "fixture-dependency"\n'),
    writeFile(join(dependencyDir, "package.json"), '{"exports":"./index.js","type":"module"}\n'),
    writeFile(join(dependencyDir, "index.js"), 'export const value = "retained"\n'),
    writeFile(join(unrelatedDependencyDir, "package.json"), '{"exports":"./index.js","type":"module"}\n'),
    writeFile(join(unrelatedDependencyDir, "index.js"), 'export const unrelated = true\n'),
  ])
  await symlink(packageDir, installedPackageDir, process.platform === "win32" ? "junction" : "dir")

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [entry],
    roots: [rootDir],
  })
  const retainedPackageDir = dirname(dirname(retained.resolve(entry)))

  await expect(import(pathToFileURL(retained.resolve(entry)).href)).resolves.toMatchObject({ value: "retained" })
  await expect(readFile(join(retainedPackageDir, "node_modules", "fixture-unrelated", "index.js"), "utf8"))
    .rejects.toMatchObject({ code: "ENOENT" })
})

it("snapshots requested symlinked directories inside the retained generation", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-symlink-source-"))
  const skillSource = await mkdtemp(join(tmpdir(), "vitehub-provider-symlink-target-"))
  tempDirs.push(rootDir, skillSource)
  const handler = join(rootDir, "server", "agents", "review", "agent.ts")
  const skills = join(dirname(handler), "skills")
  const skill = join(skillSource, "review", "SKILL.md")
  await Promise.all([mkdir(dirname(handler), { recursive: true }), mkdir(dirname(skill), { recursive: true })])
  await Promise.all([
    writeFile(handler, "export default {}\n"),
    writeFile(skill, "# Captured\n"),
  ])
  await symlink(skillSource, skills)

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "agent-generations", "one", "sources"),
    paths: [handler, skills],
    roots: [rootDir],
  })
  await writeFile(skill, "# Changed\n")

  expect((await lstat(retained.resolve(skills))).isSymbolicLink()).toBe(false)
  await expect(readFile(join(retained.resolve(skills), "review", "SKILL.md"), "utf8")).resolves.toBe("# Captured\n")
})

it("snapshots requested symlinked files inside the retained generation", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-symlinked-file-source-"))
  const fileSource = await mkdtemp(join(tmpdir(), "vitehub-provider-symlinked-file-target-"))
  tempDirs.push(rootDir, fileSource)
  const target = join(fileSource, "agent.ts")
  const handler = join(rootDir, "server", "agents", "review.ts")
  await Promise.all([mkdir(dirname(handler), { recursive: true }), writeFile(target, 'export const value = "captured"\n')])
  await symlink(target, handler)

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "agent-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })
  await writeFile(target, 'export const value = "changed"\n')

  expect((await lstat(retained.resolve(handler))).isSymbolicLink()).toBe(false)
  await expect(readFile(retained.resolve(handler), "utf8")).resolves.toContain('value = "captured"')
})

it("retains modules that a generated registry imports through its symlinked generation directory", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-generated-registry-"))
  tempDirs.push(rootDir)
  const generationDir = join(rootDir, ".vitehub", "sandbox-task", ".runtime-generations", "runtime-one")
  const runtimeDir = join(rootDir, ".vitehub", "sandbox-task", "runtime")
  await mkdir(join(generationDir, "sandbox-task-definitions"), { recursive: true })
  await Promise.all([
    writeFile(join(generationDir, "sandbox-task-registry.mjs"), [
      "export default {",
      "  analyze: { load: async () => import(\"./sandbox-task-definitions/analyze.mjs\") },",
      "}",
      "",
    ].join("\n")),
    writeFile(join(generationDir, "sandbox-task-definitions", "analyze.mjs"), "export default { name: \"analyze\" }\n"),
  ])
  await symlink(generationDir, runtimeDir, process.platform === "win32" ? "junction" : "dir")
  const appDir = join(rootDir, "app")
  await mkdir(appDir)
  await writeFile(join(rootDir, "package.json"), JSON.stringify({ name: "app", private: true, type: "module" }))
  const registry = join(runtimeDir, "sandbox-task-registry.mjs")

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [registry],
    roots: [appDir],
  })
  const outfile = join(rootDir, "registry-bundle.mjs")
  await bundleEsmEntry(retained.resolve(registry), outfile, { platform: "neutral" })

  await expect(readFile(join(dirname(retained.resolve(registry)), "sandbox-task-definitions", "analyze.mjs"), "utf8"))
    .resolves.toContain("\"analyze\"")
  await expect(readFile(outfile, "utf8")).resolves.toContain("\"analyze\"")
})

it("snapshots requested files beneath symlinked directories", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-symlinked-parent-source-"))
  const handlerSource = await mkdtemp(join(tmpdir(), "vitehub-provider-symlinked-parent-target-"))
  tempDirs.push(rootDir, handlerSource)
  const handlers = join(rootDir, "server", "agents")
  const handler = join(handlers, "review.ts")
  await Promise.all([
    mkdir(dirname(handlers), { recursive: true }),
    mkdir(join(handlerSource, ".git"), { recursive: true }),
    mkdir(join(handlerSource, "node_modules", "ignored"), { recursive: true }),
    mkdir(join(handlerSource, ".vitehub"), { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(handlerSource, "review.ts"), 'export const value = "captured"\n'),
    writeFile(join(handlerSource, "unrelated.ts"), "export const unrelated = true\n"),
    writeFile(join(handlerSource, ".git", "config"), "ignored\n"),
    writeFile(join(handlerSource, "node_modules", "ignored", "index.js"), "ignored\n"),
    writeFile(join(handlerSource, ".vitehub", "generated.ts"), "ignored\n"),
  ])
  await symlink(handlerSource, handlers)

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "agent-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })
  await writeFile(join(handlerSource, "review.ts"), 'export const value = "changed"\n')

  expect((await lstat(dirname(retained.resolve(handler)))).isSymbolicLink()).toBe(false)
  await expect(readFile(retained.resolve(handler), "utf8")).resolves.toContain('value = "captured"')
  await expect(readFile(join(dirname(retained.resolve(handler)), "unrelated.ts"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  await expect(readFile(join(dirname(retained.resolve(handler)), ".git", "config"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  await expect(readFile(join(dirname(retained.resolve(handler)), "node_modules", "ignored", "index.js"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  await expect(readFile(join(dirname(retained.resolve(handler)), ".vitehub", "generated.ts"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
})

it("snapshots a symlinked configured root", async () => {
  const projectSource = await mkdtemp(join(tmpdir(), "vitehub-provider-linked-root-target-"))
  const rootContainer = await mkdtemp(join(tmpdir(), "vitehub-provider-linked-root-source-"))
  tempDirs.push(projectSource, rootContainer)
  const rootDir = join(rootContainer, "project")
  const sourceHandler = join(projectSource, "server", "agent.ts")
  const handler = join(rootDir, "server", "agent.ts")
  const sourceValue = join(projectSource, "value.mjs")
  await mkdir(dirname(sourceHandler), { recursive: true })
  await Promise.all([
    writeFile(join(projectSource, "package.json"), '{"imports":{"#value":"./value.mjs"},"type":"module"}\n'),
    writeFile(sourceHandler, 'export { value } from "#value"\n'),
    writeFile(sourceValue, 'export const value = "captured"\n'),
  ])
  await symlink(projectSource, rootDir, process.platform === "win32" ? "junction" : "dir")

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootContainer, "artifacts"),
    paths: [handler],
    roots: [rootDir],
  })
  await Promise.all([
    writeFile(join(projectSource, "package.json"), '{}\n'),
    writeFile(sourceValue, 'export const value = "changed"\n'),
  ])

  expect((await lstat(retained.resolve(rootDir))).isSymbolicLink()).toBe(false)
  await expect(readFile(join(retained.resolve(rootDir), "package.json"), "utf8")).resolves.toContain('"#value"')
  const execution = spawnSync(process.execPath, [
    "--input-type=module",
    "--eval",
    `import(${JSON.stringify(pathToFileURL(retained.resolve(handler)).href)}).then(module => process.stdout.write(module.value))`,
  ], { encoding: "utf8" })
  expect(execution.stderr).toBe("")
  expect(execution.stdout).toBe("captured")
  expect(execution.status).toBe(0)
})

it("resolves conditional package imports with their calling semantics", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-conditional-imports-"))
  tempDirs.push(rootDir)
  const esmHandler = join(rootDir, "server", "workflow.mjs")
  const commonjsHandler = join(rootDir, "server", "required.cjs")
  const importTarget = join(rootDir, "import-worktree", "index.mjs")
  const requireTarget = join(rootDir, "require-worktree", "index.cjs")
  const workerdTarget = join(rootDir, "workerd-worktree", "index.mjs")
  const nodeTarget = join(rootDir, "node-worktree", "index.mjs")
  const browserTarget = join(rootDir, "browser-worktree", "index.mjs")
  const defaultTarget = join(rootDir, "default-worktree", "index.mjs")
  await Promise.all([
    mkdir(dirname(esmHandler), { recursive: true }),
    mkdir(dirname(importTarget), { recursive: true }),
    mkdir(dirname(requireTarget), { recursive: true }),
    mkdir(dirname(workerdTarget), { recursive: true }),
    mkdir(dirname(nodeTarget), { recursive: true }),
    mkdir(dirname(browserTarget), { recursive: true }),
    mkdir(dirname(defaultTarget), { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), JSON.stringify({
      imports: {
        "#conditional": { workerd: "./workerd-worktree/index.mjs", import: "./import-worktree/index.mjs", require: "./require-worktree/index.cjs" },
        "#platform": { node: "./node-worktree/index.mjs", browser: "./browser-worktree/index.mjs", default: "./default-worktree/index.mjs" },
      },
      type: "module",
    })),
    writeFile(esmHandler, 'export { value } from "#conditional"\nexport { platform } from "#platform"\n'),
    writeFile(commonjsHandler, 'exports.value = require("#conditional").value\n'),
    writeFile(join(dirname(importTarget), ".git"), "gitdir: /tmp/import-worktree.git\n"),
    writeFile(importTarget, 'export const value = "imported"\n'),
    writeFile(join(dirname(requireTarget), ".git"), "gitdir: /tmp/require-worktree.git\n"),
    writeFile(requireTarget, 'exports.value = "required"\n'),
    writeFile(join(dirname(workerdTarget), ".git"), "gitdir: /tmp/workerd-worktree.git\n"),
    writeFile(workerdTarget, 'export const value = "workerd"\n'),
    writeFile(join(dirname(nodeTarget), ".git"), "gitdir: /tmp/node-worktree.git\n"),
    writeFile(nodeTarget, 'export const platform = "node"\n'),
    writeFile(join(dirname(browserTarget), ".git"), "gitdir: /tmp/browser-worktree.git\n"),
    writeFile(browserTarget, 'export const platform = "browser"\n'),
    writeFile(join(dirname(defaultTarget), ".git"), "gitdir: /tmp/default-worktree.git\n"),
    writeFile(defaultTarget, 'export const platform = "default"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [esmHandler, commonjsHandler],
    roots: [rootDir],
  })

  expect(spawnSync(process.execPath, [
    "--input-type=module",
    "--eval",
    `import(${JSON.stringify(pathToFileURL(retained.resolve(esmHandler)).href)}).then(module => { if (module.value !== "imported" || module.platform !== "node") process.exit(1) })`,
  ], { encoding: "utf8" })).toMatchObject({ status: 0, stderr: "" })
  expect(spawnSync(process.execPath, [
    "-e",
    "if (require(process.argv[1]).value !== 'required') process.exit(1)",
    retained.resolve(commonjsHandler),
  ], { encoding: "utf8" })).toMatchObject({ status: 0, stderr: "" })
  const workerdBundle = join(rootDir, ".vitehub", "workerd-bundle.mjs")
  await bundleEsmEntry(retained.resolve(esmHandler), workerdBundle, {
    conditions: ["workerd", "worker", "browser", "default"],
    platform: "neutral",
    rootDir: retained.resolve(rootDir),
  })
  await expect(readFile(workerdBundle, "utf8")).resolves.toContain('value = "workerd"')
  await expect(readFile(workerdBundle, "utf8")).resolves.toContain('platform = "browser"')
  const neutralBundle = join(rootDir, ".vitehub", "neutral-bundle.mjs")
  await bundleEsmEntry(retained.resolve(esmHandler), neutralBundle, {
    platform: "neutral",
    rootDir: retained.resolve(rootDir),
  })
  await expect(readFile(neutralBundle, "utf8")).resolves.toContain('platform = "default"')
})

it("preserves successful provider-condition traces when another condition rejects", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-partial-condition-trace-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.mjs")
  const nodeTarget = join(rootDir, "dist", "node.mjs")
  await Promise.all([mkdir(dirname(handler), { recursive: true }), mkdir(dirname(nodeTarget), { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), JSON.stringify({
      imports: { "#provider": { workerd: null, node: "./dist/node.mjs" } },
      type: "module",
    })),
    writeFile(handler, 'export { value } from "#provider"\n'),
    writeFile(nodeTarget, 'export const value = "node"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  await expect(import(pathToFileURL(retained.resolve(handler)).href)).resolves.toMatchObject({ value: "node" })
})

it("traces local package exports with every provider condition", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-conditional-exports-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.mjs")
  const workerdTarget = join(rootDir, "dist", "workerd.mjs")
  const defaultTarget = join(rootDir, "dist", "default.mjs")
  await Promise.all([mkdir(dirname(handler), { recursive: true }), mkdir(dirname(workerdTarget), { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), JSON.stringify({
      exports: { ".": { workerd: "./dist/workerd.mjs", default: "./dist/default.mjs" } },
      name: "fixture-provider-package",
      type: "module",
    })),
    writeFile(handler, 'export { value } from "fixture-provider-package"\n'),
    writeFile(workerdTarget, 'export const value = "workerd"\n'),
    writeFile(defaultTarget, 'export const value = "default"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })
  const workerdBundle = join(rootDir, ".vitehub", "conditional-export-workerd.mjs")
  await bundleEsmEntry(retained.resolve(handler), workerdBundle, {
    conditions: ["workerd", "worker", "browser", "default"],
    platform: "neutral",
    rootDir: retained.resolve(rootDir),
  })

  await expect(readFile(workerdBundle, "utf8")).resolves.toContain('value = "workerd"')
})

it("retains the tsconfig chain for a symlinked configured root", async () => {
  const projectSource = await mkdtemp(join(tmpdir(), "vitehub-provider-linked-tsconfig-target-"))
  const rootContainer = await mkdtemp(join(tmpdir(), "vitehub-provider-linked-tsconfig-source-"))
  tempDirs.push(projectSource, rootContainer)
  const rootDir = join(rootContainer, "project")
  const handler = join(rootDir, "server", "agent.ts")
  const sourceHandler = join(projectSource, "server", "agent.ts")
  const shared = join(projectSource, "shared", "value.ts")
  const baseConfig = join(projectSource, "config", "tsconfig.base.json")
  await Promise.all([mkdir(dirname(sourceHandler), { recursive: true }), mkdir(dirname(shared), { recursive: true }), mkdir(dirname(baseConfig), { recursive: true })])
  await Promise.all([
    writeFile(join(projectSource, "tsconfig.json"), '{"extends":"./config/tsconfig.base.json"}\n'),
    writeFile(baseConfig, '{"compilerOptions":{"baseUrl":"..","paths":{"@shared":["shared/value.ts"]}}}\n'),
    writeFile(sourceHandler, 'export { value } from "@shared"\n'),
    writeFile(shared, 'export const value = "captured"\n'),
  ])
  await symlink(projectSource, rootDir, process.platform === "win32" ? "junction" : "dir")

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootContainer, "artifacts"),
    paths: [handler],
    roots: [rootDir],
  })
  await Promise.all([
    writeFile(baseConfig, "{}\n"),
    writeFile(shared, 'export const value = "changed"\n'),
  ])

  const bundleFile = join(rootContainer, "bundle.mjs")
  await expect(readFile(join(retained.resolve(rootDir), "tsconfig.json"), "utf8")).resolves.toContain("tsconfig.base.json")
  await expect(readFile(join(retained.resolve(rootDir), "config", "tsconfig.base.json"), "utf8")).resolves.toContain("@shared")
  await expect(readFile(join(retained.resolve(rootDir), "shared", "value.ts"), "utf8")).resolves.toContain("captured")
  await bundleEsmEntry(retained.resolve(handler), bundleFile, { rootDir: retained.resolve(rootDir) })
  await expect(readFile(bundleFile, "utf8")).resolves.toContain("captured")
})

it("snapshots symlinks discovered through imported sources", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-imported-symlink-source-"))
  const linkedSource = await mkdtemp(join(tmpdir(), "vitehub-provider-imported-symlink-target-"))
  tempDirs.push(rootDir, linkedSource)
  const handler = join(rootDir, "server", "agent.mjs")
  const config = join(rootDir, "server", "config.mjs")
  const configTarget = join(linkedSource, "config.mjs")
  await mkdir(dirname(handler), { recursive: true })
  await Promise.all([
    writeFile(handler, 'export { value } from "./config.mjs"\n'),
    writeFile(configTarget, 'export const value = "captured"\n'),
  ])
  await symlink(configTarget, config)

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "agent-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })
  await writeFile(configTarget, 'export const value = "changed"\n')

  expect((await lstat(retained.resolve(config))).isSymbolicLink()).toBe(false)
  await expect(import(pathToFileURL(retained.resolve(handler)).href)).resolves.toMatchObject({ value: "captured" })
})

it("retains queried resources and their imports inside nested repositories", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-vite-import-trace-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "agent.ts")
  const resourceRepository = join(rootDir, "prompt-worktree")
  const workerRepository = join(rootDir, "worker-worktree")
  const importedRepository = join(rootDir, "imported-worktree")
  const unrelatedRepository = join(rootDir, "unrelated-worktree")
  await Promise.all([
    mkdir(dirname(handler), { recursive: true }),
    mkdir(resourceRepository, { recursive: true }),
    mkdir(workerRepository, { recursive: true }),
    mkdir(importedRepository, { recursive: true }),
    mkdir(unrelatedRepository, { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(handler, 'import prompt from "../prompt-worktree/prompt.md?raw"\nimport Worker from "../worker-worktree/worker.ts?worker"\nexport { prompt, Worker }\n'),
    writeFile(join(resourceRepository, ".git"), "gitdir: /tmp/resource.git\n"),
    writeFile(join(resourceRepository, "prompt.md"), "Retained prompt\n"),
    writeFile(join(workerRepository, ".git"), "gitdir: /tmp/worker.git\n"),
    writeFile(join(workerRepository, "worker.ts"), 'export { value } from "../imported-worktree/value.mjs"\n'),
    writeFile(join(importedRepository, ".git"), "gitdir: /tmp/imported.git\n"),
    writeFile(join(importedRepository, "value.mjs"), 'export const value = "retained"\n'),
    writeFile(join(unrelatedRepository, ".git"), "gitdir: /tmp/unrelated.git\n"),
    writeFile(join(unrelatedRepository, "large-cache.bin"), "unrelated\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "agent-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  await expect(readFile(retained.resolve(join(resourceRepository, "prompt.md")), "utf8")).resolves.toBe("Retained prompt\n")
  await expect(readFile(retained.resolve(join(workerRepository, "worker.ts")), "utf8")).resolves.toContain("../imported-worktree/value.mjs")
  await expect(readFile(retained.resolve(join(importedRepository, "value.mjs")), "utf8")).resolves.toContain('value = "retained"')
  await expect(readFile(retained.resolve(join(unrelatedRepository, "large-cache.bin")), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
})

it("resolves queried package imports before retaining resources", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-package-import-query-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "agent.ts")
  const resourceRepository = join(rootDir, "prompt-worktree")
  const prompt = join(resourceRepository, "prompt.md")
  const bundleFile = join(rootDir, ".vitehub", "provider-output.mjs")
  await Promise.all([mkdir(dirname(handler), { recursive: true }), mkdir(resourceRepository, { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(join(rootDir, "package.json"), JSON.stringify({ imports: { "#prompt": "./prompt-worktree/prompt.md" }, type: "module" })),
    writeFile(handler, 'import prompt from "#prompt?raw"\nexport default prompt\n'),
    writeFile(join(resourceRepository, ".git"), "gitdir: /tmp/prompt.git\n"),
    writeFile(prompt, "Retained package prompt\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "agent-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })
  await writeFile(prompt, "Changed package prompt\n")
  await bundleEsmEntry(retained.resolve(handler), bundleFile, { rootDir: retained.resolve(rootDir) })

  await expect(readFile(retained.resolve(prompt), "utf8")).resolves.toBe("Retained package prompt\n")
  await expect(import(pathToFileURL(bundleFile).href)).resolves.toMatchObject({ default: "Retained package prompt\n" })
})

it("resolves queried bare package resources before retaining them", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-bare-package-query-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "agent.ts")
  const packageDir = join(rootDir, "prompt-worktree")
  const prompt = join(packageDir, "dist", "prompt.md")
  const packageLink = join(rootDir, "node_modules", "fixture-query-package")
  const bundleFile = join(rootDir, ".vitehub", "provider-output.mjs")
  await Promise.all([mkdir(dirname(handler), { recursive: true }), mkdir(dirname(prompt), { recursive: true }), mkdir(dirname(packageLink), { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(handler, 'import prompt from "fixture-query-package/prompt.md?raw"\nexport default prompt\n'),
    writeFile(join(packageDir, ".git"), "gitdir: /tmp/prompt.git\n"),
    writeFile(join(packageDir, "package.json"), JSON.stringify({ exports: { "./prompt.md": "./dist/prompt.md" }, name: "fixture-query-package", type: "module" })),
    writeFile(prompt, "Retained bare package prompt\n"),
    symlink(packageDir, packageLink, process.platform === "win32" ? "junction" : "dir"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "agent-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })
  await writeFile(prompt, "Changed bare package prompt\n")
  await bundleEsmEntry(retained.resolve(handler), bundleFile, { rootDir: retained.resolve(rootDir) })

  await expect(readFile(retained.resolve(prompt), "utf8")).resolves.toBe("Retained bare package prompt\n")
  await expect(import(pathToFileURL(bundleFile).href)).resolves.toMatchObject({ default: "Retained bare package prompt\n" })
})

it("resolves hash-suffixed package imports before retaining resources", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-package-import-hash-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "agent.ts")
  const resourceRepository = join(rootDir, "prompt-worktree")
  const prompt = join(resourceRepository, "prompt.md")
  await Promise.all([mkdir(dirname(handler), { recursive: true }), mkdir(resourceRepository, { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(join(rootDir, "package.json"), JSON.stringify({ imports: { "#prompt": "./prompt-worktree/prompt.md" }, type: "module" })),
    writeFile(handler, 'import prompt from "#prompt#raw"\nexport default prompt\n'),
    writeFile(join(resourceRepository, ".git"), "gitdir: /tmp/prompt.git\n"),
    writeFile(prompt, "Retained hash prompt\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "agent-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  await expect(readFile(retained.resolve(prompt), "utf8")).resolves.toBe("Retained hash prompt\n")
})

it("resolves Vite-root queried resources from the configured project root", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-vite-root-import-trace-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "apps", "web")
  const handler = join(rootDir, "server", "agent.ts")
  const resourceRepository = join(rootDir, "prompt-worktree")
  const publicRepository = join(rootDir, "public")
  const distPrompt = join(rootDir, "dist", "prompt.md")
  const staleDistFile = join(rootDir, "dist", "stale.txt")
  const bundleFile = join(workspace, "provider-output.mjs")
  await Promise.all([
    mkdir(dirname(handler), { recursive: true }),
    mkdir(resourceRepository, { recursive: true }),
    mkdir(publicRepository, { recursive: true }),
    mkdir(dirname(distPrompt), { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(workspace, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n"),
    writeFile(handler, 'import distPrompt from "/dist/prompt.md?raw"\nimport prompt from "/prompt-worktree/prompt.md?raw"\nimport publicPrompt from "/public-prompt.md?raw"\nexport { distPrompt, prompt, publicPrompt }\n'),
    writeFile(join(resourceRepository, ".git"), "gitdir: /tmp/resource.git\n"),
    writeFile(join(resourceRepository, "prompt.md"), "Project prompt\n"),
    writeFile(join(publicRepository, ".git"), "gitdir: /tmp/public.git\n"),
    writeFile(join(publicRepository, "public-prompt.md"), "Public prompt\n"),
    writeFile(distPrompt, "Dist prompt\n"),
    writeFile(staleDistFile, "Stale output\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "agent-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  await Promise.all([
    writeFile(join(resourceRepository, "prompt.md"), "Changed project prompt\n"),
    writeFile(join(publicRepository, "public-prompt.md"), "Changed public prompt\n"),
    writeFile(distPrompt, "Changed dist prompt\n"),
  ])
  await bundleEsmEntry(retained.resolve(handler), bundleFile, {
    format: "esm",
    platform: "node",
    rootDir: retained.resolve(rootDir),
  })

  await expect(readFile(retained.resolve(join(resourceRepository, "prompt.md")), "utf8")).resolves.toBe("Project prompt\n")
  await expect(readFile(retained.resolve(join(publicRepository, "public-prompt.md")), "utf8")).resolves.toBe("Public prompt\n")
  await expect(readFile(retained.resolve(distPrompt), "utf8")).resolves.toBe("Dist prompt\n")
  await expect(readFile(retained.resolve(staleDistFile), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  await expect(import(pathToFileURL(bundleFile).href)).resolves.toMatchObject({
    distPrompt: "Dist prompt\n",
    prompt: "Project prompt\n",
    publicPrompt: "Public prompt\n",
  })
})

it("skips unrelated nested repositories while retaining requested and imported ones", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-nested-repositories-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.mjs")
  const unrelatedRepository = join(rootDir, "unrelated-worktree")
  const requestedRepository = join(rootDir, "requested-worktree")
  const requested = join(requestedRepository, "workflow.ts")
  const importedRepository = join(rootDir, "imported-worktree")
  const imported = join(importedRepository, "workflow.mjs")
  await Promise.all([
    mkdir(dirname(handler), { recursive: true }),
    mkdir(unrelatedRepository, { recursive: true }),
    mkdir(requestedRepository, { recursive: true }),
    mkdir(importedRepository, { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(handler, 'export { imported } from "../imported-worktree/workflow.mjs"\n'),
    writeFile(join(unrelatedRepository, ".git"), "gitdir: /tmp/unrelated.git\n"),
    writeFile(join(unrelatedRepository, "runtime-source.mjs"), "export const runtime = true\n"),
    writeFile(join(requestedRepository, ".git"), "gitdir: /tmp/requested.git\n"),
    writeFile(requested, "export const requested = true\n"),
    writeFile(join(importedRepository, ".git"), "gitdir: /tmp/imported.git\n"),
    writeFile(imported, "export const imported = true\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [rootDir, handler, requested],
    roots: [rootDir],
  })

  await expect(import(pathToFileURL(retained.resolve(handler)).href)).resolves.toMatchObject({ imported: true })
  await expect(readFile(retained.resolve(requested), "utf8")).resolves.toContain("requested = true")
  await expect(readFile(retained.resolve(join(unrelatedRepository, "runtime-source.mjs")), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
})

it("retains nested repositories when a requested handler has a computed import", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-computed-repository-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.mjs")
  const importedRepository = join(rootDir, "computed-worktree")
  const imported = join(importedRepository, "workflow.mjs")
  const templateRepository = join(rootDir, "template-worktree")
  const templateImported = join(templateRepository, "workflow.mjs")
  await Promise.all([
    mkdir(dirname(handler), { recursive: true }),
    mkdir(importedRepository, { recursive: true }),
    mkdir(templateRepository, { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(handler, [
      'const module = "../computed-worktree/workflow.mjs"',
      "const templateModule = `../template-worktree/workflow.mjs`",
      "export const load = async () => ({ computed: await import /* retained target */ (module), template: await import(templateModule) })",
      "",
    ].join("\n")),
    writeFile(join(importedRepository, ".git"), "gitdir: /tmp/computed.git\n"),
    writeFile(imported, "export const computed = true\n"),
    writeFile(join(templateRepository, ".git"), "gitdir: /tmp/template.git\n"),
    writeFile(templateImported, "export const templated = true\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  const retainedHandler = await import(pathToFileURL(retained.resolve(handler)).href) as {
    load: () => Promise<{ computed: { computed: boolean }, template: { templated: boolean } }>
  }
  await expect(retainedHandler.load()).resolves.toMatchObject({ computed: { computed: true }, template: { templated: true } })
})

it.each([
  ["Email", "{import(target)}", true],
  ["Email", "import(target)", false],
  ["Email", "<Email value={import(target)} />", true],
  ["Email", "{<Email>{import(target)}</Email>}", true],
  ["Email", "{(() => { if (ready) {} /pattern/.test(value); return import(target) })()} import(fake)", true],
  ["Email<{ subject: string }>", "{import(target)}", true],
  ["Email<string>", "import(fake)", false],
  ['Email /* " */ value={import(target)}', "import(fake)", true],
  ["Email", '<Email value={import(target)} / /* " */ > import(fake)', true],
  ["Email child=<Button value={import(target)} />", "import(fake)", true],
  ["Email child=<><Button value={import(target)} /></>", "import(fake)", true],
  ["Email", "< /* comment */>raw import(fake) {import(target)}</>", true],
])("traces computed imports in JSX expressions: %s %s", async (tag, body, executable) => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-jsx-computed-repository-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "view.tsx")
  const imported = join(rootDir, "computed-worktree", "workflow.mjs")
  const fake = join(rootDir, "fake-worktree", "workflow.mjs")
  await Promise.all([
    mkdir(dirname(handler), { recursive: true }),
    mkdir(dirname(imported), { recursive: true }),
    mkdir(dirname(fake), { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(join(dirname(imported), ".git"), "gitdir: /tmp/computed.git\n"),
    writeFile(imported, "export const computed = true\n"),
    writeFile(join(dirname(fake), ".git"), "gitdir: /tmp/fake.git\n"),
    writeFile(fake, "export const fake = true\n"),
    writeFile(handler, `const target = "../computed-worktree/workflow.mjs"; const fake = "../fake-worktree/workflow.mjs"; export const view = () => <${tag}>${body}</Email>;`),
  ])
  await bundleEsmEntry(handler, join(rootDir, "proof.mjs"), {
    format: "esm",
    platform: "node",
    packages: "external",
  })

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  if (executable) {
    await expect(readFile(retained.resolve(imported), "utf8")).resolves.toContain("computed = true")
  }
  else {
    await expect(readFile(retained.resolve(imported), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  }
  await expect(readFile(retained.resolve(fake), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
})

it("retains transitive nested repositories for explicitly requested computed imports", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-unresolved-computed-repository-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.mjs")
  const computedRepository = join(rootDir, "computed-worktree")
  const computed = join(computedRepository, "workflow.mjs")
  const dependencyRepository = join(rootDir, "dependency-worktree")
  const dependency = join(dependencyRepository, "value.mjs")
  await Promise.all([
    mkdir(dirname(handler), { recursive: true }),
    mkdir(computedRepository, { recursive: true }),
    mkdir(dependencyRepository, { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(handler, "export const load = async module => await import(module)\n"),
    writeFile(join(computedRepository, ".git"), "gitdir: /tmp/computed.git\n"),
    writeFile(computed, 'export { value } from "../dependency-worktree/value.mjs"\n'),
    writeFile(join(dependencyRepository, ".git"), "gitdir: /tmp/dependency.git\n"),
    writeFile(dependency, 'export const value = "transitive"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler, computed],
    roots: [rootDir],
  })

  const retainedHandler = await import(pathToFileURL(retained.resolve(handler)).href) as { load: (module: string) => Promise<{ value: string }> }
  await expect(retainedHandler.load("../computed-worktree/workflow.mjs")).resolves.toMatchObject({ value: "transitive" })
})

it("does not cross repository boundaries for unresolved computed imports", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-unresolved-computed-boundary-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.mjs")
  const unrelatedRepository = join(rootDir, "unrelated-worktree")
  await Promise.all([mkdir(dirname(handler), { recursive: true }), mkdir(unrelatedRepository, { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(handler, "export const load = async module => await import(module)\n"),
    writeFile(join(unrelatedRepository, ".git"), "gitdir: /tmp/unrelated.git\n"),
    writeFile(join(unrelatedRepository, "runtime-source.mjs"), "export const runtime = true\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  await expect(readFile(retained.resolve(join(unrelatedRepository, "runtime-source.mjs")), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
})

it("retains nested repositories for computed CommonJS requires", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-computed-require-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.cjs")
  const requiredRepository = join(rootDir, "required-worktree")
  const required = join(requiredRepository, "workflow.js")
  await Promise.all([mkdir(dirname(handler), { recursive: true }), mkdir(requiredRepository, { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(handler, 'const module = "../required-worktree/workflow"\nexports.load = () => require(module)\n'),
    writeFile(join(requiredRepository, ".git"), "gitdir: /tmp/required.git\n"),
    writeFile(required, "module.exports = { required: true }\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  const retainedHandler = await import(pathToFileURL(retained.resolve(handler)).href) as { default: { load: () => { required: boolean } } }
  await expect(retainedHandler.default.load()).toMatchObject({ required: true })
})

it("retains nested repositories for computed module.require calls", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-computed-module-require-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.cjs")
  const requiredRepository = join(rootDir, "required-worktree")
  const required = join(requiredRepository, "index.js")
  await Promise.all([mkdir(dirname(handler), { recursive: true }), mkdir(requiredRepository, { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(handler, 'const target = "../required-worktree"\nexports.load = () => module.require(target)\n'),
    writeFile(join(requiredRepository, ".git"), "gitdir: /tmp/required.git\n"),
    writeFile(required, "module.exports = { required: true }\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  expect(spawnSync(process.execPath, [
    "-e",
    "const handler = require(process.argv[1]); if (handler.load().required !== true) process.exit(1)",
    retained.resolve(handler),
  ], { encoding: "utf8" })).toMatchObject({ status: 0, stderr: "" })
})

it("retains nested repositories for bound createRequire calls", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-create-require-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.mjs")
  const requiredRepository = join(rootDir, "required-worktree")
  const required = join(requiredRepository, "workflow.cjs")
  const literalRepository = join(rootDir, "literal-worktree")
  const literal = join(literalRepository, "workflow.cjs")
  await Promise.all([
    mkdir(dirname(handler), { recursive: true }),
    mkdir(requiredRepository, { recursive: true }),
    mkdir(literalRepository, { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(handler, [
      'import { createRequire as makeRequire } from "module"',
      "const projectRequire = makeRequire(import.meta.url)",
      'const module = "../required-worktree/workflow.cjs"',
      'export const load = () => ({ computed: projectRequire(module), literal: projectRequire("../literal-worktree/workflow.cjs") })',
      "",
    ].join("\n")),
    writeFile(join(requiredRepository, ".git"), "gitdir: /tmp/required.git\n"),
    writeFile(required, "module.exports = { required: 'computed' }\n"),
    writeFile(join(literalRepository, ".git"), "gitdir: /tmp/literal.git\n"),
    writeFile(literal, "module.exports = { required: 'literal' }\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  const retainedHandler = await import(pathToFileURL(retained.resolve(handler)).href) as {
    load: () => { computed: { required: string }, literal: { required: string } }
  }
  expect(retainedHandler.load()).toEqual({ computed: { required: "computed" }, literal: { required: "literal" } })
})

it("retains literal member-based require targets", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-literal-member-require-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.cjs")
  const moduleRepository = join(rootDir, "module-worktree")
  const createdRepository = join(rootDir, "created-worktree")
  const dependencyRepository = join(rootDir, "dependency-worktree")
  await Promise.all([
    mkdir(dirname(handler), { recursive: true }),
    mkdir(moduleRepository, { recursive: true }),
    mkdir(createdRepository, { recursive: true }),
    mkdir(dependencyRepository, { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(handler, [
      'const { createRequire } = require("node:module")',
      'exports.load = () => ({ created: createRequire(__filename)("../created-worktree"), member: module.require(`../module-worktree`) })',
      "",
    ].join("\n")),
    writeFile(join(moduleRepository, ".git"), "gitdir: /tmp/module.git\n"),
    writeFile(join(moduleRepository, "index.js"), "module.exports = { nested: require('../dependency-worktree'), required: 'member' }\n"),
    writeFile(join(createdRepository, ".git"), "gitdir: /tmp/created.git\n"),
    writeFile(join(createdRepository, "index.js"), "module.exports = { required: 'created' }\n"),
    writeFile(join(dependencyRepository, ".git"), "gitdir: /tmp/dependency.git\n"),
    writeFile(join(dependencyRepository, "index.js"), "module.exports = { required: 'nested' }\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  expect(spawnSync(process.execPath, [
    "-e",
    "const result = require(process.argv[1]).load(); if (result.member.required !== 'member' || result.member.nested.required !== 'nested' || result.created.required !== 'created') process.exit(1)",
    retained.resolve(handler),
  ], { encoding: "utf8" })).toMatchObject({ status: 0, stderr: "" })
})

it("retains nested repositories for namespace-required createRequire calls", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-namespace-create-require-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.cjs")
  const requiredRepository = join(rootDir, "required-worktree")
  await Promise.all([mkdir(dirname(handler), { recursive: true }), mkdir(requiredRepository, { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(handler, [
      'const Module = require("module")',
      "const projectRequire = Module.createRequire(__filename)",
      'const target = "../required-worktree"',
      "exports.load = () => projectRequire(target)",
      "",
    ].join("\n")),
    writeFile(join(requiredRepository, ".git"), "gitdir: /tmp/required.git\n"),
    writeFile(join(requiredRepository, "index.js"), "module.exports = { required: true }\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  expect(spawnSync(process.execPath, [
    "-e",
    "if (require(process.argv[1]).load().required !== true) process.exit(1)",
    retained.resolve(handler),
  ], { encoding: "utf8" })).toMatchObject({ status: 0, stderr: "" })
})

it("retains nested repositories for default-imported createRequire calls", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-default-create-require-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.mjs")
  const nodeRepository = join(rootDir, "node-worktree")
  const legacyRepository = join(rootDir, "legacy-worktree")
  const namedRepository = join(rootDir, "named-worktree")
  await Promise.all([
    mkdir(dirname(handler), { recursive: true }),
    mkdir(nodeRepository, { recursive: true }),
    mkdir(legacyRepository, { recursive: true }),
    mkdir(namedRepository, { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(handler, [
      'import NodeModule, { createRequire as makeRequire } from "node:module"',
      'import LegacyModule from "module"',
      "const nodeRequire = NodeModule.createRequire(import.meta.url)",
      "const legacyRequire = LegacyModule.createRequire(import.meta.url)",
      "const namedRequire = makeRequire(import.meta.url)",
      'export const load = () => ({ legacy: legacyRequire("../legacy-worktree"), named: namedRequire("../named-worktree"), node: nodeRequire("../node-worktree") })',
      "",
    ].join("\n")),
    writeFile(join(nodeRepository, ".git"), "gitdir: /tmp/node.git\n"),
    writeFile(join(nodeRepository, "index.js"), "module.exports = { required: 'node' }\n"),
    writeFile(join(legacyRepository, ".git"), "gitdir: /tmp/legacy.git\n"),
    writeFile(join(legacyRepository, "index.js"), "module.exports = { required: 'legacy' }\n"),
    writeFile(join(namedRepository, ".git"), "gitdir: /tmp/named.git\n"),
    writeFile(join(namedRepository, "index.js"), "module.exports = { required: 'named' }\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  const retainedHandler = await import(pathToFileURL(retained.resolve(handler)).href) as {
    load: () => { legacy: { required: string }, named: { required: string }, node: { required: string } }
  }
  expect(retainedHandler.load()).toEqual({ legacy: { required: "legacy" }, named: { required: "named" }, node: { required: "node" } })
})

it("retains direct createRequire targets with nested resolver bases", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-direct-create-require-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.mjs")
  const computedRepository = join(rootDir, "computed-worktree")
  const literalRepository = join(rootDir, "literal-worktree")
  await Promise.all([
    mkdir(dirname(handler), { recursive: true }),
    mkdir(computedRepository, { recursive: true }),
    mkdir(literalRepository, { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(handler, [
      'import { createRequire } from "node:module"',
      'const target = "../../../computed-worktree"',
      'export const load = () => ({',
      '  computed: createRequire(new URL("./resolver-base/nested/entry.mjs", import.meta.url))(target),',
      '  literal: createRequire(new URL("./resolver-base/nested/entry.mjs", import.meta.url))("../../../literal-worktree"),',
      '})',
      "",
    ].join("\n")),
    writeFile(join(computedRepository, ".git"), "gitdir: /tmp/computed.git\n"),
    writeFile(join(computedRepository, "index.js"), "module.exports = { required: 'computed' }\n"),
    writeFile(join(literalRepository, ".git"), "gitdir: /tmp/literal.git\n"),
    writeFile(join(literalRepository, "index.js"), "module.exports = { required: 'literal' }\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  const retainedHandler = await import(pathToFileURL(retained.resolve(handler)).href) as {
    load: () => { computed: { required: string }, literal: { required: string } }
  }
  expect(retainedHandler.load()).toEqual({ computed: { required: "computed" }, literal: { required: "literal" } })
})

it("retains nested repositories referenced through require.resolve", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-require-resolve-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.cjs")
  const computedRepository = join(rootDir, "computed-worktree")
  const literalRepository = join(rootDir, "literal-worktree")
  await Promise.all([
    mkdir(dirname(handler), { recursive: true }),
    mkdir(computedRepository, { recursive: true }),
    mkdir(literalRepository, { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(handler, [
      'const target = "../computed-worktree/plugin.cjs"',
      'exports.resolve = () => ({ computed: require.resolve(target), literal: require.resolve("../literal-worktree/plugin.cjs") })',
      "",
    ].join("\n")),
    writeFile(join(computedRepository, ".git"), "gitdir: /tmp/computed.git\n"),
    writeFile(join(computedRepository, "plugin.cjs"), "module.exports = 'computed'\n"),
    writeFile(join(literalRepository, ".git"), "gitdir: /tmp/literal.git\n"),
    writeFile(join(literalRepository, "plugin.cjs"), "module.exports = 'literal'\n"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  expect(spawnSync(process.execPath, [
    "-e",
    "const result = require(process.argv[1]).resolve(); if (require(result.computed) !== 'computed' || require(result.literal) !== 'literal') process.exit(1)",
    retained.resolve(handler),
  ], { encoding: "utf8" })).toMatchObject({ status: 0, stderr: "" })
})

it("retains nested repositories referenced through ESM runtime resolution", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-esm-resolve-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.mjs")
  const targets = {
    boundComputed: join(rootDir, "bound-computed-worktree", "plugin.mjs"),
    boundDestructuredComputed: join(rootDir, "bound-destructured-computed-worktree", "plugin.mjs"),
    boundDestructuredLiteral: join(rootDir, "bound-destructured-literal-worktree", "plugin.mjs"),
    boundLiteral: join(rootDir, "bound-literal-worktree", "plugin.mjs"),
    destructuredComputed: join(rootDir, "destructured-computed-worktree", "plugin.mjs"),
    destructuredLiteral: join(rootDir, "destructured-literal-worktree", "plugin.mjs"),
    inlineComputed: join(rootDir, "inline-computed-worktree", "plugin.mjs"),
    inlineLiteral: join(rootDir, "inline-literal-worktree", "plugin.mjs"),
    metaComputed: join(rootDir, "meta-computed-worktree", "plugin.mjs"),
    metaLiteral: join(rootDir, "meta-literal-worktree", "plugin.mjs"),
  }
  await Promise.all([mkdir(dirname(handler), { recursive: true }), ...Object.values(targets).map(target => mkdir(dirname(target), { recursive: true }))])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(handler, [
      'import { createRequire } from "node:module"',
      'import * as Module from "node:module"',
      'const projectRequire = Module.createRequire(new URL("./resolver-base/nested/entry.mjs", import.meta.url))',
      "const { resolve: locateBound } = projectRequire",
      'const { resolve: locate } = createRequire(new URL("./resolver-base/nested/entry.mjs", import.meta.url))',
      'const boundTarget = "../../../bound-computed-worktree/plugin.mjs"',
      'const boundDestructuredTarget = "../../../bound-destructured-computed-worktree/plugin.mjs"',
      'const destructuredTarget = "../../../destructured-computed-worktree/plugin.mjs"',
      'const inlineTarget = "../../../inline-computed-worktree/plugin.mjs"',
      'const metaTarget = "../meta-computed-worktree/plugin.mjs"',
      'export const resolveTargets = () => ({',
      "  boundComputed: projectRequire.resolve(boundTarget),",
      "  boundDestructuredComputed: locateBound(boundDestructuredTarget),",
      '  boundDestructuredLiteral: locateBound("../../../bound-destructured-literal-worktree/plugin.mjs"),',
      '  boundLiteral: projectRequire.resolve("../../../bound-literal-worktree/plugin.mjs"),',
      "  destructuredComputed: locate(destructuredTarget),",
      '  destructuredLiteral: locate("../../../destructured-literal-worktree/plugin.mjs"),',
      '  inlineComputed: Module.createRequire(new URL("./resolver-base/nested/entry.mjs", import.meta.url)).resolve(inlineTarget),',
      '  inlineLiteral: createRequire(new URL("./resolver-base/nested/entry.mjs", import.meta.url)).resolve("../../../inline-literal-worktree/plugin.mjs"),',
      "  metaComputed: import.meta.resolve(metaTarget),",
      '  metaLiteral: import.meta.resolve("../meta-literal-worktree/plugin.mjs"),',
      "})",
      "",
    ].join("\n")),
    ...Object.entries(targets).flatMap(([name, target]) => [
      writeFile(join(dirname(target), ".git"), `gitdir: /tmp/${name}.git\n`),
      writeFile(target, `export const value = ${JSON.stringify(name)}\n`),
    ]),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  const retainedHandler = await import(pathToFileURL(retained.resolve(handler)).href) as { resolveTargets: () => Record<keyof typeof targets, string> }
  const resolved = retainedHandler.resolveTargets()
  await expect(import(pathToFileURL(resolved.boundComputed).href)).resolves.toMatchObject({ value: "boundComputed" })
  await expect(import(pathToFileURL(resolved.boundDestructuredComputed).href)).resolves.toMatchObject({ value: "boundDestructuredComputed" })
  await expect(import(pathToFileURL(resolved.boundDestructuredLiteral).href)).resolves.toMatchObject({ value: "boundDestructuredLiteral" })
  await expect(import(pathToFileURL(resolved.boundLiteral).href)).resolves.toMatchObject({ value: "boundLiteral" })
  await expect(import(pathToFileURL(resolved.destructuredComputed).href)).resolves.toMatchObject({ value: "destructuredComputed" })
  await expect(import(pathToFileURL(resolved.destructuredLiteral).href)).resolves.toMatchObject({ value: "destructuredLiteral" })
  await expect(import(pathToFileURL(resolved.inlineComputed).href)).resolves.toMatchObject({ value: "inlineComputed" })
  await expect(import(pathToFileURL(resolved.inlineLiteral).href)).resolves.toMatchObject({ value: "inlineLiteral" })
  await expect(import(resolved.metaComputed)).resolves.toMatchObject({ value: "metaComputed" })
  await expect(import(resolved.metaLiteral)).resolves.toMatchObject({ value: "metaLiteral" })
})

it("retains package targets referenced only through runtime resolution", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-runtime-package-resolve-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.mjs")
  const importTarget = join(rootDir, "import-worktree", "plugin.mjs")
  const requireTarget = join(rootDir, "require-worktree", "plugin.cjs")
  const packageDir = join(rootDir, "package-worktree")
  const packageImportTarget = join(packageDir, "import.mjs")
  const packageRequireTarget = join(packageDir, "require.cjs")
  const packageLink = join(rootDir, "node_modules", "fixture-runtime-package")
  await Promise.all([
    mkdir(dirname(handler), { recursive: true }),
    mkdir(dirname(importTarget), { recursive: true }),
    mkdir(dirname(requireTarget), { recursive: true }),
    mkdir(packageDir, { recursive: true }),
    mkdir(dirname(packageLink), { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(rootDir, ".git"), "gitdir: /tmp/root.git\n"),
    writeFile(join(rootDir, "package.json"), JSON.stringify({
      imports: { "#plugin": { import: "./import-worktree/plugin.mjs", require: "./require-worktree/plugin.cjs" } },
      type: "module",
    })),
    writeFile(handler, [
      'import * as Module from "node:module"',
      "const projectRequire = Module.createRequire(import.meta.url)",
      "export const resolveTargets = () => ({",
      '  imported: import.meta.resolve("#plugin"),',
      '  required: projectRequire.resolve("#plugin"),',
      '  packageImported: import.meta.resolve("fixture-runtime-package"),',
      '  packageRequired: projectRequire.resolve("fixture-runtime-package"),',
      "})",
      "",
    ].join("\n")),
    writeFile(join(dirname(importTarget), ".git"), "gitdir: /tmp/import.git\n"),
    writeFile(importTarget, 'export const value = "imported"\n'),
    writeFile(join(dirname(requireTarget), ".git"), "gitdir: /tmp/require.git\n"),
    writeFile(requireTarget, 'exports.value = "required"\n'),
    writeFile(join(packageDir, ".git"), "gitdir: /tmp/package.git\n"),
    writeFile(join(packageDir, "package.json"), JSON.stringify({
      exports: { import: "./import.mjs", require: "./require.cjs" },
      name: "fixture-runtime-package",
      type: "module",
    })),
    writeFile(packageImportTarget, 'export const value = "package-imported"\n'),
    writeFile(packageRequireTarget, 'exports.value = "package-required"\n'),
    symlink(packageDir, packageLink, process.platform === "win32" ? "junction" : "dir"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  const retainedHandler = await import(pathToFileURL(retained.resolve(handler)).href) as {
    resolveTargets: () => { imported: string, packageImported: string, packageRequired: string, required: string }
  }
  const resolved = retainedHandler.resolveTargets()
  await expect(readFile(fileURLToPath(resolved.imported), "utf8")).resolves.toContain('value = "imported"')
  await expect(readFile(resolved.required, "utf8")).resolves.toContain('value = "required"')
  await expect(readFile(fileURLToPath(resolved.packageImported), "utf8")).resolves.toContain('value = "package-imported"')
  await expect(readFile(resolved.packageRequired, "utf8")).resolves.toContain('value = "package-required"')
})

it("preserves dependency resolution for a workspace-linked package", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-workspace-package-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "apps", "web")
  const packageDir = join(workspace, "packages", "fixture-package")
  const dependencyDir = join(workspace, "node_modules", "fixture-dependency")
  const entry = join(packageDir, "dist", "index.js")
  await Promise.all([mkdir(rootDir, { recursive: true }), mkdir(dirname(entry), { recursive: true }), mkdir(dependencyDir, { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(join(packageDir, "package.json"), '{"type":"module"}\n'),
    writeFile(entry, 'export { value } from "fixture-dependency"\n'),
    writeFile(join(dependencyDir, "package.json"), '{"exports":"./index.js","type":"module"}\n'),
    writeFile(join(dependencyDir, "index.js"), 'export const value = "retained"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [entry],
    roots: [rootDir],
  })

  await expect(import(pathToFileURL(retained.resolve(entry)).href)).resolves.toMatchObject({ value: "retained" })
})

it("snapshots workspace packages imported by bare name", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-bare-workspace-package-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "apps", "web")
  const handler = join(rootDir, "server", "workflow.mjs")
  const packageDir = join(workspace, "packages", "fixture-package")
  const packageEntry = join(packageDir, "dist", "index.mjs")
  const nestedPackageDir = join(workspace, "packages", "nested-package")
  const nestedPackageEntry = join(nestedPackageDir, "index.mjs")
  const nestedDependencyLink = join(packageDir, "node_modules", "nested-package")
  const dependencyLink = join(workspace, "node_modules", "fixture-package")
  await Promise.all([
    mkdir(dirname(handler), { recursive: true }),
    mkdir(dirname(packageEntry), { recursive: true }),
    mkdir(nestedPackageDir, { recursive: true }),
    mkdir(dirname(nestedDependencyLink), { recursive: true }),
    mkdir(dirname(dependencyLink), { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(workspace, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n  - packages/*\n"),
    writeFile(join(rootDir, "package.json"), "{\"type\":\"module\"}\n"),
    writeFile(handler, 'export { value } from "fixture-package"\n'),
    writeFile(join(packageDir, "package.json"), '{"exports":"./dist/index.mjs","files":["dist"],"name":"fixture-package","type":"module"}\n'),
    writeFile(packageEntry, 'export { value } from "nested-package"\n'),
    writeFile(join(nestedPackageDir, "package.json"), "{\"exports\":\"./index.mjs\",\"name\":\"nested-package\",\"type\":\"module\"}\n"),
    writeFile(nestedPackageEntry, 'export const value = "captured"\n'),
    symlink(nestedPackageDir, nestedDependencyLink, process.platform === "win32" ? "junction" : "dir"),
    symlink(packageDir, dependencyLink, process.platform === "win32" ? "junction" : "dir"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })
  await writeFile(nestedPackageEntry, 'export const value = "changed"\n')

  await expect(import(pathToFileURL(retained.resolve(handler)).href)).resolves.toMatchObject({ value: "captured" })
  expect(realpathSync(retained.resolve(dependencyLink))).toBe(retained.resolve(packageDir))
  expect(realpathSync(retained.resolve(nestedDependencyLink))).toBe(retained.resolve(nestedPackageDir))
})

it("preserves workspace dependencies beyond a package-local dependency tree", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-workspace-dependencies-"))
  const artifactRoot = await mkdtemp(join(tmpdir(), "vitehub-provider-workspace-artifact-"))
  tempDirs.push(workspace, artifactRoot)
  const rootDir = join(workspace, "apps", "web")
  const packageDir = join(workspace, "packages", "fixture-package")
  const dependencyDir = join(workspace, "node_modules", "fixture-dependency")
  const entry = join(packageDir, "dist", "index.js")
  await Promise.all([
    mkdir(rootDir, { recursive: true }),
    mkdir(dirname(entry), { recursive: true }),
    mkdir(join(packageDir, "node_modules", "package-local-dependency"), { recursive: true }),
    mkdir(dependencyDir, { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(join(packageDir, "package.json"), '{"type":"module"}\n'),
    writeFile(entry, 'export { value } from "fixture-dependency"\n'),
    writeFile(join(dependencyDir, "package.json"), '{"exports":"./index.js","type":"module"}\n'),
    writeFile(join(dependencyDir, "index.js"), 'export const value = "retained"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(artifactRoot, "sources"),
    paths: [entry],
    roots: [rootDir],
  })

  await expect(import(pathToFileURL(retained.resolve(entry)).href)).resolves.toMatchObject({ value: "retained" })
})

it("preserves dependency resolution for packages installed in a pnpm store", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-pnpm-package-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "app")
  const dependencyRoot = join(rootDir, "node_modules", ".pnpm", "fixture-package@1.0.0", "node_modules")
  const packageDir = join(dependencyRoot, "@fixture", "package")
  const dependencyDir = join(dependencyRoot, "fixture-dependency")
  const entry = join(packageDir, "dist", "index.js")
  await Promise.all([mkdir(dirname(entry), { recursive: true }), mkdir(dependencyDir, { recursive: true })])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(join(packageDir, "package.json"), '{"type":"module"}\n'),
    writeFile(entry, 'export { value } from "fixture-dependency"\n'),
    writeFile(join(dependencyDir, "package.json"), '{"exports":"./index.js","type":"module"}\n'),
    writeFile(join(dependencyDir, "index.js"), 'export const value = "retained"\n'),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [entry],
    roots: [rootDir],
  })

  await expect(import(pathToFileURL(retained.resolve(entry)).href)).resolves.toMatchObject({ value: "retained" })
})

it("ignores dangling optional dependency links while retaining provider sources", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-provider-optional-dependency-"))
  tempDirs.push(rootDir)
  const handler = join(rootDir, "server", "workflow.ts")
  const dependencyScope = join(rootDir, "node_modules", "@fixture")
  const danglingDependency = join(dependencyScope, "optional-platform-package")
  await Promise.all([
    mkdir(dirname(handler), { recursive: true }),
    mkdir(dependencyScope, { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(handler, "export default {}\n"),
    symlink(join(rootDir, "missing-optional-platform-package"), danglingDependency, process.platform === "win32" ? "junction" : "dir"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [handler],
    roots: [rootDir],
  })

  await expect(readFile(retained.resolve(handler), "utf8")).resolves.toContain("export default")
  await expect(readFile(retained.resolve(danglingDependency), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
})

it("preserves pnpm dependencies when the package entry uses its top-level symlink", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-provider-pnpm-symlink-"))
  tempDirs.push(workspace)
  const rootDir = join(workspace, "app")
  const dependencyRoot = join(rootDir, "node_modules", ".pnpm", "fixture-package@1.0.0", "node_modules")
  const packageDir = join(dependencyRoot, "fixture-package")
  const dependencyDir = join(rootDir, "node_modules", ".pnpm", "fixture-dependency@1.0.0", "node_modules", "fixture-dependency")
  const entry = join(rootDir, "node_modules", "fixture-package", "dist", "index.js")
  await Promise.all([
    mkdir(join(packageDir, "dist"), { recursive: true }),
    mkdir(dependencyDir, { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(rootDir, "package.json"), "{}\n"),
    writeFile(join(packageDir, "package.json"), '{"type":"module"}\n'),
    writeFile(join(packageDir, "dist", "index.js"), 'export { value } from "fixture-dependency"\n'),
    writeFile(join(dependencyDir, "package.json"), '{"exports":"./index.js","type":"module"}\n'),
    writeFile(join(dependencyDir, "index.js"), 'export const value = "retained"\n'),
    symlink("../../fixture-dependency@1.0.0/node_modules/fixture-dependency", join(dependencyRoot, "fixture-dependency"), process.platform === "win32" ? "junction" : "dir"),
    symlink(packageDir, join(rootDir, "node_modules", "fixture-package"), process.platform === "win32" ? "junction" : "dir"),
  ])

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "one", "sources"),
    paths: [entry],
    roots: [rootDir],
  })

  await expect(import(pathToFileURL(retained.resolve(entry)).href)).resolves.toMatchObject({ value: "retained" })
})

it("replaces a generated directory and leaves the old tree on failure, abort, or rollback", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-replace-output-"))
  tempDirs.push(rootDir)
  const generatedDir = join(rootDir, "generated")
  const sourceDir = join(rootDir, "source")
  await mkdir(join(generatedDir, "sub"), { recursive: true })
  await writeFile(join(generatedDir, "sub", "registry.mjs"), "old", "utf8")
  await mkdir(sourceDir)
  await writeFile(join(sourceDir, "registry.mjs"), "source", "utf8")
  const write = (value: string) => async (nextDir: string) => await writeFile(join(nextDir, "registry.mjs"), value, "utf8")
  const tree = async (dir: string) => (await readdir(dir, { recursive: true })).sort()
  const oldTree = await tree(generatedDir)

  await expect(replaceProviderOutputDir(generatedDir, generatedDir, async () => { throw new Error("stage failed") })).rejects.toThrow("stage failed")
  await expect(replaceProviderOutputDir(generatedDir, generatedDir, write("aborted"), AbortSignal.abort())).rejects.toThrow()
  await expect(replaceProviderOutputDir(generatedDir, sourceDir, next => rm(next, { recursive: true }))).rejects.toMatchObject({ code: "ENOENT" })
  expect(await tree(generatedDir)).toEqual(oldTree)
  expect((await readdir(rootDir)).sort()).toEqual(["generated", "source"])

  const rolledBack = await replaceProviderOutputDir(generatedDir, sourceDir, write("new"))
  expect(await tree(generatedDir)).toEqual(["registry.mjs"])
  await rolledBack.rollback()
  expect(await tree(generatedDir)).toEqual(oldTree)
  await expect(readFile(join(generatedDir, "sub", "registry.mjs"), "utf8")).resolves.toBe("old")

  const committed = await replaceProviderOutputDir(generatedDir, sourceDir, write("new"))
  await committed.commit()
  await committed.rollback()
  await expect(readFile(join(generatedDir, "registry.mjs"), "utf8")).resolves.toBe("new")
  expect((await readdir(rootDir)).sort()).toEqual(["generated", "source"])
})

it("leaves no generated directory when the first publication fails, aborts, or rolls back", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-replace-output-"))
  tempDirs.push(rootDir)
  const generatedDir = join(rootDir, "generated")
  const sourceDir = join(rootDir, "source")
  await mkdir(sourceDir)
  await writeFile(join(sourceDir, "registry.mjs"), "source", "utf8")
  const controller = new AbortController()

  await expect(replaceProviderOutputDir(generatedDir, sourceDir, async () => { throw new Error("stage failed") })).rejects.toThrow("stage failed")
  await expect(replaceProviderOutputDir(generatedDir, sourceDir, async () => controller.abort(), controller.signal)).rejects.toThrow()
  expect(await readdir(rootDir)).toEqual(["source"])

  const published = await replaceProviderOutputDir(generatedDir, sourceDir, async () => {})
  await published.rollback()
  expect(await readdir(rootDir)).toEqual(["source"])
})

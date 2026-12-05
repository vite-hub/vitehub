import { runInNewContext } from "node:vm"
import { AsyncLocalStorage } from "node:async_hooks"
import { workflowRuntimeModule } from "../src/internal/runtime-modules.ts"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises"
import { basename, dirname, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { execFile } from "node:child_process"
import { promisify } from "node:util"

import { build, buildSync } from "esbuild"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { getRun } from "workflow/api"
import { createWorld, setWorld } from "workflow/runtime"
import { isRuntimeRecord } from "../src/internal/runtime-type.ts"
import { createDefaultCloudflareOutputRoot } from "@vite-hub/internal/build/deployment-output"
import { retainProviderOutputSources } from "@vite-hub/internal/build/provider-output-sources"

import { getCloudflareWorkflowBindingName, getCloudflareWorkflowClassName, getCloudflareWorkflowName } from "../src/integrations/cloudflare.ts"
import { cleanVercelNativeWorkflowOutput, createWorkflowRegistryContents, discoverWorkflowProviderSourcePaths, discoverWorkflowProviderSources, generateWorkflowProviderOutputs, hasVercelNativeWorkflowEntry, installEmailDefinitionInVercelWorkflowOutput, writeProviderEntries } from "../src/internal/vite-build.ts"

const hostedConsoleLink = (project: string, path: string): string => `https://console.vitehub.dev/open?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`

const workflowBackupRetirement = vi.hoisted<{
  attempts: number
  enabled: boolean
  options: Parameters<typeof rm>[1] | undefined
}>(() => ({
  attempts: 0,
  enabled: false,
  options: undefined,
}))

const emptyDirectoryRemoval = vi.hoisted<{
  behavior?: "removed" | "written-eexist" | "written-enotempty"
}>(() => ({}))

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>()
  return {
    ...fs,
    async rm(...args: Parameters<typeof fs.rm>) {
      const path = String(args[0])
      if (workflowBackupRetirement.enabled
        && /[\\/]\.vitehub[\\/]workflow\.[^\\/]+\.previous$/.test(path)) {
        workflowBackupRetirement.attempts += 1
        workflowBackupRetirement.options = args[1]
        if (workflowBackupRetirement.attempts === 1) {
          await fs.rm(join(path, "previous.txt"), { force: true })
        }
        throw Object.assign(new Error("Workflow backup is busy"), { code: "EBUSY" })
      }
      return await fs.rm(...args)
    },
    async rmdir(...args: Parameters<typeof fs.rmdir>) {
      const path = String(args[0])
      const behavior = emptyDirectoryRemoval.behavior
      if (behavior && /[\\/]\.well-known[\\/]workflow$/.test(path)) {
        emptyDirectoryRemoval.behavior = undefined
        if (behavior.startsWith("written-")) {
          await fs.writeFile(`${path}/concurrent.mjs`, "concurrent\n")
          const code = behavior === "written-eexist" ? "EEXIST" : "ENOTEMPTY"
          throw Object.assign(new Error("Workflow output is no longer empty"), { code })
        }
        await fs.rmdir(...args)
        throw Object.assign(new Error("Workflow output was removed concurrently"), { code: "ENOENT" })
      }
      return await fs.rmdir(...args)
    },
  }
})

const execFileAsync = promisify(execFile)
const playgroundDir = resolve(import.meta.dirname, "../../../playground/vite")
const playgroundWorkflowPlugin = (options = "{}") => `hubWorkflow(${options}, { includeUserAppEntry: "server-workflow.ts" })`
const vp = resolve(import.meta.dirname, "../../../node_modules/.bin/vp")
const buildOutputTestTimeout = 60_000
const tempNodeModuleBuildDirs = new Set([".vite-temp"])
const tempDirs: string[] = []

function registryRuntimeFile(registryFile: string): string {
  return join(dirname(registryFile), "registry-runtime.mjs")
}

async function writeViteHubWorkflowOwnership(workflowRoot: string, files: string[], routes: unknown[]) {
  const ownership = {
    files: Object.fromEntries(await Promise.all(files.map(async file => [
      file,
      createHash("sha256").update(await readFile(join(workflowRoot, file))).digest("hex"),
    ]))),
    routes: routes.map(route => JSON.stringify(route)),
    version: 1,
  }
  await writeFile(join(workflowRoot, ".vitehub-owned"), `${JSON.stringify(ownership)}\n`)
}

it("attaches startup Skills before deriving the generated Agent Workflow workspace", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-startup-skills-")
  const agentRoot = join(rootDir, "server", "agents", "review")
  const handler = join(agentRoot, "agent.ts")
  await mkdir(join(agentRoot, "skills", "review"), { recursive: true })
  await writeFile(handler, "export default {}\n")
  await writeFile(join(agentRoot, "skills", "review", "SKILL.md"), "# Review\n")

  const registry = createWorkflowRegistryContents(join(rootDir, "registry.mjs"), [
    { handler, name: "review", source: "agent-workflow" },
  ], { agent: { index: "/agent/dist/index.js", runtimeWorkflow: "/agent/dist/runtime/workflow.js", serverInternal: "/agent/dist/server/internal.js" } })

  expect(registry).toContain("workspaceAgentWithSourceRoot(agentWithColocatedSkills(agentWithColocatedInstructions(")
  expect(registry).toContain('"__vitehubAgentSkill:.agents/skills/review/SKILL.md":{"content":"IyBSZXZpZXcK","encoding":"base64","materialize":"startup","mount":"","workspacePath":".agents/skills/review/SKILL.md"}')
})

it("detects user-authored native Vercel workflow entries", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-native-entry-")
  const workflowFile = join(rootDir, "server", "workflows", "welcome.workflow.ts")
  const nativeFile = join(rootDir, "server", "workflows", "durable.ts")
  await mkdir(join(rootDir, "server", "workflows"), { recursive: true })
  await writeFile(workflowFile, `import { durable } from "./durable.js"\nexport default defineWorkflow({ handler: async () => "inline", native: durable })\n`)
  await writeFile(nativeFile, `export async function durable() {\n  "use workflow"\n}\n`)

  expect(hasVercelNativeWorkflowEntry(rootDir, [{ handler: workflowFile, name: "welcome", source: "vite-suffix" }])).toBe(true)
})

it("detects compact user-authored native Vercel workflow directives", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-compact-native-entry-")
  const workflowFile = join(rootDir, "server", "workflows", "welcome.workflow.ts")
  const nativeFile = join(rootDir, "server", "workflows", "durable.ts")
  await mkdir(join(rootDir, "server", "workflows"), { recursive: true })
  await writeFile(workflowFile, `import { durable } from "./durable.js"\nexport default defineWorkflow({ handler: async () => "inline", native: durable })\n`)
  await writeFile(nativeFile, `export async function durable() { /* durable prologue */ "use workflow"; return "durable" }\n`)

  expect(hasVercelNativeWorkflowEntry(rootDir, [{ handler: workflowFile, name: "welcome", source: "vite-suffix" }])).toBe(true)
})

it("detects shorthand user-authored native Vercel workflow options", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-shorthand-native-option-")
  const workflowFile = join(rootDir, "server", "workflows", "welcome.workflow.ts")
  const nativeFile = join(rootDir, "server", "workflows", "durable.ts")
  await mkdir(join(rootDir, "server", "workflows"), { recursive: true })
  await writeFile(workflowFile, `import { durable as native } from "./durable.js"\nexport default defineWorkflow({ handler: async () => "inline", native })\n`)
  await writeFile(nativeFile, `export async function durable() {\n  "use workflow"\n}\n`)

  expect(hasVercelNativeWorkflowEntry(rootDir, [{ handler: workflowFile, name: "welcome", source: "vite-suffix" }])).toBe(true)
})

it("ignores workflow directive examples in comments", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-commented-native-entry-")
  const workflowFile = join(rootDir, "server", "workflows", "welcome.workflow.ts")
  await mkdir(join(rootDir, "server", "workflows"), { recursive: true })
  await writeFile(workflowFile, `/*\n"use workflow"\n*/\nexport default defineWorkflow({ handler: async () => "inline" })\n`)

  expect(hasVercelNativeWorkflowEntry(rootDir, [{ handler: workflowFile, name: "welcome", source: "vite-suffix" }])).toBe(false)
})

it("ignores native entries imported only in comments", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-commented-native-import-")
  const workflowFile = join(rootDir, "server", "workflows", "welcome.workflow.ts")
  const nativeFile = join(rootDir, "server", "durable.ts")
  await mkdir(join(rootDir, "server", "workflows"), { recursive: true })
  await writeFile(workflowFile, `// import { durable } from "../durable.js"\nexport default defineWorkflow({ handler: async () => "inline" })\n`)
  await writeFile(nativeFile, `export async function durable() {\n  "use workflow"\n}\n`)

  expect(hasVercelNativeWorkflowEntry(rootDir, [{ handler: workflowFile, name: "welcome", source: "vite-suffix" }])).toBe(false)
})

it("ignores unrelated native functions imported by inline workflows", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-unrelated-native-import-")
  const workflowFile = join(rootDir, "server", "workflows", "welcome.workflow.ts")
  const nativeFile = join(rootDir, "server", "workflows", "durable.ts")
  await mkdir(join(rootDir, "server", "workflows"), { recursive: true })
  await writeFile(workflowFile, `import "./durable.js"\nexport default defineWorkflow({ handler: async () => "inline" })\n`)
  await writeFile(nativeFile, `export async function durable() { "use workflow" }\n`)

  expect(hasVercelNativeWorkflowEntry(rootDir, [{ handler: workflowFile, name: "welcome", source: "vite-suffix" }])).toBe(false)
})

it("keeps suffix Workflow discovery relative to a nested Vite root", async () => {
  const projectRoot = await createWorkspaceTempDir("vitehub-workflow-project-root-")
  const viteRoot = join(projectRoot, "apps", "web")
  await mkdir(join(viteRoot, "src"), { recursive: true })
  await mkdir(join(projectRoot, "apps", "sibling", "src"), { recursive: true })
  await writeFile(join(viteRoot, "src", "cleanup.workflow.ts"), "export default defineWorkflow({ handler: async () => undefined })\n")
  await writeFile(join(projectRoot, "apps", "sibling", "src", "noise.workflow.ts"), "export default defineWorkflow({ handler: async () => undefined })\n")

  const artifacts = await writeProviderEntries(projectRoot, false, {}, undefined, false, undefined, viteRoot)

  expect(artifacts.definitions.map(definition => definition.name)).toEqual(["cleanup"])
})

it("serves the named app entry in place of src/server.ts", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-app-entry-")
  await mkdir(join(rootDir, "src"), { recursive: true })
  await mkdir(join(rootDir, "server", "workflows"), { recursive: true })
  await writeFile(join(rootDir, "src", "server.ts"), "export default { fetch: () => new Response('default') }\n")
  await writeFile(join(rootDir, "src", "server-workflow.ts"), "export default { fetch: () => new Response('workflow') }\n")
  await writeFile(join(rootDir, "server", "workflows", "welcome.ts"), "export default async function welcome() {}\n")

  const defaultEntry = await writeProviderEntries(rootDir, false)
  await expect(readFile(defaultEntry.cloudflareWorkerFile, "utf8")).resolves.toMatch(/import workflowApp from ".*\/src\/server\.ts"/)

  const namedEntry = await writeProviderEntries(rootDir, false, {}, undefined, "server-workflow.ts")
  const cloudflareWorker = await readFile(namedEntry.cloudflareWorkerFile, "utf8")
  expect(cloudflareWorker).toMatch(/import workflowApp from ".*\/src\/server-workflow\.ts"/)
  expect(cloudflareWorker).not.toContain("/src/server.ts")
  await expect(readFile(namedEntry.vercelServerFile, "utf8")).resolves.toMatch(/import workflowApp from ".*\/src\/server-workflow\.ts"/)
})

it("seeds provider source retention with Workflow Definition handlers and steps", { timeout: buildOutputTestTimeout }, async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-provider-sources-")
  const handler = join(rootDir, "server", "workflows", "welcome.ts")
  const workflowDirectory = join(rootDir, "server", "workflows", "cleanup")
  const step = join(rootDir, "server", "workflows", "cleanup", "01-cleanup.ts")
  const mixedDirectory = join(rootDir, "server", "workflows", "mixed")
  const mixedHandler = join(mixedDirectory, "index.ts")
  const mixedStep = join(mixedDirectory, "01-mixed.ts")
  const mixedDependencyRoot = join(rootDir, "mixed-dependency")
  const mixedDependency = join(mixedDependencyRoot, "value.mjs")
  const agentHandler = join(rootDir, "server", "agents", "review", "agent.ts")
  const skillsRoot = join(dirname(agentHandler), "skills")
  const workspaceRoot = join(dirname(agentHandler), "workspace")
  const instructionRoot = join(dirname(agentHandler), "policies")
  const instructions = join(dirname(agentHandler), "instructions.md")
  const policy = join(instructionRoot, "tone.md")
  await Promise.all([
    mkdir(workflowDirectory, { recursive: true }),
    mkdir(mixedDirectory, { recursive: true }),
    mkdir(mixedDependencyRoot, { recursive: true }),
    mkdir(join(skillsRoot, "review"), { recursive: true }),
    mkdir(workspaceRoot, { recursive: true }),
    mkdir(instructionRoot, { recursive: true }),
  ])
  await writeFile(handler, "export default async function welcome() {}\n")
  await writeFile(step, "export default async function cleanup() {}\n")
  await writeFile(mixedHandler, 'export { value } from "../../../mixed-dependency/value.mjs"\n')
  await writeFile(mixedStep, "export default async function mixed() {}\n")
  await writeFile(join(mixedDependencyRoot, ".git"), "gitdir: /tmp/mixed-dependency.git\n")
  await writeFile(mixedDependency, 'export const value = "retained"\n')
  await writeFile(agentHandler, "export default defineAgent({ runtime: agentWorkflow() })\n")
  await writeFile(join(skillsRoot, "review", "SKILL.md"), "# Review\n")
  await writeFile(join(skillsRoot, "review", ".git"), "gitdir: /tmp/review-skill.git\n")
  await writeFile(join(workspaceRoot, ".git"), "gitdir: /tmp/review-workspace.git\n")
  await writeFile(instructions, "@./policies/tone.md\n")
  await writeFile(policy, "Be concise.\n")
  await writeFile(join(instructionRoot, ".git"), "gitdir: /tmp/review-policies.git\n")

  const sources = discoverWorkflowProviderSourcePaths(rootDir)
  expect(sources.sort()).toEqual([
    agentHandler,
    handler,
    instructions,
    mixedHandler,
    mixedStep,
    skillsRoot,
    step,
    workspaceRoot,
  ].sort())
  expect(sources).not.toContain(workflowDirectory)
  expect(sources).not.toContain(mixedDirectory)

  const retained = await retainProviderOutputSources({
    artifactDir: join(rootDir, ".vitehub", "workflow-generations", "test", "sources"),
    paths: sources,
    roots: [rootDir],
  })
  await expect(readFile(retained.resolve(mixedDependency), "utf8")).resolves.toContain('value = "retained"')
})

it("preserves literal parent Agent Workflow references without retaining their targets", { timeout: buildOutputTestTimeout }, async () => {
  const container = await createWorkspaceTempDir("vitehub-workflow-parent-instructions-")
  const rootDir = join(container, "apps", "web")
  const agentRoot = join(rootDir, "server", "agents", "review")
  const handler = join(agentRoot, "agent.ts")
  const policy = join(container, "shared", "policy.md")
  await Promise.all([
    mkdir(agentRoot, { recursive: true }),
    mkdir(dirname(policy), { recursive: true }),
  ])
  await Promise.all([
    writeFile(handler, "export default defineAgent({ runtime: agentWorkflow() })\n"),
    writeFile(join(agentRoot, "instructions.md"), `@${relative(agentRoot, policy)}\nReview the change.\n`),
    writeFile(policy, "Follow the shared Workflow policy.\n"),
  ])

  const providerSources = discoverWorkflowProviderSources(rootDir)
  expect(providerSources.paths).not.toContain(policy)
  const artifactDir = join(rootDir, ".vitehub", "workflow-generations", "test")
  const retained = await retainProviderOutputSources({
    artifactDir: join(artifactDir, "sources"),
    paths: providerSources.paths,
    roots: [rootDir],
  })
  const retainedAgentInstructions = new Map([...providerSources.agentInstructions]
    .map(([sourceHandler, instructions]) => [retained.resolve(sourceHandler), instructions]))
  await rm(policy)

  const artifacts = await writeProviderEntries(
    rootDir,
    false,
    {},
    undefined,
    false,
    undefined,
    retained.resolve(rootDir),
    join(artifactDir, "output"),
    retainedAgentInstructions,
  )

  const registry = await readFile(registryRuntimeFile(artifacts.registryFile), "utf8")
  expect(registry).not.toContain("Follow the shared Workflow policy.")
  expect(registry).toContain(`@${relative(agentRoot, policy)}`)
  expect(registry).toContain("Review the change.")
})

it("publishes staged generated Workflow entries during Provider Output finalization", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-staged-output-")
  const retainedRoot = join(rootDir, ".vitehub", "workflow-generations", "test", "sources")
  const artifactDir = join(rootDir, ".vitehub", "workflow-generations", "test", "output")
  const retainedWorkflowFile = join(retainedRoot, "server", "workflows", "cleanup", "01-cleanup.ts")
  const retainedAppFile = join(retainedRoot, "src", "server.ts")
  await mkdir(join(retainedRoot, "server", "workflows", "cleanup"), { recursive: true })
  await mkdir(join(retainedRoot, "src"), { recursive: true })
  await writeFile(retainedWorkflowFile, "export default async function cleanup() {}\n")
  await writeFile(retainedAppFile, "export default { async fetch() { return new Response('ok') } }\n")
  const artifacts = await writeProviderEntries(
    rootDir,
    false,
    { workflow: "vite-hub/workflow" },
    undefined,
    true,
    undefined,
    retainedRoot,
    artifactDir,
  )

  const registryContents = await readFile(registryRuntimeFile(artifacts.registryFile), "utf8")
  expect(registryContents).toContain(pathToFileURL(retainedWorkflowFile).href)
  expect(registryContents).toContain("workflow//./.vitehub/workflow/vercel-native/")
  const [vercelNativeFile] = artifacts.vercelNativeFiles
  await expect(readFile(vercelNativeFile!, "utf8")).resolves.toContain(retainedWorkflowFile)
  expect(() => buildSync({ bundle: true, entryPoints: [vercelNativeFile!], platform: "node", write: false })).not.toThrow()
  await expect(readFile(artifacts.cloudflareWorkerFile, "utf8")).resolves.toContain(`from ${JSON.stringify(workflowRuntimeModule("cloudflare-vite"))}`)
  await expect(readFile(artifacts.cloudflareWorkerFile, "utf8")).resolves.toContain(`from ${JSON.stringify(workflowRuntimeModule("cloudflare-runner"))}`)
  await expect(readFile(artifacts.vercelServerFile, "utf8")).resolves.toContain(`from ${JSON.stringify(workflowRuntimeModule("vercel-vite"))}`)

  const publishedDir = join(rootDir, ".vitehub", "workflow")
  await generateWorkflowProviderOutputs({
    artifacts,
    clientOutDir: join(rootDir, "dist", "client"),
    rootDir,
    workflow: {},
  }, async options => {
    expect(options.cloudflare?.bundleEntry).toBe(join(publishedDir, "cloudflare-worker.mjs"))
    expect(options.vercel?.bundleEntry).toBe(join(publishedDir, "vercel-server.mjs"))
  })

  const publishedWorkflowFile = join(publishedDir, "sources", "server", "workflows", "cleanup", "01-cleanup.ts")
  const publishedAppFile = join(publishedDir, "sources", "src", "server.ts")
  await expect(readFile(join(publishedDir, "registry-runtime.mjs"), "utf8")).resolves.toContain(pathToFileURL(publishedWorkflowFile).href)
  await expect(readFile(join(publishedDir, "cloudflare-worker.mjs"), "utf8")).resolves.toContain(`from "./sources/src/server.ts"`)
  await expect(readFile(join(publishedDir, "vercel-server.mjs"), "utf8")).resolves.toContain(`from "./sources/src/server.ts"`)
  await expect(readdir(join(publishedDir, "vercel-native"))).resolves.toHaveLength(1)
  const [publishedNativeFile] = await readdir(join(publishedDir, "vercel-native"))
  await expect(readFile(join(publishedDir, "vercel-native", publishedNativeFile!), "utf8")).resolves.toContain(publishedWorkflowFile)
  await expect(stat(publishedWorkflowFile)).resolves.toBeDefined()
  await expect(stat(publishedAppFile)).resolves.toBeDefined()
  await rm(join(rootDir, ".vitehub", "workflow-generations", "test"), { force: true, recursive: true })
  expect(() => buildSync({ bundle: true, entryPoints: [join(publishedDir, "vercel-native", publishedNativeFile!)], platform: "node", write: false })).not.toThrow()

  const cloudflareViteStub = join(rootDir, "cloudflare-vite-stub.mjs")
  const cloudflareRunnerStub = join(rootDir, "cloudflare-runner-stub.mjs")
  const workflowRuntimeStub = join(rootDir, "workflow-runtime-stub.mjs")
  await writeFile(cloudflareViteStub, "export const createWorkflowCloudflareWorker = options => options\nexport const installWorkflowCloudflareRuntime = () => undefined\n")
  await writeFile(cloudflareRunnerStub, "export const runCloudflareWorkflow = async () => undefined\n")
  await writeFile(workflowRuntimeStub, "export const createWorkflowSteps = () => []\nexport const takeInlineWorkflowDefinitionForModule = () => undefined\n")
  const runtimeStubs: Record<string, string> = {
    [workflowRuntimeModule("cloudflare-runner")]: cloudflareRunnerStub,
    [workflowRuntimeModule("cloudflare-vite")]: cloudflareViteStub,
    [workflowRuntimeModule("execute")]: workflowRuntimeStub,
    [workflowRuntimeModule("state")]: workflowRuntimeStub,
  }
  const fileUrlPlugin: import("esbuild").Plugin = {
    name: "file-url",
    setup(build) {
      build.onResolve({ filter: /^file:/ }, args => ({ path: fileURLToPath(args.path) }))
      build.onResolve({ filter: /runtime/ }, args => runtimeStubs[args.path] ? { path: runtimeStubs[args.path]! } : undefined)
    },
  }
  await expect(build({
    bundle: true,
    entryPoints: [join(publishedDir, "cloudflare-worker.mjs")],
    external: ["cloudflare:workflows"],
    platform: "neutral",
    plugins: [fileUrlPlugin],
    write: false,
  })).resolves.toBeDefined()

  const ownerArtifacts = await writeProviderEntries(rootDir, false, {}, undefined, false, undefined, rootDir, join(rootDir, ".vitehub", "workflow-owner-output"))
  await expect(build({
    bundle: true,
    entryPoints: [ownerArtifacts.cloudflareWorkerFile],
    external: ["cloudflare:workflows"],
    platform: "neutral",
    plugins: [fileUrlPlugin],
    write: false,
  })).resolves.toBeDefined()
})

it("removes partial staged Workflow publication when preparation fails", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-staged-publication-failure-")
  const retainedRoot = join(rootDir, ".vitehub", "workflow-generations", "test", "sources")
  const artifactDir = join(rootDir, ".vitehub", "workflow-generations", "test", "output")
  await mkdir(retainedRoot, { recursive: true })
  const artifacts = await writeProviderEntries(rootDir, false, {}, undefined, false, undefined, retainedRoot, artifactDir)
  await rm(registryRuntimeFile(artifacts.registryFile))

  await expect(generateWorkflowProviderOutputs({
    artifacts,
    clientOutDir: join(rootDir, "dist", "client"),
    hosting: "node-server",
    rootDir,
    workflow: false,
  }, async options => await options.afterWrite?.())).rejects.toThrow()

  const viteHubEntries = await readdir(join(rootDir, ".vitehub"))
  expect(viteHubEntries.some(entry => entry.endsWith(".next"))).toBe(false)
})

it("restores published Workflow artifacts when standalone output fails", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-publication-rollback-")
  const generatedDir = join(rootDir, ".vitehub", "workflow")
  const cloudflareOutputRoot = createDefaultCloudflareOutputRoot(rootDir)
  const cloudflareWorkerFile = join(cloudflareOutputRoot, "worker.mjs")
  const cloudflareConfigFile = join(cloudflareOutputRoot, "wrangler.json")
  const vercelWorkflowRoot = join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow")
  const retainedRoot = join(rootDir, ".vitehub", "workflow-generations", "test", "sources")
  const artifactDir = join(rootDir, ".vitehub", "workflow-generations", "test", "output")
  await Promise.all([
    mkdir(cloudflareOutputRoot, { recursive: true }),
    mkdir(generatedDir, { recursive: true }),
    mkdir(join(rootDir, ".vercel", "output", "config.json"), { recursive: true }),
    mkdir(retainedRoot, { recursive: true }),
    mkdir(vercelWorkflowRoot, { recursive: true }),
  ])
  await writeFile(cloudflareWorkerFile, "previous worker\n")
  await writeFile(cloudflareConfigFile, '{"main":"worker.mjs"}\n')
  await writeFile(join(generatedDir, "previous.txt"), "previous\n")
  await writeFile(join(vercelWorkflowRoot, ".vitehub-owned"), '{"files":{},"routes":[],"version":1}\n')
  const artifacts = await writeProviderEntries(rootDir, false, {}, undefined, false, undefined, retainedRoot, artifactDir)

  await expect(generateWorkflowProviderOutputs({
    artifacts,
    clientOutDir: join(rootDir, "dist", "client"),
    hosting: "cloudflare-module",
    rootDir,
    workflow: {},
  })).rejects.toThrow()

  await expect(readFile(join(generatedDir, "previous.txt"), "utf8")).resolves.toBe("previous\n")
  await expect(readFile(join(generatedDir, "cloudflare-worker.mjs"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  await expect(readFile(cloudflareWorkerFile, "utf8")).resolves.toBe("previous worker\n")
  await expect(readFile(cloudflareConfigFile, "utf8").then(JSON.parse)).resolves.toEqual({ main: "worker.mjs" })
})

it("keeps published Workflow artifacts when backup retirement fails after partial deletion", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-publication-retirement-failure-")
  const generatedDir = join(rootDir, ".vitehub", "workflow")
  const retainedRoot = join(rootDir, ".vitehub", "workflow-generations", "test", "sources")
  const artifactDir = join(rootDir, ".vitehub", "workflow-generations", "test", "output")
  await Promise.all([mkdir(generatedDir, { recursive: true }), mkdir(retainedRoot, { recursive: true })])
  await writeFile(join(generatedDir, "previous.txt"), "previous\n")
  const artifacts = await writeProviderEntries(rootDir, false, {}, undefined, false, undefined, retainedRoot, artifactDir)

  workflowBackupRetirement.attempts = 0
  workflowBackupRetirement.enabled = true
  workflowBackupRetirement.options = undefined
  try {
    await expect(generateWorkflowProviderOutputs({
      artifacts,
      clientOutDir: join(rootDir, "dist", "client"),
      hosting: "node-server",
      rootDir,
      workflow: false,
    }, async options => await options.afterWrite?.())).resolves.toBeDefined()
  }
  finally {
    workflowBackupRetirement.enabled = false
  }

  expect(workflowBackupRetirement.attempts).toBe(1)
  expect(workflowBackupRetirement.options).toMatchObject({
    force: true,
    maxRetries: 5,
    recursive: true,
    retryDelay: 50,
  })
  await expect(readFile(join(generatedDir, "previous.txt"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  await expect(readFile(join(generatedDir, "registry.mjs"), "utf8")).resolves.toContain("export")
})

it("preserves staged Workflow imports from configured external server directories", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-staged-external-")
  const retainedRoot = join(rootDir, ".vitehub", "workflow-generations", "test", "sources")
  const artifactDir = join(rootDir, ".vitehub", "workflow-generations", "test", "output")
  const externalServerDir = join(rootDir, "..", `${basename(rootDir)}-external-server`)
  const externalWorkflowDir = join(externalServerDir, "workflows", "external-native")
  const externalHandler = join(externalServerDir, "workflows", "external-handler.workflow.ts")
  const externalStep = join(externalWorkflowDir, "01-external.ts")
  tempDirs.push(externalServerDir)
  await mkdir(retainedRoot, { recursive: true })
  await mkdir(externalWorkflowDir, { recursive: true })
  await writeFile(externalHandler, "export default async function external() {}\n")
  await writeFile(externalStep, "export default async function externalStep() {}\n")

  const artifacts = await writeProviderEntries(rootDir, false, {}, [externalServerDir], false, undefined, retainedRoot, artifactDir)

  const registryContents = await readFile(registryRuntimeFile(artifacts.registryFile), "utf8")
  expect(registryContents).toContain(pathToFileURL(externalHandler).href)
  expect(registryContents).toContain(pathToFileURL(externalStep).href)
  const nativeContents = await Promise.all(artifacts.vercelNativeFiles.map(async file => await readFile(file, "utf8")))
  expect(nativeContents).toHaveLength(2)
  expect(nativeContents.filter(contents => contents.includes(externalStep))).toHaveLength(1)
  expect(nativeContents.filter(contents => contents.includes(externalHandler))).toHaveLength(1)
  for (const file of artifacts.vercelNativeFiles) {
    expect(() => buildSync({ bundle: true, entryPoints: [file], external: ["workflow"], platform: "node", write: false })).not.toThrow()
  }
})

it("bundles only the host-inferred Cloudflare output with Cloudflare Email imports", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-cloudflare-email-")
  const workflowDir = join(rootDir, "server", "workflows", "recap")
  const emailDefinition = join(rootDir, "email-definition.mjs")
  await mkdir(workflowDir, { recursive: true })
  await writeFile(emailDefinition, "import { EmailMessage } from 'cloudflare:email'\nexport default EmailMessage\n")
  await writeFile(join(workflowDir, "01-email.ts"), "import email from '#vitehub/email/definition'\nexport default async function send() { return email }\n")

  await generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist", "client"),
    hosting: "cloudflare-module",
    providerImportAliases: { "#vitehub/email/definition": emailDefinition },
    rootDir,
    workflow: undefined,
  })

  await expect(readFile(join(createDefaultCloudflareOutputRoot(rootDir), "worker.mjs"), "utf8")).resolves.toContain("cloudflare:email")
  expect(existsSync(join(rootDir, ".vercel", "output", "functions", "__server.func"))).toBe(false)
})

it("binds the Durable Object that counts runs only when a Cloudflare Workflow sets concurrency", { timeout: buildOutputTestTimeout }, async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-cloudflare-concurrency-")
  const workflowsDir = join(rootDir, "server", "workflows")
  await mkdir(join(workflowsDir, "review"), { recursive: true })
  await writeFile(join(workflowsDir, "welcome.ts"), "export default { handler: async () => 'welcome' }\n")
  const build = async () => {
    await generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist", "client"), hosting: "cloudflare-module", rootDir, workflow: undefined })
    const outputRoot = createDefaultCloudflareOutputRoot(rootDir)
    return {
      entry: await readFile(join(outputRoot, "worker.mjs"), "utf8"),
      wrangler: JSON.parse(await readFile(join(outputRoot, "wrangler.json"), "utf8")) as Record<string, unknown>,
    }
  }

  const wranglerFile = join(createDefaultCloudflareOutputRoot(rootDir), "wrangler.json")
  const existingBinding = { class_name: "Cart", name: "CART" }
  const existingMigration = { new_sqlite_classes: ["Cart"], tag: "cart-v1" }
  const laterMigration = { new_sqlite_classes: ["Inventory"], tag: "inventory-v1" }
  const plain = await build()
  expect(plain.entry).not.toContain("ViteHubWorkflowConcurrency")
  expect(plain.wrangler).not.toHaveProperty("durable_objects")
  await writeFile(wranglerFile, JSON.stringify({
    ...plain.wrangler,
    durable_objects: { bindings: [existingBinding] },
    migrations: [existingMigration],
  }))

  await writeFile(join(workflowsDir, "review", "index.ts"), "const review = { concurrency: 3, handler: async () => 'reviewed' }\nexport default review\n")
  const limited = await build()
  expect(limited.entry).toContain("ViteHubWorkflowConcurrency")
  const bindings = [existingBinding, { class_name: "ViteHubWorkflowConcurrency", name: "VITEHUB_WORKFLOW_CONCURRENCY" }]
  const migrations = [existingMigration, { new_sqlite_classes: ["ViteHubWorkflowConcurrency"], tag: "vitehub-workflow-concurrency-v1" }]
  expect(limited.wrangler).toMatchObject({ durable_objects: { bindings }, migrations })
  await writeFile(wranglerFile, JSON.stringify({ ...limited.wrangler, migrations: [...migrations, laterMigration] }))
  expect((await build()).wrangler).toMatchObject({ durable_objects: { bindings }, migrations: [...migrations, laterMigration] })

  await rm(join(workflowsDir, "review"), { recursive: true })
  const removed = await build()
  expect(removed.entry).not.toContain("ViteHubWorkflowConcurrency")
  expect(removed.wrangler).toMatchObject({ durable_objects: { bindings: [existingBinding] }, migrations: [existingMigration, laterMigration] })

  await writeFile(wranglerFile, JSON.stringify(limited.wrangler))
  await generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist", "client"), rootDir, workflow: { driver: "openworkflow", sqlite: { path: ":memory:" } } })
  await expect(readFile(wranglerFile, "utf8").then(JSON.parse)).resolves.toEqual({
    durable_objects: { bindings: [existingBinding] },
    migrations: [existingMigration],
  })
})

it("fails a Vercel build for a Workflow that sets concurrency", { timeout: buildOutputTestTimeout }, async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-vercel-concurrency-")
  const workflowsDir = join(rootDir, "server", "workflows")
  await mkdir(workflowsDir, { recursive: true })
  await writeFile(join(workflowsDir, "review.ts"), "import { defineWorkflow } from '@vite-hub/workflow'\nexport default defineWorkflow({ concurrency: 3, handler: async () => 'reviewed' })\n")

  await expect(generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), rootDir, workflow: { driver: "vercel" } }))
    .rejects.toMatchObject({ code: "WORKFLOW_CONCURRENCY_VERCEL_UNSUPPORTED" })
})

it("keeps generated native step imports scoped to each directory Workflow", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-native-isolation-")
  for (const name of ["alpha", "beta"]) {
    const workflowDir = join(rootDir, "server", "workflows", name)
    await mkdir(workflowDir, { recursive: true })
    await writeFile(join(workflowDir, `01-${name}.ts`), `export default async function ${name}(input) { return input }\n`)
  }

  const artifacts = await writeProviderEntries(rootDir, { driver: "vercel" })
  const nativeContents = await Promise.all(artifacts.vercelNativeFiles.map(file => readFile(file, "utf8")))

  expect(nativeContents).toHaveLength(2)
  expect(nativeContents.filter(contents => contents.includes("01-alpha.ts"))).toHaveLength(1)
  expect(nativeContents.filter(contents => contents.includes("01-beta.ts"))).toHaveLength(1)
  expect(nativeContents.every(contents => !(contents.includes("01-alpha.ts") && contents.includes("01-beta.ts")))).toBe(true)
})

it("generates one native Vercel root step for a single-file Workflow", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-native-single-file-")
  const workflowDir = join(rootDir, "server", "workflows")
  await mkdir(workflowDir, { recursive: true })
  await writeFile(join(workflowDir, "double.ts"), `async function double(value) { "use step"; return value * 2 }
export default { handler: async ({ id, payload }) => ({ id, native: await double(payload), date: new Date(0), missing: undefined }) }
`)
  await writeFile(join(workflowDir, "wait.ts"), "export default { handler: async ({ sleep }) => { await sleep('1 day') } }\n")

  const artifacts = await writeProviderEntries(rootDir, { driver: "vercel" })
  expect(artifacts.vercelNativeFiles).toHaveLength(2)
  const nativeFile = artifacts.vercelNativeFiles.find(file => file.endsWith(`${createHash("sha256").update("double").digest("hex")}.mjs`))
  expect(nativeFile).toBeDefined()
  const contents = await readFile(nativeFile!, "utf8")
  const exportName = `${getCloudflareWorkflowClassName("double")}Native`
  expect(contents.match(/"use step"/g)).toHaveLength(1)
  expect(contents).toContain(`export async function ${exportName}(context) {\n  "use workflow"`)
  const registry = await readFile(registryRuntimeFile(artifacts.registryFile), "utf8")
  expect(registry).toContain(`workflow//./.vitehub/workflow/vercel-native/${basename(nativeFile!, ".mjs")}//${exportName}`)

  const native = await import(pathToFileURL(nativeFile!).href)
  const waitFile = artifacts.vercelNativeFiles.find(file => file !== nativeFile)!
  const wait = await import(pathToFileURL(waitFile).href)
  await import("workflow")
  const stepStorage = Reflect.get(globalThis, Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"))
  expect(stepStorage).toBeInstanceOf(AsyncLocalStorage)
  await stepStorage.run({ workflowMetadata: { workflowRunId: "wrun_test" } }, async () => {
    await expect(native[exportName]({ name: "double", payload: 21, provider: "vercel" }))
      .resolves.toEqual({ id: "wrun_test", native: 42, date: "1970-01-01T00:00:00.000Z" })
    await expect(wait[`${getCloudflareWorkflowClassName("wait")}Native`]({ name: "wait", provider: "vercel" })).rejects.toMatchObject({ code: "WORKFLOW_ROOT_STEP_SLEEP" })
  })
})

it("generates no native Vercel entry for a single file that brings its own", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-native-single-file-own-")
  const workflowDir = join(rootDir, "server", "workflows")
  await mkdir(workflowDir, { recursive: true })
  await writeFile(join(workflowDir, "durable.ts"), 'export async function durable() {\n  "use workflow"\n  return "durable"\n}\n')
  await writeFile(join(workflowDir, "welcome.ts"), 'import { durable } from "./durable.ts"\nexport default { handler: async () => "inline", native: durable }\n')

  const artifacts = await writeProviderEntries(rootDir, { driver: "vercel" })
  expect(artifacts.vercelNativeFiles).toEqual([])
})

it("builds a single-file Workflow as one Workflow DevKit step", { timeout: buildOutputTestTimeout }, async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-native-single-file-build-")
  const workflowDir = join(rootDir, "server", "workflows")
  await mkdir(workflowDir, { recursive: true })
  await writeFile(join(workflowDir, "report.ts"), 'export default { handler: async ({ payload }) => `report for ${payload}` }\n')

  await generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), rootDir, workflow: { driver: "vercel" } })

  const outputDir = join(rootDir, ".vercel/output/functions/.well-known/workflow/v1")
  const exportName = `${getCloudflareWorkflowClassName("report")}Native`
  const manifest = await readFile(join(outputDir, "manifest.json"), "utf8")
  expect(manifest).toContain(`workflow//./.vitehub/workflow/vercel-native/${createHash("sha256").update("report").digest("hex")}//${exportName}`)
  expect(new Set(manifest.match(/"step\/\/\.\/\.vitehub\/workflow\/vercel-native\/[^"]+"/g))).toEqual(new Set([`"step//./.vitehub/workflow/vercel-native/${createHash("sha256").update("report").digest("hex")}//${exportName}Step"`]))
  const output = await readFile(join(outputDir, "flow.func/index.mjs"), "utf8")
  const vmStart = output.indexOf("workflowCode =")
  expect(output.slice(0, vmStart)).toContain("report for ")
  expect(output.slice(vmStart)).not.toContain("report for ")
})

it("fails a Vercel build for a folder Workflow with an index handler and no native entry", { timeout: buildOutputTestTimeout }, async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-vercel-index-")
  const workflowDir = join(rootDir, "server", "workflows", "onboard")
  await mkdir(workflowDir, { recursive: true })
  await writeFile(join(workflowDir, "index.ts"), `async function createUser(steps, payload) { "use step"; return steps.createUser(payload) }
export default { handler: async ({ payload, steps }) => ({ native: await createUser(steps, payload) }) }
`)
  await writeFile(join(workflowDir, "01.create-user.ts"), "export default async function createUser(input) { return input }\n")

  await expect(generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), rootDir, workflow: { driver: "vercel" } }))
    .rejects.toMatchObject({ code: "WORKFLOW_VERCEL_INDEX_NOT_NATIVE" })
  await expect(generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), rootDir, workflow: { driver: "openworkflow" } })).resolves.toBeDefined()
})

it("keeps generated native module paths stable when discovery order changes", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-native-identity-")
  const betaDir = join(rootDir, "server", "workflows", "beta")
  await mkdir(betaDir, { recursive: true })
  await writeFile(join(betaDir, "01-beta.ts"), "export default async function beta(input) { return input }\n")

  const before = await writeProviderEntries(rootDir, { driver: "vercel" })
  const [betaFile] = before.vercelNativeFiles

  const alphaDir = join(rootDir, "server", "workflows", "alpha")
  await mkdir(alphaDir, { recursive: true })
  await writeFile(join(alphaDir, "01-alpha.ts"), "export default async function alpha(input) { return input }\n")
  const after = await writeProviderEntries(rootDir, { driver: "vercel" })

  expect(betaFile).toMatch(/\/vercel-native\/[a-f0-9]{64}\.mjs$/)
  expect(after.vercelNativeFiles).toContain(betaFile)
})

it("keeps astral Unicode native module identities distinct", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-native-unicode-")
  for (const name of ["😀", "😁"]) {
    const workflowDir = join(rootDir, "server", "workflows", name)
    await mkdir(workflowDir, { recursive: true })
    await writeFile(join(workflowDir, "01-step.ts"), "export default async function step(input) { return input }\n")
  }

  const artifacts = await writeProviderEntries(rootDir, { driver: "vercel" })

  expect(artifacts.vercelNativeFiles).toHaveLength(2)
  expect(new Set(artifacts.vercelNativeFiles)).toHaveLength(2)
})

it("preserves WDK optional externals while installing the Email definition", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-email-bootstrap-")
  const flowFile = join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow", "v1", "flow.func", "index.mjs")
  const emailDefinitionFile = join(rootDir, "email-definition.mjs")
  await mkdir(resolve(flowFile, ".."), { recursive: true })
  await writeFile(flowFile, `import credentials from "@aws-sdk/credential-provider-web-identity"\nexport { credentials }\nexport default async function handler() {}\n`)
  await writeFile(emailDefinitionFile, "export default { handler: async () => undefined }\n")

  await installEmailDefinitionInVercelWorkflowOutput(rootDir, emailDefinitionFile)

  const combinedFlow = await readFile(flowFile, "utf8")
  expect(combinedFlow).toContain("@aws-sdk/credential-provider-web-identity")
  expect(combinedFlow).toMatch(/globalThis\[(?:\/\*.*?\*\/\s*)?Symbol\.for\(["']vitehub\.email\.definition["']\)\]\s*=/)
  expect(combinedFlow).toMatch(/export\s*\{[^}]*\s+as\s+default/)
})

it("resolves app aliases in an Email driver bundled into the native Vercel flow", { timeout: buildOutputTestTimeout }, async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-email-alias-")
  const workflowDir = join(rootDir, "server", "workflows", "welcome")
  await mkdir(workflowDir, { recursive: true })
  await writeFile(join(workflowDir, "01-step.ts"), "export default async function step(input) { return input }\n")
  const emailDefinitionFile = join(rootDir, "email-definition.mjs")
  const providerFile = join(rootDir, "provider.mjs")
  await writeFile(emailDefinitionFile, "import driver from './email-driver.mjs'\nexport default { driver }\n")
  await writeFile(join(rootDir, "email-driver.mjs"), "import { provider } from '@app/provider'\nexport default () => ({ name: provider })\n")
  await writeFile(providerFile, "export const provider = 'aliased-email-provider'\n")

  await generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist"),
    importBase: "@vite-hub/workflow",
    providerImportAliases: { "#vitehub/email/definition": emailDefinitionFile, "@app/provider": providerFile },
    rootDir,
    workflow: { driver: "vercel" },
  })

  const flowFile = join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow", "v1", "flow.func", "index.mjs")
  await expect(readFile(flowFile, "utf8")).resolves.toContain("aliased-email-provider")
})

it("installs the Email definition when the WDK flow has only named exports", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-email-named-flow-")
  const flowFile = join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow", "v1", "flow.func", "index.mjs")
  const emailDefinitionFile = join(rootDir, "email-definition.mjs")
  await mkdir(resolve(flowFile, ".."), { recursive: true })
  await writeFile(flowFile, "export async function POST() {}\n")
  await writeFile(emailDefinitionFile, "export default { handler: async () => undefined }\n")

  await installEmailDefinitionInVercelWorkflowOutput(rootDir, emailDefinitionFile)

  const combinedFlow = await readFile(flowFile, "utf8")
  expect(combinedFlow).toContain("POST")
  expect(combinedFlow).toMatch(/globalThis\[(?:\/\*.*?\*\/\s*)?Symbol\.for\(["']vitehub\.email\.definition["']\)\]\s*=/)
})

it("applies public URL configuration to native Workflow VM and step bundles", { timeout: buildOutputTestTimeout }, async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-public-url-")
  const workflowDir = join(rootDir, "server", "workflows")
  await mkdir(workflowDir, { recursive: true })
  const runtimeFile = resolve(import.meta.dirname, "../../runtime/src/public-url.ts")
  await writeFile(join(workflowDir, "native.ts"), `
import { resolvePublicUrl, consoleInvocationUrl } from ${JSON.stringify(runtimeFile)}
export async function linkStep() {
  "use step"
  return consoleInvocationUrl(resolvePublicUrl({ agentName: "bot" }), "bot", "step")
}
export async function linkWorkflow() {
  "use workflow"
  return consoleInvocationUrl(resolvePublicUrl({ agentName: "bot" }), "bot", "flow")
}
`)
  await writeFile(join(workflowDir, "links.ts"), 'import { linkWorkflow } from "./native.ts"\nexport default { handler: async () => undefined, native: linkWorkflow }\n')

  await generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist"),
    bundleDefines: {
      __VITEHUB_PUBLIC_URL__: JSON.stringify({ agents: { bot: "https://native.example.com" } }),
      __VITEHUB_APP_BASE_URL__: JSON.stringify("/portal/"),
    },
    rootDir,
    workflow: { driver: "vercel" },
  })
  const output = await readFile(join(rootDir, ".vercel/output/functions/.well-known/workflow/v1/flow.func/index.mjs"), "utf8")
  const source = output.replace(/\/\/# sourceMappingURL=.*$/gm, "")
  const vmStart = source.indexOf("workflowCode =")
  expect(vmStart).toBeGreaterThan(-1)
  const vmLiteral = source.slice(vmStart).match(/^workflowCode = (`(?:\\[\s\S]|[^`])*`);/)?.[1]
  expect(vmLiteral).toBeDefined()
  const vmCode: string = runInNewContext(vmLiteral!, {})
  const vmContext = { URL, [Symbol.for("WORKFLOW_USE_STEP")]: vi.fn(() => vi.fn()), __private_workflows: new Map<string, () => Promise<string>>() }
  runInNewContext(vmCode, vmContext)
  const workflow = [...vmContext.__private_workflows.entries()].find(([id]) => id.endsWith("//linkWorkflow"))?.[1]
  expect(workflow).toBeDefined()
  await expect(workflow!()).resolves.toBe(hostedConsoleLink("https://native.example.com/portal", `/agents/bot/invocations/flow`))
  const steps = source.slice(0, vmStart)
  const vm = source.slice(vmStart)
  for (const bundle of [steps, vm]) {
    expect(bundle).toContain("https://native.example.com")
    expect(bundle).toContain("/portal/")
    expect(bundle).not.toContain("typeof __VITEHUB_PUBLIC_URL__")
    expect(bundle).not.toContain("typeof __VITEHUB_APP_BASE_URL__")
  }
})

it("bundles native Vercel steps that import a Markdown template and an optional package the app did not install", { timeout: buildOutputTestTimeout }, async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-native-step-resolution-")
  const workflowDir = join(rootDir, "server", "workflows")
  await mkdir(workflowDir, { recursive: true })
  await mkdir(join(rootDir, "node_modules", "agent-like"), { recursive: true })
  await writeFile(join(rootDir, "node_modules", "agent-like", "package.json"), JSON.stringify({ name: "agent-like", type: "module", exports: "./index.js" }))
  await writeFile(join(rootDir, "node_modules", "agent-like", "index.js"), 'export const loadKV = () => import("@vite-hub/kv")\n')
  await mkdir(join(rootDir, "node_modules", "@vite-hub", "kv"), { recursive: true })
  await writeFile(join(rootDir, "node_modules", "@vite-hub", "kv", "package.json"), JSON.stringify({ name: "@vite-hub/kv", type: "module", exports: {} }))
  await writeFile(join(workflowDir, "prompt.md"), "Summarize the call from {{ data.name }}.\n")
  await writeFile(join(workflowDir, "greeting.template.md"), "Hello {{ data.name }}.\n")
  await writeFile(join(workflowDir, "summary.ts"), `
import { loadKV } from "agent-like"
import renderPrompt from "./prompt.md?markdown-template"
import renderGreeting from "./greeting.template.md"
export async function promptStep(name: string) {
  "use step"
  if (name === "kv") await loadKV()
  return await renderGreeting({ name }) + await renderPrompt({ name })
}
export async function summary(name: string) {
  "use workflow"
  return await promptStep(name)
}
`)
  await writeFile(join(workflowDir, "summarize.ts"), 'import { summary } from "./summary.ts"\nexport default { handler: async () => undefined, native: summary }\n')

  await generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), rootDir, workflow: { driver: "vercel" } })

  const output = await readFile(join(rootDir, ".vercel/output/functions/.well-known/workflow/v1/flow.func/index.mjs"), "utf8")
  const steps = output.slice(0, output.indexOf("workflowCode ="))
  expect(steps).toContain("Summarize the call from {{ data.name }}.")
  expect(steps).toContain("Hello {{ data.name }}.")
  expect(steps).toContain('Cannot find package "@vite-hub/kv". Install it to use it in a Workflow.')
  expect(steps).not.toMatch(/import\(["']@vite-hub\/kv["']\)/)
  expect(steps).toContain('"step//./server/workflows/summary//promptStep"')
})

it("bundles a folder Workflow step that imports a Markdown template for Vercel", { timeout: buildOutputTestTimeout }, async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-native-folder-template-")
  const workflowDir = join(rootDir, "server", "workflows", "review")
  await mkdir(workflowDir, { recursive: true })
  await writeFile(join(workflowDir, "report.template.md"), "# Report for {{ data.name }}\n")
  await writeFile(join(workflowDir, "01.report.ts"), 'import renderReport from "./report.template.md"\nexport default async function report(input: { name: string }) { return await renderReport({ name: input.name }) }\n')

  await generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), rootDir, workflow: { driver: "vercel" } })

  const output = await readFile(join(rootDir, ".vercel/output/functions/.well-known/workflow/v1/flow.func/index.mjs"), "utf8")
  expect(output.slice(0, output.indexOf("workflowCode ="))).toContain("# Report for {{ data.name }}")
})

it.each(["regular", "symlinked"])("uses the %s project tsconfig for native Vercel steps", { timeout: buildOutputTestTimeout }, async (config) => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-native-tsconfig-")
  const workflowDir = join(rootDir, "server", "workflows")
  await mkdir(workflowDir, { recursive: true })
  await writeFile(join(workflowDir, "tsconfig.json"), "{}")
  const tsconfig = JSON.stringify({ compilerOptions: { paths: { "@app/*": ["./server/*"] } } })
  if (config === "symlinked") {
    await mkdir(join(rootDir, "config"))
    await writeFile(join(rootDir, "config", "tsconfig.json"), tsconfig)
    await symlink("config/tsconfig.json", join(rootDir, "tsconfig.json"), "file")
  }
  else {
    await writeFile(join(rootDir, "tsconfig.json"), tsconfig)
  }
  await writeFile(join(rootDir, "server", "helper.ts"), 'export const message = "resolved by the project tsconfig"\n')
  await writeFile(join(workflowDir, "summary.ts"), `
import { message } from "@app/helper"
async function summarizeStep() {
  "use step"
  return message
}
async function summary() {
  "use workflow"
  return await summarizeStep()
}
export default { handler: async () => undefined, native: summary }
`)

  await generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), nitroServer: true, rootDir, workflow: { driver: "vercel" } })

  const output = await readFile(join(rootDir, ".vercel/output/functions/.well-known/workflow/v1/flow.func/index.mjs"), "utf8")
  expect(output.slice(0, output.indexOf("workflowCode ="))).toContain("resolved by the project tsconfig")
})

it("lists bundled package steps in the Vercel manifest when package discovery is disabled", { timeout: buildOutputTestTimeout }, async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-native-manifest-")
  const workflowDir = join(rootDir, "server", "workflows")
  const packageDir = join(rootDir, "node_modules", "step-helpers")
  await mkdir(workflowDir, { recursive: true })
  await mkdir(packageDir, { recursive: true })
  await writeFile(join(packageDir, "package.json"), JSON.stringify({ name: "step-helpers", type: "module", exports: "./index.js" }))
  await writeFile(join(packageDir, "index.js"), 'export async function packageStep() { "use step"; return "package step" }\n')
  await writeFile(join(workflowDir, "summary.ts"), `
import { packageStep } from "step-helpers"
async function summarizeStep() {
  "use step"
  return await packageStep()
}
async function summary() {
  "use workflow"
  return await summarizeStep()
}
export default { handler: async () => undefined, native: summary }
`)

  vi.stubEnv("WORKFLOW_DISCOVER_NODE_MODULES", "0")
  try {
    await generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), rootDir, workflow: { driver: "vercel" } })
  }
  finally {
    vi.unstubAllEnvs()
  }

  const outputDir = join(rootDir, ".vercel/output/functions/.well-known/workflow/v1")
  const stepId = "step//./node_modules/step-helpers/index//packageStep"
  const output = await readFile(join(outputDir, "flow.func/index.mjs"), "utf8")
  expect(output.slice(0, output.indexOf("workflowCode ="))).toContain(stepId)
  await expect(readFile(join(outputDir, "manifest.json"), "utf8")).resolves.toContain(stepId)
})

it("keeps native Workflow and step IDs stable across staged builds", { timeout: buildOutputTestTimeout * 2 }, async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-stable-ids-")
  const workflowDir = join(rootDir, "server", "workflows")
  await mkdir(workflowDir, { recursive: true })
  const nativeSource = (label: string) => `export async function greet(name: string) {\n  "use step"\n  return "${label} " + name\n}\nexport async function durable(name: string) {\n  "use workflow"\n  return await greet(name)\n}\n`
  await writeFile(join(workflowDir, "durable.ts"), nativeSource("hello"))
  await writeFile(join(workflowDir, "farewell.ts"), nativeSource("bye"))
  await writeFile(join(workflowDir, "welcome.ts"), 'import { durable } from "./durable.ts"\nexport default { handler: async () => undefined, native: durable }\n')

  const buildGeneration = async (generation: string) => {
    const artifactDir = join(rootDir, ".vitehub", "workflow-generations", generation)
    const retained = await retainProviderOutputSources({
      artifactDir: join(artifactDir, "sources"),
      paths: discoverWorkflowProviderSourcePaths(rootDir),
      roots: [rootDir],
    })
    const definitionRootDir = retained.resolve(rootDir)
    const workflow = { driver: "vercel" as const }
    const artifacts = await writeProviderEntries(rootDir, workflow, {}, undefined, false, undefined, definitionRootDir, join(artifactDir, "output"))
    await generateWorkflowProviderOutputs({ artifacts, clientOutDir: join(rootDir, "dist"), definitionRootDir, rootDir, sourceRootDir: retained.resolve(rootDir), workflow })
    const manifest = await readFile(join(rootDir, ".vercel/output/functions/.well-known/workflow/v1/manifest.json"), "utf8")
    const ids = [...new Set(manifest.match(/(?:workflow|step)\/\/\.\/[^"]+/g))].sort()
    const server = await readFile(join(rootDir, ".vercel/output/functions/__server.func/index.mjs"), "utf8")
    return { ids, server }
  }

  const first = await buildGeneration("first")
  const second = await buildGeneration("second")
  expect(first.ids).toHaveLength(4)
  expect(second.ids).toEqual(first.ids)
  expect(first.ids.join("\n")).not.toContain("workflow-generations")
  const durableIds = first.ids.filter(id => id.includes("/durable//"))
  const farewellIds = first.ids.filter(id => id.includes("/farewell//"))
  expect(durableIds).toHaveLength(2)
  expect(farewellIds).toHaveLength(2)
  const durableWorkflowId = durableIds.find(id => id.startsWith("workflow//"))
  expect(durableWorkflowId).toBeDefined()
  expect(second.server).toContain(durableWorkflowId)
})

it("gives a Schedule function the native Workflow IDs of the flow function on every build", { timeout: buildOutputTestTimeout * 3 }, async () => {
  const rootDir = join(await createWorkspaceTempDir("vitehub-workflow-schedule-ids-"), "app")
  await mkdir(join(rootDir, "server", "workflows"), { recursive: true })
  await mkdir(join(rootDir, "src"), { recursive: true })
  await linkNodeModules(resolvePlaygroundNodeModules(), join(rootDir, "node_modules"))
  await writeFile(join(rootDir, "package.json"), JSON.stringify({ name: "schedule-workflow-ids", private: true, type: "module" }))
  await writeFile(join(rootDir, "vite.config.ts"), [
    `import { defineConfig } from "vite"`,
    `import { hubSchedule } from "@vite-hub/schedule/vite"`,
    `import { hubWorkflow } from "@vite-hub/workflow/vite"`,
    "",
    `export default defineConfig({`,
    `  appType: "custom",`,
    `  build: { outDir: "dist/client", ssr: true, rolldownOptions: { input: "src/server.ts" } },`,
    `  resolve: { alias: { "@app": new URL("./src", import.meta.url).pathname } },`,
    `  plugins: [hubWorkflow({ driver: "vercel" }), hubSchedule()],`,
    `})`,
    "",
  ].join("\n"))
  await writeFile(join(rootDir, "src", "server.ts"), `export default { fetch: () => new Response("ok") }\n`)
  await writeFile(join(rootDir, "server", "workflows", "durable.ts"), `export async function greet(name: string) {\n  "use step"\n  return "hello " + name\n}\nexport async function durable(name: string) {\n  "use workflow"\n  return await greet(name)\n}\n`)
  await writeFile(join(rootDir, "server", "workflows", "welcome.ts"), `import { defineWorkflow } from "@vite-hub/workflow"\nimport { durable } from "./durable.ts"\n\nexport default defineWorkflow({ handler: async () => "inline", native: durable })\n`)
  await writeFile(join(rootDir, "src", "message.ts"), `export const message = "hello from a Vite alias"\n`)
  await writeFile(join(rootDir, "server", "workflows", "report.ts"), `import { message } from "@app/message"
export default { handler: async () => message }
`)
  await writeFile(join(rootDir, "src", "nightly.schedule.ts"), `import { defineSchedule } from "@vite-hub/schedule"\nimport { startWorkflow } from "@vite-hub/workflow"\n\nexport default defineSchedule({\n  cron: "0 3 * * *",\n  handler: async () => {\n    const [error] = await startWorkflow("report", "Ava")\n    if (error) throw error\n  },\n})\n`)

  const ids = (text: string) => [...new Set(text.match(/(?:workflow|step)\/\/\.\/[^"]+?\/\/(?:durable|greet)/g))].sort()
  const build = async () => {
    await execFileAsync(process.execPath, ["--input-type=module", "-e", `import { build } from ${JSON.stringify(import.meta.resolve("vite"))}; await build()`], {
      cwd: rootDir,
      env: { ...process.env, VITEHUB_HOST: "vercel" },
    })
    const functions = join(rootDir, ".vercel", "output", "functions")
    const manifest = await readFile(join(functions, ".well-known", "workflow", "v1", "manifest.json"), "utf8")
    const scheduleFile = join(functions, "api", "vitehub", "schedules", "vercel", "nightly.func", "index.mjs")
    const flowFile = join(functions, ".well-known", "workflow", "v1", "flow.func", "index.mjs")
    const schedule = await readFile(scheduleFile, "utf8")
    return { flowFile, flowIds: ids(manifest), manifest, schedule, scheduleFile, scheduleIds: ids(schedule) }
  }

  const first = await build()
  const second = await build()
  expect(first.flowIds).toHaveLength(2)
  expect(second.flowIds).toEqual(first.flowIds)
  const workflowId = first.flowIds.find(id => id.startsWith("workflow//"))
  const generatedId = `workflow//./.vitehub/workflow/vercel-native/${createHash("sha256").update("report").digest("hex")}//${getCloudflareWorkflowClassName("report")}Native`
  for (const { manifest, schedule, scheduleIds } of [first, second]) {
    expect(scheduleIds).toContain(workflowId)
    expect(first.flowIds).toEqual(expect.arrayContaining(scheduleIds))
    expect(manifest).toContain(generatedId)
    expect(schedule).not.toContain("schedule-generations")
  }
  vi.stubEnv("CRON_SECRET", "schedule-test-secret")
  vi.stubEnv("WORKFLOW_TARGET_WORLD", "local")
  vi.stubEnv("WORKFLOW_LOCAL_DATA_DIR", join(rootDir, "workflow-data"))
  const world = await createWorld()
  setWorld(world)
  try {
    const flow = await import(pathToFileURL(second.flowFile).href)
    world.registerHandler?.("__wkf_workflow_", flow.POST)
    await world.start?.()
    const { default: runSchedule } = await import(pathToFileURL(second.scheduleFile).href)
    const response = { statusCode: 0, end: vi.fn() }
    await runSchedule({ headers: { authorization: "Bearer schedule-test-secret" } }, response)
    expect(response.statusCode).toBe(204)
    const { data: [run] } = await world.runs.list({ resolveData: "none" })
    expect(run).toMatchObject({ workflowName: generatedId })
    await expect(getRun(run!.runId).returnValue).resolves.toBe("hello from a Vite alias")
  }
  finally {
    setWorld(undefined)
    await world.close?.()
    vi.unstubAllEnvs()
  }
})

it("restores prior owned native output when Email installation fails", { timeout: buildOutputTestTimeout }, async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-email-rollback-")
  const workflowDir = join(rootDir, "server", "workflows", "recap")
  const workflowRoot = join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow")
  const configFile = join(rootDir, ".vercel", "output", "config.json")
  const externalFile = join(workflowRoot, "v1", "flow.func", "index.mjs")
  const externalRoute = { src: "/.well-known/workflow/v1/flow", dest: "/.well-known/workflow/v1/flow" }
  await mkdir(workflowDir, { recursive: true })
  await mkdir(resolve(externalFile, ".."), { recursive: true })
  await writeFile(join(workflowDir, "01-collect.ts"), "export default async function collect(input) { return input }\n")
  await writeFile(externalFile, "prior owned flow\n")
  await writeViteHubWorkflowOwnership(workflowRoot, ["v1/flow.func/index.mjs"], [externalRoute])
  await writeFile(configFile, `${JSON.stringify({ routes: [externalRoute] })}\n`)

  await expect(generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist"),
    importBase: "@vite-hub/workflow",
    providerImportAliases: { "#vitehub/email/definition": join(rootDir, "missing-email-definition.mjs") },
    rootDir,
    workflow: { driver: "vercel" },
  })).rejects.toThrow()

  await expect(readFile(externalFile, "utf8")).resolves.toBe("prior owned flow\n")
  const routes = JSON.parse(await readFile(configFile, "utf8")).routes
  expect(routes).toContainEqual(externalRoute)
  expect(routes.filter((route: unknown) => JSON.stringify(route).includes("/.well-known/workflow/v1/"))).toEqual([externalRoute])
  const ownership = JSON.parse(await readFile(join(workflowRoot, ".vitehub-owned"), "utf8"))
  expect(ownership.files).toHaveProperty("v1/flow.func/index.mjs")
  expect(ownership.routes).toEqual([JSON.stringify(externalRoute)])
})

it("removes stale WDK functions and routes", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-clean-wdk-")
  const workflowRoot = join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow")
  const configFile = join(rootDir, ".vercel", "output", "config.json")
  await mkdir(workflowRoot, { recursive: true })
  await writeFile(join(workflowRoot, "stale.mjs"), "stale\n")
  const workflowRoute = { src: "/.well-known/workflow/v1/flow", dest: "/.well-known/workflow/v1/flow" }
  const userRoute = { src: "/user", dest: "/user" }
  await writeViteHubWorkflowOwnership(workflowRoot, ["stale.mjs"], [workflowRoute])
  await writeFile(configFile, `${JSON.stringify({ routes: [workflowRoute, userRoute] })}\n`)

  await cleanVercelNativeWorkflowOutput(rootDir)

  expect(existsSync(workflowRoot)).toBe(false)
  expect(JSON.parse(await readFile(configFile, "utf8")).routes).toEqual([{ src: "/user", dest: "/user" }])
})

it.each([
  ["preserves output written concurrently when rmdir reports ENOTEMPTY", "written-enotempty", true],
  ["preserves output written concurrently when rmdir reports EEXIST", "written-eexist", true],
  ["accepts output removed concurrently", "removed", false],
] as const)("%s while pruning empty native Workflow directories", async (_name, behavior, remains) => {
  const rootDir = await createWorkspaceTempDir(`vitehub-workflow-concurrent-${behavior}-`)
  const workflowRoot = join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow")
  await mkdir(workflowRoot, { recursive: true })
  await writeFile(join(workflowRoot, "stale.mjs"), "stale\n")
  await writeViteHubWorkflowOwnership(workflowRoot, ["stale.mjs"], [])
  emptyDirectoryRemoval.behavior = behavior

  await cleanVercelNativeWorkflowOutput(rootDir)

  expect(existsSync(workflowRoot)).toBe(remains)
  if (remains) {
    await expect(readFile(join(workflowRoot, "concurrent.mjs"), "utf8")).resolves.toBe("concurrent\n")
  }
})

it("preserves WDK output that replaced a prior ViteHub build", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-replaced-wdk-")
  const workflowRoot = join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow")
  const configFile = join(rootDir, ".vercel", "output", "config.json")
  const workflowRoute = { src: "/.well-known/workflow/v1/flow", dest: "/.well-known/workflow/v1/flow" }
  await mkdir(workflowRoot, { recursive: true })
  await writeFile(join(workflowRoot, "v1.mjs"), "vitehub\n")
  await writeFile(join(workflowRoot, "package.json"), "{}\n")
  await writeViteHubWorkflowOwnership(workflowRoot, ["v1.mjs", "package.json"], [workflowRoute])
  await writeFile(join(workflowRoot, "v1.mjs"), "external replacement\n")
  await writeFile(join(workflowRoot, "external.mjs"), "external\n")
  await writeFile(configFile, `${JSON.stringify({ routes: [workflowRoute] })}\n`)

  await cleanVercelNativeWorkflowOutput(rootDir)

  await expect(readFile(join(workflowRoot, "v1.mjs"), "utf8")).resolves.toBe("external replacement\n")
  await expect(readFile(join(workflowRoot, "package.json"), "utf8")).resolves.toBe("{}\n")
  await expect(readFile(join(workflowRoot, "external.mjs"), "utf8")).resolves.toBe("external\n")
  expect(JSON.parse(await readFile(configFile, "utf8")).routes).toEqual([workflowRoute])
  expect(existsSync(join(workflowRoot, ".vitehub-owned"))).toBe(false)
})

it("preserves the owned output unit when an external build removes one file", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-partial-wdk-")
  const workflowRoot = join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow")
  const configFile = join(rootDir, ".vercel", "output", "config.json")
  const workflowRoute = { src: "/.well-known/workflow/v1/flow", dest: "/.well-known/workflow/v1/flow" }
  await mkdir(workflowRoot, { recursive: true })
  await writeFile(join(workflowRoot, "flow.mjs"), "flow\n")
  await writeFile(join(workflowRoot, "package.json"), "{}\n")
  await writeViteHubWorkflowOwnership(workflowRoot, ["flow.mjs", "package.json"], [workflowRoute])
  await rm(join(workflowRoot, "flow.mjs"))
  await writeFile(configFile, `${JSON.stringify({ routes: [workflowRoute] })}\n`)

  await cleanVercelNativeWorkflowOutput(rootDir)

  await expect(readFile(join(workflowRoot, "package.json"), "utf8")).resolves.toBe("{}\n")
  expect(JSON.parse(await readFile(configFile, "utf8")).routes).toEqual([workflowRoute])
  expect(existsSync(join(workflowRoot, ".vitehub-owned"))).toBe(false)
})

it("retries route cleanup after an interrupted owned-output cleanup", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-retry-cleanup-")
  const workflowRoot = join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow")
  const configFile = join(rootDir, ".vercel", "output", "config.json")
  const workflowRoute = { src: "/.well-known/workflow/v1/flow", dest: "/.well-known/workflow/v1/flow" }
  await mkdir(workflowRoot, { recursive: true })
  await writeFile(join(workflowRoot, "v1.mjs"), "vitehub\n")
  await writeViteHubWorkflowOwnership(workflowRoot, ["v1.mjs"], [workflowRoute])
  await writeFile(configFile, "invalid json\n")

  await expect(cleanVercelNativeWorkflowOutput(rootDir)).rejects.toThrow()
  expect(existsSync(join(workflowRoot, "v1.mjs"))).toBe(false)
  expect(existsSync(join(workflowRoot, ".vitehub-owned"))).toBe(true)

  await writeFile(configFile, `${JSON.stringify({ routes: [workflowRoute] })}\n`)
  await cleanVercelNativeWorkflowOutput(rootDir)

  expect(existsSync(workflowRoot)).toBe(false)
  expect(JSON.parse(await readFile(configFile, "utf8")).routes).toEqual([])
})

it("preserves Workflow DevKit output not owned by ViteHub", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-unowned-wdk-")
  const workflowRoot = join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow")
  const configFile = join(rootDir, ".vercel", "output", "config.json")
  const externalRoute = { src: "/.well-known/workflow/v1/flow", dest: "/.well-known/workflow/v1/flow" }
  await mkdir(workflowRoot, { recursive: true })
  await writeFile(join(workflowRoot, "external.mjs"), "external\n")
  await writeFile(configFile, `${JSON.stringify({ routes: [externalRoute] })}\n`)

  await cleanVercelNativeWorkflowOutput(rootDir)

  await expect(readFile(join(workflowRoot, "external.mjs"), "utf8")).resolves.toBe("external\n")
  expect(JSON.parse(await readFile(configFile, "utf8")).routes).toContainEqual(externalRoute)
})

it("rejects native generation that would replace unowned canonical WDK output", { timeout: buildOutputTestTimeout }, async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-generate-with-unowned-wdk-")
  const workflowDir = join(rootDir, "server", "workflows", "recap")
  const workflowRoot = join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow")
  const configFile = join(rootDir, ".vercel", "output", "config.json")
  const externalRoute = { src: "/.well-known/workflow/v1/external", dest: "/.well-known/workflow/v1/external" }
  const canonicalRoute = { src: "/.well-known/workflow/v1/webhook/(?<token>.*)", dest: "/.well-known/workflow/v1/webhook/[token]" }
  const canonicalFlow = join(workflowRoot, "v1", "webhook", "[token].func", "index.mjs")
  await mkdir(workflowDir, { recursive: true })
  await mkdir(workflowRoot, { recursive: true })
  await mkdir(resolve(canonicalFlow, ".."), { recursive: true })
  await writeFile(join(workflowDir, "01-collect.ts"), "export default async function collect(input) { return input }\n")
  await writeFile(join(workflowRoot, "external.mjs"), "previous ViteHub output\n")
  await writeViteHubWorkflowOwnership(workflowRoot, ["external.mjs"], [])
  await writeFile(join(workflowRoot, "external.mjs"), "external\n")
  await writeFile(canonicalFlow, "external canonical flow\n")
  await mkdir(resolve(configFile, ".."), { recursive: true })
  await writeFile(configFile, `${JSON.stringify({ routes: [externalRoute, canonicalRoute] })}\n`)

  await expect(generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist"),
    importBase: "@vite-hub/workflow",
    rootDir,
    workflow: { driver: "vercel" },
  })).rejects.toThrow(/conflicts with existing unowned Workflow DevKit functions/)

  await expect(readFile(join(workflowRoot, "external.mjs"), "utf8")).resolves.toBe("external\n")
  await expect(readFile(canonicalFlow, "utf8")).resolves.toBe("external canonical flow\n")
  expect(JSON.parse(await readFile(configFile, "utf8")).routes).toEqual([externalRoute, canonicalRoute])
})

it("removes stale WDK output when the Vercel provider is disabled", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-disable-vercel-")
  const workflowRoot = join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow")
  const configFile = join(rootDir, ".vercel", "output", "config.json")
  await mkdir(workflowRoot, { recursive: true })
  await writeFile(join(workflowRoot, "stale.mjs"), "stale\n")
  const workflowRoute = { src: "/.well-known/workflow/v1/flow", dest: "/.well-known/workflow/v1/flow" }
  const userRoute = { src: "/user", dest: "/user" }
  await writeViteHubWorkflowOwnership(workflowRoot, ["stale.mjs"], [workflowRoute])
  await writeFile(configFile, `${JSON.stringify({ routes: [workflowRoute, userRoute] })}\n`)

  await generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist"),
    rootDir,
    workflow: { driver: "openworkflow", sqlite: { path: ":memory:" } },
  })

  expect(existsSync(workflowRoot)).toBe(false)
  expect(JSON.parse(await readFile(configFile, "utf8")).routes).toEqual([{ src: "/user", dest: "/user" }])
})

it("removes only a prior Workflow-owned Vercel function when the active host changes", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-host-transition-")

  await generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist"),
    hosting: "vercel",
    rootDir,
    workflow: {},
  })
  const functionsRoot = join(rootDir, ".vercel", "output", "functions")
  const workflowFunction = join(functionsRoot, "__server.func")
  expect(existsSync(workflowFunction)).toBe(true)

  const externalFunction = join(functionsRoot, "external.func")
  const configFile = join(rootDir, ".vercel", "output", "config.json")
  const userRoute = { dest: "/user", src: "/user" }
  await mkdir(externalFunction, { recursive: true })
  await writeFile(join(externalFunction, "index.mjs"), "export default { external: true }\n")
  const config = JSON.parse(await readFile(configFile, "utf8"))
  await writeFile(configFile, `${JSON.stringify({ ...config, framework: { slug: "nuxt" }, routes: [...config.routes, userRoute] })}\n`)

  await generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist"),
    hosting: "cloudflare-module",
    rootDir,
    workflow: {},
  })

  expect(existsSync(workflowFunction)).toBe(false)
  await expect(readFile(join(externalFunction, "index.mjs"), "utf8")).resolves.toBe("export default { external: true }\n")
  await expect(readFile(configFile, "utf8").then(JSON.parse)).resolves.toEqual({
    framework: { slug: "nuxt" },
    routes: [userRoute],
    version: 3,
  })
})

it("writes no Vercel function for OpenWorkflow on a Node host", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-node-host-")
  const workflowFunction = join(rootDir, ".vercel", "output", "functions", "__server.func")

  await generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), hosting: "vercel", rootDir, workflow: {} })
  expect(existsSync(workflowFunction)).toBe(true)

  await generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), hosting: "node-server", rootDir, workflow: {} })

  expect(existsSync(workflowFunction)).toBe(false)
  expect(existsSync(join(rootDir, ".vercel", "output", "config.json"))).toBe(false)
})

it("rolls back partial Vercel output when the server bundle fails", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-vercel-error-")
  const workflowDir = join(rootDir, "server", "workflows")
  await mkdir(workflowDir, { recursive: true })
  await writeFile(join(workflowDir, "broken.workflow.ts"), `import "./missing.js"\nexport default async function broken() {}\n`)

  await expect(generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist"),
    hosting: "vercel",
    rootDir,
    transformRegistry: () => "export default { broken: ",
    workflow: {},
  })).rejects.toThrow()

  expect(existsSync(join(rootDir, ".vercel", "output", "functions", "__server.func"))).toBe(false)
  expect(existsSync(join(rootDir, ".vercel", "output", "config.json"))).toBe(false)

  await rm(join(workflowDir, "broken.workflow.ts"))
  await generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), hosting: "cloudflare-module", rootDir, workflow: {} })
  expect(existsSync(join(rootDir, ".vercel", "output", "config.json"))).toBe(false)
})

it("removes root Vercel output before writing an isolated Workflow function in the same root", { timeout: buildOutputTestTimeout }, async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-root-to-isolated-")
  const configFile = join(rootDir, ".vercel", "output", "config.json")

  await generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), hosting: "vercel", rootDir, workflow: {} })
  await generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist"),
    hosting: "vercel",
    rootDir,
    serverFunctionName: "__workflow.func",
    workflow: {},
  })

  expect(existsSync(join(rootDir, ".vercel", "output", "functions", "__server.func"))).toBe(false)
  expect(existsSync(join(rootDir, ".vercel", "output", "functions", "__workflow.func"))).toBe(true)
  expect(existsSync(configFile)).toBe(false)
})

it("preserves a Vercel function with a truncated ownership marker", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-truncated-ownership-")
  const functionRoot = join(rootDir, ".vercel", "output", "functions", "__server.func")
  const stateFile = join(rootDir, ".vitehub", "workflow", "vercel-output.json")

  await generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), hosting: "vercel", rootDir, workflow: {} })
  await writeFile(join(functionRoot, ".vitehub-workflow-output.json"), "{\"digest\":")
  await writeFile(stateFile, "{\"serverFunctionName\":")
  await generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), hosting: "cloudflare-module", rootDir, workflow: {} })

  expect(existsSync(functionRoot)).toBe(true)
  expect(existsSync(join(rootDir, ".vercel", "output", "config.json"))).toBe(true)
  expect(existsSync(stateFile)).toBe(false)
})

it("preserves Vercel ownership when its root config is truncated", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-truncated-vercel-config-")
  const functionRoot = join(rootDir, ".vercel", "output", "functions", "__server.func")
  const configFile = join(rootDir, ".vercel", "output", "config.json")
  const stateFile = join(rootDir, ".vitehub", "workflow", "vercel-output.json")

  await generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), hosting: "vercel", rootDir, workflow: {} })
  await writeFile(configFile, "{\"routes\":")

  await expect(generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist"),
    hosting: "cloudflare-module",
    rootDir,
    workflow: {},
  })).rejects.toThrow()

  expect(existsSync(functionRoot)).toBe(true)
  expect(existsSync(stateFile)).toBe(true)
})

it("rolls back marker-owned output after an atomic state write fails", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-state-write-error-")
  const stateFile = join(rootDir, ".vitehub", "workflow", "vercel-output.json")
  const serverFunctionName = "__custom-workflow.func"
  const functionRoot = join(rootDir, ".vercel", "output", "functions", serverFunctionName)
  await mkdir(stateFile, { recursive: true })

  await expect(generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist"),
    hosting: "vercel",
    rootDir,
    serverFunctionName,
    workflow: {},
  })).rejects.toThrow()
  expect(existsSync(functionRoot)).toBe(false)

  await rm(stateFile, { recursive: true })
  await generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), hosting: "cloudflare-module", rootDir, workflow: {} })
  expect(existsSync(functionRoot)).toBe(false)
})

it("preserves the active Vercel function after ownership state bookkeeping fails", { timeout: buildOutputTestTimeout }, async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-active-state-error-")
  const functionRoot = join(rootDir, ".vercel", "output", "functions", "__server.func")
  const functionFile = join(functionRoot, "index.mjs")
  const markerFile = join(functionRoot, ".vitehub-workflow-output.json")
  const stateFile = join(rootDir, ".vitehub", "workflow", "vercel-output.json")

  await generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), hosting: "vercel", rootDir, workflow: {} })
  await rm(stateFile)
  await mkdir(stateFile)

  await expect(generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist"),
    hosting: "vercel",
    rootDir,
    workflow: {},
  })).rejects.toThrow()

  const functionContents = await readFile(functionFile)
  const ownership: unknown = JSON.parse(await readFile(markerFile, "utf8"))
  if (!isRuntimeRecord(ownership) || typeof ownership.digest !== "string") throw new TypeError("Expected a Workflow ownership digest.")
  expect(ownership.digest).toBe(createHash("sha256").update(functionContents).digest("hex"))
  expect(existsSync(join(rootDir, ".vercel", "output", "config.json"))).toBe(true)
})

it("preserves the previous Vercel function when replacement ownership fails", { timeout: buildOutputTestTimeout }, async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-replacement-state-error-")
  const previousFunctionRoot = join(rootDir, ".vercel", "output", "functions", "__server.func")
  const replacementFunctionRoot = join(rootDir, ".vercel", "output", "functions", "__workflow.func")
  const stateFile = join(rootDir, ".vitehub", "workflow", "vercel-output.json")

  await generateWorkflowProviderOutputs({ clientOutDir: join(rootDir, "dist"), hosting: "vercel", rootDir, workflow: {} })
  await rm(stateFile)
  await mkdir(stateFile)

  await expect(generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist"),
    hosting: "vercel",
    rootDir,
    serverFunctionName: "__workflow.func",
    workflow: {},
  })).rejects.toThrow()

  expect(existsSync(previousFunctionRoot)).toBe(true)
  expect(existsSync(replacementFunctionRoot)).toBe(false)
})

it("discovers and removes a prior custom-named Workflow Vercel function", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-custom-function-transition-")
  const customFunction = "__custom-workflow.func"

  await generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist"),
    hosting: "vercel",
    rootDir,
    serverFunctionName: customFunction,
    workflow: {},
  })
  const functionRoot = join(rootDir, ".vercel", "output", "functions", customFunction)
  expect(existsSync(functionRoot)).toBe(true)

  await generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist"),
    hosting: "cloudflare-module",
    rootDir,
    workflow: {},
  })

  expect(existsSync(functionRoot)).toBe(false)
})

it("preserves a custom-named Vercel function after ownership changes", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-custom-function-replaced-")
  const customFunction = "__custom-workflow.func"

  await generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist"),
    hosting: "vercel",
    rootDir,
    serverFunctionName: customFunction,
    workflow: {},
  })
  const functionFile = join(rootDir, ".vercel", "output", "functions", customFunction, "index.mjs")
  await writeFile(functionFile, "export default { external: true }\n")

  await generateWorkflowProviderOutputs({
    clientOutDir: join(rootDir, "dist"),
    hosting: "cloudflare-module",
    rootDir,
    workflow: {},
  })

  await expect(readFile(functionFile, "utf8")).resolves.toBe("export default { external: true }\n")
  expect(existsSync(join(rootDir, ".vitehub", "workflow", "vercel-output.json"))).toBe(false)
})

it("serializes native Vercel generation with disabled-provider cleanup", async () => {
  const rootDir = await createWorkspaceTempDir("vitehub-workflow-concurrent-cleanup-")
  const workflowDir = join(rootDir, "server", "workflows", "recap")
  await mkdir(workflowDir, { recursive: true })
  await writeFile(join(workflowDir, "01-collect.ts"), "export default async function collect(input) { return input }\n")

  await Promise.all([
    generateWorkflowProviderOutputs({
      clientOutDir: join(rootDir, "dist"),
      importBase: "@vite-hub/workflow",
      rootDir,
      workflow: { driver: "vercel" },
    }),
    generateWorkflowProviderOutputs({
      clientOutDir: join(rootDir, "dist"),
      rootDir,
      workflow: { driver: "openworkflow", sqlite: { path: ":memory:" } },
    }),
  ])

  const workflowRoot = join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow")
  const configFile = join(rootDir, ".vercel", "output", "config.json")
  expect(existsSync(workflowRoot)).toBe(false)
  expect(existsSync(configFile)).toBe(false)
}, buildOutputTestTimeout)

function resolvePlaygroundNodeModules() {
  const nodeModules = join(playgroundDir, "node_modules")
  return existsSync(nodeModules) ? nodeModules : resolve(playgroundDir, "../../node_modules")
}

async function createWorkspaceTempDir(prefix: string) {
  const baseDir = join(playgroundDir, ".vitest-tmp")
  const workspacePackagesDir = resolve(playgroundDir, "../../packages")
  await mkdir(baseDir, { recursive: true })
  if (!existsSync(join(baseDir, "packages"))) {
    await symlink(workspacePackagesDir, join(baseDir, "packages"), "dir")
  }
  const rootDir = await mkdtemp(join(baseDir, prefix))
  tempDirs.push(rootDir)
  await writeFile(join(rootDir, "pnpm-workspace.yaml"), "packages: []\n")
  return rootDir
}

async function linkNodeModules(sourceDir: string, targetDir: string) {
  await mkdir(targetDir, { recursive: true })
  for (const entry of await readdir(sourceDir, { withFileTypes: true })) {
    if (tempNodeModuleBuildDirs.has(entry.name)) {
      continue
    }
    const source = join(sourceDir, entry.name)
    const target = join(targetDir, entry.name)
    if (entry.isDirectory() && entry.name.startsWith("@")) {
      await mkdir(target, { recursive: true })
      for (const scopedEntry of await readdir(source, { withFileTypes: true })) {
        await linkNodeModuleEntry(join(source, scopedEntry.name), join(target, scopedEntry.name))
      }
      continue
    }
    await linkNodeModuleEntry(source, target)
  }
}

async function linkNodeModuleEntry(source: string, target: string) {
  const resolved = await realpath(source)
  const info = await stat(resolved)
  await symlink(resolved, target, info.isDirectory() ? "dir" : "file")
}

async function createPlaygroundCopy(prefix: string) {
  const workspaceDir = await createWorkspaceTempDir(prefix)
  const rootDir = join(workspaceDir, "vite")
  const nodeModules = resolvePlaygroundNodeModules()

  await mkdir(rootDir, { recursive: true })
  await cp(resolve(playgroundDir, "../_shared"), join(workspaceDir, "_shared"), { recursive: true })
  await cp(join(playgroundDir, "build"), join(rootDir, "build"), { recursive: true })
  await cp(join(playgroundDir, "package.json"), join(rootDir, "package.json"))
  await cp(join(playgroundDir, "vite.config.ts"), join(rootDir, "vite.config.ts"))
  await cp(join(playgroundDir, "src"), join(rootDir, "src"), { recursive: true })
  await cp(join(playgroundDir, "server"), join(rootDir, "server"), { recursive: true })
  await linkNodeModules(nodeModules, join(rootDir, "node_modules"))

  return rootDir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
}, buildOutputTestTimeout)

async function listOutputEntries(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return []
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  return entries.map(entry => relative(dir, join(entry.parentPath, entry.name)))
}

describe("Vite workflow provider outputs", () => {
  beforeAll(async () => {
    await execFileAsync(vp, ["run", "--cache", "-t", "vite-hub#build"], { cwd: resolve(playgroundDir, "../.."), maxBuffer: 16 * 1024 * 1024 })
  }, 240_000)

  it("copies only the files the Workflow runtime needs into deployment outputs", async () => {
    const rootDir = await createPlaygroundCopy("vitehub-workflow-output-files-")
    const workspaceDir = dirname(rootDir)
    const agentDir = join(rootDir, "server", "agents", "reviewer")
    await mkdir(join(agentDir, "workspace"), { recursive: true })
    await mkdir(join(rootDir, "notes"), { recursive: true })
    await writeFile(join(agentDir, "agent.ts"), `import { agentWorkflow, defineAgent } from "@vite-hub/agent"\nexport default defineAgent({ runtime: agentWorkflow() })\n`)
    await writeFile(join(rootDir, "server", "agents", "docs-reader.ts"), [
      `import { agentWorkflow, defineAgent } from "@vite-hub/agent"`,
      `import { glob } from "@vite-hub/source"`,
      `export default defineAgent({ runtime: agentWorkflow(), workspace: { sources: { docs: glob({ cwd: "docs", include: "**/*.md" }) } } })`,
      "",
    ].join("\n"))
    await mkdir(join(rootDir, "docs"), { recursive: true })
    await writeFile(join(rootDir, "docs", "guide.md"), "Deployed guide.\n")
    await writeFile(join(rootDir, "docs", "draft.txt"), "not a Source file\n")
    await writeFile(join(agentDir, "workspace", "context.md"), "Deployed workspace context.\n")
    await writeFile(join(agentDir, "workspace", ".env"), "WORKSPACE_SECRET=fake-test-value\n")
    for (const dir of [rootDir, workspaceDir]) {
      await writeFile(join(dir, ".env"), "APP_SECRET=fake-test-value\n")
      await writeFile(join(dir, ".env.local"), "VERCEL_OIDC_TOKEN=fake-test-value\n")
    }
    await writeFile(join(rootDir, "notes", "private.txt"), "not part of the app\n")
    await writeFile(join(rootDir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n")

    await execFileAsync(vp, ["build"], {
      cwd: rootDir,
      env: { ...process.env, VITEHUB_VITE_MODE: "workflow" },
    })

    const outputs = [join(rootDir, ".vercel", "output", "functions"), createDefaultCloudflareOutputRoot(rootDir)]
    const entries = (await Promise.all(outputs.map(listOutputEntries))).flat()
    expect(entries.some(entry => entry.includes(join(".vitehub", "workflow", "sources")))).toBe(true)
    expect(entries.filter(entry => basename(entry).startsWith(".env"))).toEqual([])
    expect(entries.filter(entry => /(?:^|[\\/])(?:notes|node_modules|pnpm-lock\.yaml|\.vercel|\.vitest-tmp)(?:[\\/]|$)/.test(entry.split(join(".vitehub", "workflow", "sources"))[1] ?? ""))).toEqual([])
    for (const output of [join(rootDir, ".vercel", "output", "functions", "__server.func"), createDefaultCloudflareOutputRoot(rootDir)]) {
      const sources = join(output, ".vitehub", "workflow", "sources")
      const contexts = (await listOutputEntries(sources)).filter(entry => entry.endsWith(join("reviewer", "workspace", "context.md")))
      expect(contexts).toHaveLength(1)
      await expect(readFile(join(sources, contexts[0]!), "utf8")).resolves.toBe("Deployed workspace context.\n")
      const docs = (await listOutputEntries(sources)).filter(entry => entry.includes(join("agent-sources", "server", "agents", "docs-reader")))
      expect(docs.filter(entry => entry.endsWith(join("docs", "guide.md")))).toHaveLength(1)
      expect(docs.filter(entry => entry.endsWith("draft.txt"))).toEqual([])
    }
  }, buildOutputTestTimeout * 2)

  it("builds the playground and emits cloudflare and vercel workflow outputs", async () => {
    const rootDir = await createPlaygroundCopy("vitehub-workflow-vite-playground-")
    const agentDir = join(rootDir, "server", "agents", "nuxt")
    const boxedAgentDir = join(rootDir, "server", "agents", "boxed")
    const inlineAgentDir = join(rootDir, "server", "agents", "inline")
    const optionalDevtoolsFixture = join(rootDir, "node_modules", "optional-vite-devtools-fixture")
    const flatAgent = join(rootDir, "server", "agents", "flat.ts")
    await mkdir(agentDir, { recursive: true })
    await mkdir(boxedAgentDir, { recursive: true })
    await mkdir(join(agentDir, "workspace"), { recursive: true })
    await mkdir(join(agentDir, "skills", "review"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "skills", "shared"), { recursive: true })
    await mkdir(join(rootDir, "server", "agents", "workspace"), { recursive: true })
    await mkdir(inlineAgentDir, { recursive: true })
    await mkdir(optionalDevtoolsFixture, { recursive: true })
    await writeFile(join(optionalDevtoolsFixture, "package.json"), JSON.stringify({ main: "index.js", name: "optional-vite-devtools-fixture", type: "module" }))
    await writeFile(join(optionalDevtoolsFixture, "index.js"), `export const optionalDevtools = import("@vitejs/devtools-vite")\n`)
    await writeFile(join(agentDir, "repository-host-context.md"), "Repository host context loaded through Vite raw semantics.\n")
    await writeFile(join(agentDir, "workspace", "context.md"), "Deployed workspace context.\n")
    await writeFile(join(agentDir, "review.template.md"), "Review {{ data.repository }} through a bundled Markdown template.\n")
    await writeFile(join(agentDir, "agent.ts"), [
      `import { defineAgent } from "@vite-hub/agent"`,
      `import repositoryHostContext from "./repository-host-context.md?raw"`,
      `import renderReview from "./review.template.md"`,
      `import { optionalDevtools } from "optional-vite-devtools-fixture"`,
      "",
      "export default defineAgent({",
      "  workspace: {},",
      `  run: async () => [repositoryHostContext, await renderReview({ repository: "ViteHub" }), optionalDevtools].join("\\n"),`,
      "})",
      "",
    ].join("\n"))
    await writeFile(join(agentDir, "instructions.md"), "Keep answers concise.\n@./shared.md\n`@./inline-example.md`\n```md\n@./fenced-example.md\n```\n    @./indented-example.md\n")
    await writeFile(join(agentDir, "shared.md"), "Use shared policy.\n")
    await writeFile(join(agentDir, "skills", "review", "SKILL.md"), "# Review skill\n")
    await writeFile(join(boxedAgentDir, "agent.ts"), [
      `import { defineAgent } from "@vite-hub/agent"`,
      "",
      "export default defineAgent({",
      `  driver: { run: () => "fixture" },`,
      "})",
      "",
    ].join("\n"))
    await writeFile(join(rootDir, "server", "agents", "skills", "shared", "SKILL.md"), "# Shared directory must not leak\n")
    await writeFile(flatAgent, `export default defineAgent({ workspace: {}, run: () => "flat agent" })\n`)
    await writeFile(join(rootDir, "server", "agents", "instructions.md"), "Use flat Agent instructions.\n")
    await writeFile(join(inlineAgentDir, "agent.ts"), [
      `import { defineAgent } from "@vite-hub/agent"`,
      "",
      "export default defineAgent({",
      `  runtime: false,`,
      `  run: () => "inline agent",`,
      "})",
      "",
    ].join("\n"))

    await execFileAsync(vp, ["build"], {
      cwd: rootDir,
      env: { ...process.env, VITEHUB_VITE_MODE: "workflow" },
    })

    const cloudflareWorker = join(rootDir, "dist", "vite", "index.js")
    const cloudflareWorkerBundle = join(rootDir, "dist", "vite", "worker.mjs")
    const cloudflareConfig = join(rootDir, "dist", "vite", "wrangler.json")
    const vercelConfig = join(rootDir, ".vercel", "output", "config.json")
    const vercelServer = join(rootDir, ".vercel", "output", "functions", "__server.func", "index.mjs")
    const wrangler = JSON.parse(await readFile(cloudflareConfig, "utf8"))
    const className = getCloudflareWorkflowClassName("welcome")
    const agentClassName = getCloudflareWorkflowClassName("nuxt")
    const agentRecoveryName = "vitehub-agent-invocation-recovery-nuxt"
    const agentRecoveryClassName = getCloudflareWorkflowClassName(agentRecoveryName)
    const boxedAgentClassName = getCloudflareWorkflowClassName("boxed")
    const cliDevAgentClassName = getCloudflareWorkflowClassName("cli-dev")
    const flatAgentClassName = getCloudflareWorkflowClassName("flat")

    expect(existsSync(cloudflareWorker)).toBe(true)
    expect(existsSync(cloudflareWorkerBundle)).toBe(true)
    expect(wrangler.workflows).toContainEqual({
      binding: "WORKFLOW_77656C636F6D65",
      class_name: className,
      name: "workflow--77656c636f6d65",
    })
    expect(wrangler.workflows).toContainEqual({
      binding: getCloudflareWorkflowBindingName("boxed"),
      class_name: boxedAgentClassName,
      name: getCloudflareWorkflowName("boxed"),
    })
    expect(wrangler.workflows).toContainEqual({
      binding: getCloudflareWorkflowBindingName("nuxt"),
      class_name: agentClassName,
      name: getCloudflareWorkflowName("nuxt"),
    })
    expect(wrangler.workflows).toContainEqual({
      binding: getCloudflareWorkflowBindingName(agentRecoveryName),
      class_name: agentRecoveryClassName,
      name: getCloudflareWorkflowName(agentRecoveryName),
    })
    expect(wrangler.workflows).toContainEqual({
      binding: getCloudflareWorkflowBindingName("cli-dev"),
      class_name: cliDevAgentClassName,
      name: getCloudflareWorkflowName("cli-dev"),
    })
    expect(wrangler.workflows).toContainEqual({
      binding: getCloudflareWorkflowBindingName("flat"),
      class_name: flatAgentClassName,
      name: getCloudflareWorkflowName("flat"),
    })
    expect(wrangler.workflows).toHaveLength(9)
    const cloudflareWorkerContents = await readFile(cloudflareWorker, "utf8")
    expect(cloudflareWorkerContents).toContain("waitUntil as viteHubWaitUntil")
    expect(cloudflareWorkerContents).toContain(`export class ${className} extends WorkflowEntrypoint`)
    expect(cloudflareWorkerContents).toContain(`export class ${agentClassName} extends WorkflowEntrypoint`)
    expect(cloudflareWorkerContents).toContain(`export class ${agentRecoveryClassName} extends WorkflowEntrypoint`)
    expect(cloudflareWorkerContents).toContain(`export class ${boxedAgentClassName} extends WorkflowEntrypoint`)
    expect(cloudflareWorkerContents).toContain(`export class ${cliDevAgentClassName} extends WorkflowEntrypoint`)
    expect(cloudflareWorkerContents).toContain(`export class ${flatAgentClassName} extends WorkflowEntrypoint`)
    expect(cloudflareWorkerContents).toContain('runViteHubWorkflowDefinition("welcome"')
    expect(cloudflareWorkerContents).toContain('runViteHubWorkflowDefinition("nuxt"')
    expect(cloudflareWorkerContents).toContain(`runViteHubWorkflowDefinition(${JSON.stringify(agentRecoveryName)}`)
    expect(cloudflareWorkerContents).not.toContain('runViteHubWorkflowDefinition("inline"')
    const cloudflareWorkerBundleContents = await readFile(cloudflareWorkerBundle, "utf8")
    expect(cloudflareWorkerBundleContents).toContain("runViteHubWorkflowDefinition")
    expect(cloudflareWorkerBundleContents).toContain("/api/workflows/welcome")
    expect(cloudflareWorkerBundleContents).not.toContain("/api/queues/welcome")
    expect(cloudflareWorkerBundleContents).toContain("NonRetryableError")
    expect(cloudflareWorkerBundleContents).toContain("cloudflare:workflows")
    expect(cloudflareWorkerBundleContents).toContain("Repository host context loaded through Vite raw semantics.")
    expect(cloudflareWorkerBundleContents).toContain("bundled Markdown template")
    expect(cloudflareWorkerBundleContents).toContain("./.vitehub/workflow/sources/")
    expect(cloudflareWorkerBundleContents).not.toMatch(/\b(?:from\s*|import\s*\(\s*)["']@vite-hub\/workspace(?:\/[^"']*)?["']/)
    const registry = await readFile(join(rootDir, ".vitehub", "workflow", "registry-runtime.mjs"), "utf8")
    expect(registry).toContain("runAgentWorkflowDefinition")
    expect(registry).toContain("rootStep: false")
    expect(registry).toContain('agentIdentity: context.payload?.agentIdentity || { name: "nuxt" }')
    expect(registry).toContain(`[${JSON.stringify(agentRecoveryName)}]: Object.assign(async () => {`)
    expect(registry).toContain("{ internalAgentInvocationRecovery: true })")
    expect(registry).toContain("workspaceAgentWithSourceRoot")
    expect(registry).toContain("agentWithColocatedSkills")
    expect(registry).toContain('agentWithColocatedInstructions("default" in loaded ? loaded.default : loaded, "Use flat Agent instructions.\\n")')
    expect(registry).toContain("workspaceAgentWithSourceRoot(agentWithColocatedSkills(agentWithColocatedInstructions(")
    expect(registry).toContain("__vitehubAgentSkill:.agents/skills/review/SKILL.md")
    expect(registry).toContain("/.vitehub/workflow/sources/")
    expect(registry).toContain("/server/agents/nuxt/workspace")
    expect(registry).not.toContain(JSON.stringify(join(agentDir, "workspace")))
    expect(registry).toContain("Keep answers concise")
    expect(registry).not.toContain("Use shared policy")
    expect(registry).toContain("Use flat Agent instructions.")
    expect(registry).toContain("/server/agents/workspace")
    expect(registry).not.toContain(JSON.stringify(join(rootDir, "server", "agents", "workspace")))
    expect(registry).toContain("@./shared.md")
    expect(registry).toContain("@./inline-example.md")
    expect(registry).toContain("@./fenced-example.md")
    expect(registry).toContain("@./indented-example.md")
    expect(registry).not.toContain("Shared directory must not leak")
    expect(await readFile(vercelConfig, "utf8")).toContain("\"/__server\"")
    expect(existsSync(vercelServer)).toBe(true)
    const vercelServerContents = await readFile(vercelServer, "utf8")
    expect(vercelServerContents).toContain("./.vitehub/workflow/sources/")
    const cloudflareWorkspacePath = cloudflareWorkerBundleContents.match(/\.\/\.vitehub\/workflow\/sources\/[^"'\\\n]+\/server\/agents\/nuxt\/workspace/)?.[0]
    const vercelWorkspacePath = vercelServerContents.match(/\.\/\.vitehub\/workflow\/sources\/[^"'\\\n]+\/server\/agents\/nuxt\/workspace/)?.[0]
    expect(cloudflareWorkspacePath).toBeDefined()
    expect(vercelWorkspacePath).toBeDefined()
    await expect(readFile(resolve(dirname(cloudflareWorkerBundle), cloudflareWorkspacePath!, "context.md"), "utf8"))
      .resolves.toBe("Deployed workspace context.\n")
    await expect(readFile(resolve(dirname(vercelServer), vercelWorkspacePath!, "context.md"), "utf8"))
      .resolves.toBe("Deployed workspace context.\n")
    expect(await readFile(vercelServer, "utf8")).toContain("Repository host context loaded through Vite raw semantics.")
    expect(await readFile(vercelServer, "utf8")).toContain("bundled Markdown template")
  }, buildOutputTestTimeout)

  it("does not emit Cloudflare workflow artifacts for Vercel provider overrides", async () => {
    const rootDir = await createPlaygroundCopy("vitehub-workflow-vercel-override-")
    await rm(join(rootDir, "server", "agents"), { recursive: true, force: true })
    const viteConfig = join(rootDir, "vite.config.ts")
    await writeFile(viteConfig, (await readFile(viteConfig, "utf8"))
      .replace("const baseConfig = {", `const baseConfig = {\n    resolve: { alias: { "@": resolve(import.meta.dirname, ".") } },`)
      .replace(`      plugins: [${playgroundWorkflowPlugin()}],`, `      plugins: [{ name: "email-definition-alias", config: () => ({ resolve: { alias: { "#vitehub/email/definition": resolve(import.meta.dirname, "server/email.ts") } } }) }, ${playgroundWorkflowPlugin()}, { name: "nitro:main", config() {} }],`)
      .replaceAll(playgroundWorkflowPlugin(), playgroundWorkflowPlugin('{ driver: "vercel" }')))
    const generatedWorkflowDir = join(rootDir, "server", "workflows", "monthly-recap")
    await mkdir(generatedWorkflowDir, { recursive: true })
    await writeFile(join(rootDir, "server", "email.ts"), [
      'export const outboxRuntimeId = "disabled"',
      'export const emailPreview = undefined',
      'export const renderEmailTemplate = undefined',
      'export default { driver: () => ({ send: async () => ({}) }) }',
    ].join("\n"))
    await writeFile(join(generatedWorkflowDir, "01-collect.ts"), "export default async function collect(input) { return { ...input, collected: true } }\n")
    await writeFile(join(generatedWorkflowDir, "02-send.ts"), "import { email } from '@vite-hub/email'\nexport default async function send(input) { await email.send(input); return input }\n")
    await writeFile(join(rootDir, "server", "workflows", "durable.ts"), [
      `export async function durable() {`,
      `  "use workflow"`,
      `  return "durable"`,
      `}`,
    ].join("\n"))
    await writeFile(join(rootDir, "server", "workflows", "native.ts"), [
      `import { defineWorkflow } from "@vite-hub/workflow"`,
      `import { durable } from "@/server/workflows/durable.js"`,
      `export default defineWorkflow({ handler: async () => "inline", native: durable })`,
    ].join("\n"))

    const buildVercel = async () => await execFileAsync(process.execPath, ["--input-type=module", "-e", `import { build } from ${JSON.stringify(import.meta.resolve("vite"))}; await build()`], {
      cwd: rootDir,
      env: { ...process.env, VITEHUB_HOST: "vercel", VITEHUB_VITE_MODE: "workflow" },
    })
    await buildVercel()

    expect(existsSync(join(rootDir, "dist", "vite"))).toBe(false)
    expect(existsSync(join(rootDir, ".vercel", "output", "config.json"))).toBe(true)
    const nativeFileName = (name: string) => `${createHash("sha256").update(name).digest("hex")}.mjs`
    await expect(readdir(join(rootDir, ".vitehub", "workflow", "vercel-native")).then(files => files.sort()))
      .resolves.toEqual([nativeFileName("monthly-recap"), nativeFileName("welcome")].sort())
    const generatedNativeFile = join(rootDir, ".vitehub", "workflow", "vercel-native", nativeFileName("monthly-recap"))
    const generatedNative = await readFile(generatedNativeFile, "utf8")
    expect(generatedNative).toContain('"use workflow"')
    expect(generatedNative).toContain('"use step"')
    expect(generatedNative).not.toContain("vitehub.email.definition")
    const registry = await readFile(join(rootDir, ".vitehub", "workflow", "registry-runtime.mjs"), "utf8")
    const nativeExport = `${getCloudflareWorkflowClassName("monthly-recap")}Native`
    expect(registry).toContain(nativeExport)
    expect(registry).toContain(`workflow//./.vitehub/workflow/vercel-native/${basename(nativeFileName("monthly-recap"), ".mjs")}//${nativeExport}`)
    expect(existsSync(join(rootDir, ".vercel", "output", "functions", "__workflow.func"))).toBe(false)
    const startupPlugin = await readFile(join(rootDir, ".vitehub", "nitro", "workflow", "build-plugin.mjs"), "utf8")
    expect(startupPlugin).toContain("setWorkflowRuntimeRegistry(registry)")
    expect(startupPlugin).toContain("setVercelWorkflowRuntimeModules(workflowApi, workflowRuntime)")
    expect(existsSync(join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow", "v1", "flow.func", "index.mjs"))).toBe(true)
    const combinedFlow = await readFile(join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow", "v1", "flow.func", "index.mjs"), "utf8")
    expect(combinedFlow).toContain("~vitehubStartAt")
    expect(combinedFlow).toMatch(/globalThis\[(?:\/\*.*?\*\/\s*)?Symbol\.for\(["']vitehub\.email\.definition["']\)\]\s*=/)
    expect(existsSync(join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow", "v1", "webhook", "[token].func", "index.mjs"))).toBe(true)
    expect(await readFile(join(rootDir, ".vercel", "output", "config.json"), "utf8")).toContain("/.well-known/workflow/v1/webhook/")

    await rm(generatedWorkflowDir, { recursive: true })
    await buildVercel()
    await expect(readdir(join(rootDir, ".vitehub", "workflow", "vercel-native"))).resolves.toEqual([nativeFileName("welcome")])
    expect(existsSync(generatedNativeFile)).toBe(false)
    await expect(readFile(join(rootDir, ".vercel", "output", "functions", ".well-known", "workflow", "v1", "flow.func", "index.mjs"), "utf8"))
      .resolves.toMatch(/globalThis\[(?:\/\*.*?\*\/\s*)?Symbol\.for\(["']vitehub\.email\.definition["']\)\]\s*=/)
    const rebuiltConfig: unknown = JSON.parse(await readFile(join(rootDir, ".vercel", "output", "config.json"), "utf8"))
    if (!isRuntimeRecord(rebuiltConfig) || !Array.isArray(rebuiltConfig.routes)) throw new TypeError("Expected rebuilt Vercel routes.")
    const rebuiltRoutes = rebuiltConfig.routes
    const workflowRoutes = rebuiltRoutes.filter(route => JSON.stringify(route).includes("/.well-known/workflow/v1/"))
    expect(workflowRoutes).toEqual([...new Set(workflowRoutes.map(route => JSON.stringify(route)))].map(route => JSON.parse(route)))

  }, buildOutputTestTimeout * 2)

  it("rejects native Vercel entries outside discovered definition directories", async () => {
    const rootDir = await createWorkspaceTempDir("vitehub-workflow-vercel-external-native-")
    await mkdir(join(rootDir, "server", "durable"), { recursive: true })
    await mkdir(join(rootDir, "server", "workflows"), { recursive: true })
    await writeFile(join(rootDir, "server", "durable", "welcome.ts"), [
      `export async function durable() {`,
      `  "use workflow"`,
      `  return "durable"`,
      `}`,
    ].join("\n"))
    await writeFile(join(rootDir, "server", "workflows", "native.ts"), [
      `import { defineWorkflow } from "@vite-hub/workflow"`,
      `import { durable } from "../durable/welcome"`,
      `export default defineWorkflow({ handler: async () => "inline", native: durable })`,
    ].join("\n"))

    await expect(generateWorkflowProviderOutputs({
      clientOutDir: join(rootDir, "dist"),
      rootDir,
      workflow: { driver: "vercel" },
    })).rejects.toThrow(/must be colocated with its discovered workflow definition/)
  }, buildOutputTestTimeout)

  it("does not emit provider deployment artifacts for OpenWorkflow provider overrides", async () => {
    const rootDir = await createPlaygroundCopy("vitehub-workflow-openworkflow-override-")
    const viteConfig = join(rootDir, "vite.config.ts")
    await writeFile(
      viteConfig,
      (await readFile(viteConfig, "utf8")).replaceAll(
        playgroundWorkflowPlugin(),
        playgroundWorkflowPlugin('{ driver: "openworkflow", postgres: { url: "postgres://example" } }'),
      ),
    )

    await execFileAsync(vp, ["build"], {
      cwd: rootDir,
      env: { ...process.env, VITEHUB_VITE_MODE: "workflow" },
    })

    expect(existsSync(join(rootDir, ".vercel"))).toBe(false)
    expect(existsSync(join(rootDir, "dist", "vite"))).toBe(false)
  }, buildOutputTestTimeout)

  it("cleans Cloudflare workflow output when switching to OpenWorkflow", async () => {
    const rootDir = await createPlaygroundCopy("vitehub-workflow-cloudflare-to-openworkflow-")
    const viteConfig = join(rootDir, "vite.config.ts")

    await execFileAsync(vp, ["build"], {
      cwd: rootDir,
      timeout: buildOutputTestTimeout,
      env: { ...process.env, VITEHUB_VITE_MODE: "workflow" },
    })

    const cloudflareDir = join(rootDir, "dist", "vite")
    const nitroOutput = join(rootDir, ".vercel", "output", "nitro.json")
    const wranglerConfig = join(cloudflareDir, "wrangler.json")
    const wrangler = JSON.parse(await readFile(wranglerConfig, "utf8"))
    await writeFile(nitroOutput, "{\"preset\":\"vercel\"}\n")
    await writeFile(join(cloudflareDir, "sibling-output.mjs"), "export default {}\n")
    await writeFile(wranglerConfig, `${JSON.stringify({ ...wrangler, vars: { USER_OWNED: "true" } }, null, 2)}\n`)
    await writeFile(
      viteConfig,
      (await readFile(viteConfig, "utf8")).replaceAll(
        playgroundWorkflowPlugin(),
        playgroundWorkflowPlugin('{ driver: "openworkflow", postgres: { url: "postgres://example" } }'),
      ),
    )

    await execFileAsync(vp, ["build"], {
      cwd: rootDir,
      timeout: buildOutputTestTimeout,
      env: { ...process.env, VITEHUB_VITE_MODE: "workflow" },
    })

    expect(existsSync(join(cloudflareDir, "index.js"))).toBe(false)
    expect(existsSync(join(cloudflareDir, "worker.mjs"))).toBe(false)
    await expect(readFile(join(cloudflareDir, "sibling-output.mjs"), "utf8")).resolves.toBe("export default {}\n")
    await expect(readFile(nitroOutput, "utf8")).resolves.toBe("{\"preset\":\"vercel\"}\n")
    await expect(readFile(wranglerConfig, "utf8").then(JSON.parse)).resolves.toEqual({
      vars: { USER_OWNED: "true" },
    })
  }, buildOutputTestTimeout * 2)

  it("preserves sibling Cloudflare output when switching to OpenWorkflow", async () => {
    const rootDir = await createPlaygroundCopy("vitehub-workflow-cloudflare-sibling-")
    const viteConfig = join(rootDir, "vite.config.ts")

    await execFileAsync(vp, ["build"], {
      cwd: rootDir,
      timeout: buildOutputTestTimeout,
      env: { ...process.env, VITEHUB_VITE_MODE: "workflow" },
    })

    const cloudflareDir = join(rootDir, "dist", "vite")
    const wranglerConfig = join(cloudflareDir, "wrangler.json")
    const wrangler = JSON.parse(await readFile(wranglerConfig, "utf8"))
    await writeFile(join(cloudflareDir, "index.js"), "export default { fetch() {} }\n")
    await writeFile(wranglerConfig, `${JSON.stringify({ ...wrangler, r2_buckets: [{ binding: "ASSETS", bucket_name: "assets" }] }, null, 2)}\n`)
    await writeFile(
      viteConfig,
      (await readFile(viteConfig, "utf8")).replaceAll(
        playgroundWorkflowPlugin(),
        playgroundWorkflowPlugin('{ driver: "openworkflow", postgres: { url: "postgres://example" } }'),
      ),
    )

    await execFileAsync(vp, ["build"], {
      cwd: rootDir,
      timeout: buildOutputTestTimeout,
      env: { ...process.env, VITEHUB_VITE_MODE: "workflow" },
    })

    expect(existsSync(join(cloudflareDir, "worker.mjs"))).toBe(false)
    await expect(readFile(join(cloudflareDir, "index.js"), "utf8")).resolves.toBe("export default { fetch() {} }\n")
    await expect(readFile(wranglerConfig, "utf8").then(JSON.parse)).resolves.toEqual({
      compatibility_date: "2026-04-20",
      compatibility_flags: ["nodejs_compat"],
      main: "index.js",
      observability: { enabled: true },
      r2_buckets: [{ binding: "ASSETS", bucket_name: "assets" }],
    })
  }, buildOutputTestTimeout * 2)

})

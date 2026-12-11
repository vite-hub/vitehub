import { existsSync, renameSync, rmSync } from "node:fs"
import { cp, mkdir, mkdtemp, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, relative, resolve, sep } from "node:path"

import { copyClientOutput, hasStaticIndex } from "./client-output.ts"
import { createDefaultCloudflareOutputRoot, writeCloudflareWranglerConfig } from "./cloudflare.ts"
import { bundleEsmEntry } from "./rolldown.ts"
import { cleanProviderOutputConfig, stringifyProviderOutputConfig, writeProviderOutputConfig } from "./provider-output-config.ts"
import { removeProviderOutputArtifactDir } from "./provider-output-sources.ts"
import { createDefaultVercelOutputRoot, createNodeFunctionConfig, createVercelConfigJson } from "./vercel-config.ts"
import { createVercelFunctionRuntimePackagesPass } from "./vercel-runtime-packages.ts"

import type { ProviderOutputConfigOwnership } from "./provider-output-config.ts"
import type { VercelFunctionRuntimePackagesRequest } from "./vercel-runtime-packages.ts"
import type { ProviderDeploymentOutputGeneration, ProviderOutputCatalog as ProviderOutputCatalogType } from "./provider-output-catalog.ts"
import { internalErrorDiagnostics } from "../error-diagnostics.ts"
import { invariant, invariantError } from "../invariant.ts"

export { createDefaultCloudflareOutputRoot } from "./cloudflare.ts"
export { createDefaultVercelOutputRoot } from "./vercel-config.ts"
export { composeNitroCloudflareProviderOutput, finalizeCloudflareQueueConsumers } from "./cloudflare-provider-output.ts"
export {
  contributeCloudflareProviderOutput,
  contributeProviderRuntime,
  createProviderOutputCatalog,
  getProviderOutputCatalog,
  getProviderRuntimeModule,
  getVercelRuntimePackages,
  hasProviderRuntimeModule,
  ProviderOutputCatalog,
  resetProviderOutputRuntime,
  useProviderOutputCatalog,
} from "./provider-output-catalog.ts"
export type { ProviderDeploymentOutputGeneration } from "./provider-output-catalog.ts"
export { isProviderJsonRecord } from "./provider-output-config.ts"
export type { ProviderJsonRecord } from "./provider-output-config.ts"
export { shouldSkipViteProviderBuild } from "./vite.ts"

type BundleOptions = NonNullable<Parameters<typeof bundleEsmEntry>[2]>

interface SharedDeploymentOptions {
  bundleDefines?: Record<string, string>
  clientOutDir: string
  rootDir: string
  sourceRootDir?: string
}

interface CloudflareDeploymentOutputOptions extends SharedDeploymentOptions {
  bundleEntry?: string
  bundleOptions?: BundleOptions
  bundleOutfileName?: string
  files?: Record<string, string>
  outputRoot?: string
  staticOutputDir?: string
  wranglerConfigKeys?: string[]
  wranglerConfigDefaults?: object
  wranglerConfigOwnership?: ProviderOutputConfigOwnership
  wranglerConfigOwnershipFiles?: Record<string, string>
  wranglerConfig: object
}

type VercelFunctionOutput =
  | { kind: "isolated", name: string }
  | { kind: "root" }

interface VercelDeploymentOutputOptions extends SharedDeploymentOptions {
  bundleEntry: string
  bundleOptions: BundleOptions
  config?: object
  configKeys?: string[]
  function?: VercelFunctionOutput
  functionConfig?: object
  outputRoot?: string
  staticOutputDir?: string
}

interface NetlifyFunctionDeploymentOutput {
  bundleEntry: string
  bundleOptions: BundleOptions
  config?: object
  functionName: string
}

interface NetlifyDeploymentOutputOptions extends SharedDeploymentOptions {
  config?: object
  configKeys?: string[]
  functions?: NetlifyFunctionDeploymentOutput[]
  outputRoot?: string
}

export type CloudflareProviderDeploymentOutput = Omit<CloudflareDeploymentOutputOptions, keyof SharedDeploymentOptions>
type NetlifyProviderDeploymentOutput = Omit<NetlifyDeploymentOutputOptions, keyof SharedDeploymentOptions>
export type VercelProviderDeploymentOutput = Omit<VercelDeploymentOutputOptions, keyof SharedDeploymentOptions>

interface CloudflareProviderDeploymentCleanup {
  fileNames?: string[]
  outputRoot?: string
  requirePersistedOwnership?: boolean
  wranglerConfigOwnership?: ProviderOutputConfigOwnership
  wranglerConfigOwnershipFiles?: Record<string, string>
}

interface VercelProviderDeploymentCleanup {
  configKeys?: string[]
  outputRoot?: string
  serverFunctionName?: string
}

type VercelProviderDeploymentCleanupInput = VercelProviderDeploymentCleanup | VercelProviderDeploymentCleanup[] | (() => VercelProviderDeploymentCleanup | VercelProviderDeploymentCleanup[] | undefined | Promise<VercelProviderDeploymentCleanup | VercelProviderDeploymentCleanup[] | undefined>)

interface NetlifyProviderDeploymentCleanup {
  configKeys?: string[]
  functionNames?: string[]
  outputRoot?: string
}

export interface ProviderDeploymentOutputOptions extends SharedDeploymentOptions {
  afterWrite?: (signal?: AbortSignal) => Promise<void>
  cloudflare?: CloudflareProviderDeploymentOutput
  cleanup?: {
    cloudflare?: CloudflareProviderDeploymentCleanup | (() => CloudflareProviderDeploymentCleanup | Promise<CloudflareProviderDeploymentCleanup>)
    netlify?: NetlifyProviderDeploymentCleanup
    vercel?: VercelProviderDeploymentCleanupInput
  }
  netlify?: NetlifyProviderDeploymentOutput
  vercel?: VercelProviderDeploymentOutput
}

export type ProviderDeploymentOutputOwner =
  | "agent"
  | "database"
  | "blob"
  | "queue"
  | "schedule"
  | "workflow"
  | "vite-hub"
  | "browser"
  | "kv"
  | "workspace"

export interface ProviderDeploymentOutputWriter {
  (options: ProviderDeploymentOutputOptions): Promise<void>
}

interface CloudflareProviderDeploymentOutputStateOptions {
  outputRoot?: string
  wranglerConfigOwnership?: ProviderOutputConfigOwnership
  wranglerConfigOwnershipFiles?: Record<string, string>
}

interface CloudflareProviderDeploymentOutputState {
  wranglerConfig: unknown
  wranglerConfigOwnership?: ProviderOutputConfigOwnership
}

export interface CloudflareProviderDeploymentOutputStateReader {
  (options: CloudflareProviderDeploymentOutputStateOptions): Promise<CloudflareProviderDeploymentOutputState>
}

export interface ProviderDeploymentOutputContribution {
  discard?: (failure?: unknown) => Promise<void>
  owner: ProviderDeploymentOutputOwner
  ready?: () => boolean
  rootDir: string
  write: (context: {
    /** Adds packages to a Vercel function. They are traced and copied once, after every contribution of the root writes. */
    addVercelRuntimePackages: (request: VercelFunctionRuntimePackagesRequest) => void
    readCloudflareState: CloudflareProviderDeploymentOutputStateReader
    signal: AbortSignal
    write: ProviderDeploymentOutputWriter
  }) => Promise<void>
}

interface FinalizeProviderDeploymentOutputOptions {
  signal?: AbortSignal
}

interface ProviderDeploymentOutputFinalization {
  controller: AbortController
  handoff?: Promise<void>
  promise: Promise<void>
  reset?: ProviderDeploymentOutputReset
  state: {
    generations: Set<ProviderDeploymentOutputGeneration>
    rollback: boolean
  }
}

interface ProviderDeploymentOutputReset {
  failures: Set<unknown>
  promise: Promise<void>
}

// SAFETY: ViteHub owns these symbol-like global registry keys and validates every stored value at the typed access sites below.
const providerDeploymentOutputRegistry: typeof globalThis & {
  __vitehubProviderDeploymentOutputCompletedResets?: WeakMap<ProviderOutputCatalogType, ProviderDeploymentOutputReset>
  __vitehubProviderDeploymentOutputEnvironmentGenerations?: WeakMap<ProviderOutputCatalogType, WeakMap<object, ProviderDeploymentOutputGeneration>>
  __vitehubProviderDeploymentOutputGenerationEnvironments?: WeakMap<ProviderDeploymentOutputGeneration, { catalog: ProviderOutputCatalogType, environment: object }>
  __vitehubProviderDeploymentOutputFallbackEnvironment?: object
  __vitehubProviderDeploymentOutputFinalizations?: WeakMap<ProviderOutputCatalogType, ProviderDeploymentOutputFinalization>
  __vitehubProviderDeploymentOutputRootStates?: Map<string, ProviderDeploymentOutputRootState>
  __vitehubProviderDeploymentOutputWrites?: Map<string, Promise<unknown>>
} = globalThis
const providerDeploymentOutputWrites = providerDeploymentOutputRegistry.__vitehubProviderDeploymentOutputWrites
  ??= new Map<string, Promise<unknown>>()
const providerDeploymentOutputFinalizations = providerDeploymentOutputRegistry.__vitehubProviderDeploymentOutputFinalizations
  ??= new WeakMap<ProviderOutputCatalogType, ProviderDeploymentOutputFinalization>()
const providerDeploymentOutputCompletedResets = providerDeploymentOutputRegistry.__vitehubProviderDeploymentOutputCompletedResets
  ??= new WeakMap<ProviderOutputCatalogType, ProviderDeploymentOutputReset>()
const providerDeploymentOutputRootStates = providerDeploymentOutputRegistry.__vitehubProviderDeploymentOutputRootStates
  ??= new Map<string, ProviderDeploymentOutputRootState>()

const providerDeploymentOutputOwnerOrder: ProviderDeploymentOutputOwner[] = [
  "agent",
  "database",
  "blob",
  "queue",
  "schedule",
  "workflow",
  "vite-hub",
  "browser",
  "kv",
  "workspace",
]

function throwIfProviderOutputAborted(signal: AbortSignal): void {
  if (!signal.aborted) return
  throw signal.reason ?? new DOMException("Provider Output finalization aborted.", "AbortError")
}

async function settleWrites(writes: Array<Promise<void>>): Promise<void> {
  const results = await Promise.allSettled(writes)
  const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected")
  if (failure) throw failure.reason
}

interface ResolvedClientOutput {
  clientDir: string
  staticIndex: boolean
}

function resolveClientOutput(rootDir: string, clientOutDir: string): ResolvedClientOutput {
  const clientDir = resolve(rootDir, clientOutDir)
  return {
    clientDir,
    staticIndex: hasStaticIndex(clientDir),
  }
}

function createDefaultCloudflareStaticOutputDir(rootDir: string): string {
  return resolve(rootDir, "dist", "client")
}

function resolveProviderOutputOwnershipFile(outputRoot: string, fileName: string): string {
  if (!fileName || fileName.includes("/") || fileName.includes("\\") || fileName === "." || fileName === "..") {
    throw invariantError(`ViteHub packages pass a plain Provider Output ownership file name (${JSON.stringify(fileName)})`)
  }
  return resolve(outputRoot, fileName)
}

async function readProviderOutputOwnershipFile(outputRoot: string, fileName: string): Promise<string[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(resolveProviderOutputOwnershipFile(outputRoot, fileName), "utf8"))
    if (!Array.isArray(parsed) || !parsed.every(value => typeof value === "string")) {
      throw internalErrorDiagnostics.INTERNAL_B0035({ message: `Invalid Provider Output ownership file schema: ${JSON.stringify(fileName)}` })
    }
    return parsed
  }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return []
    throw error
  }
}

async function readCloudflareProviderDeploymentOutputState(
  rootDir: string,
  options: CloudflareProviderDeploymentOutputStateOptions,
): Promise<CloudflareProviderDeploymentOutputState> {
  const outputRoot = options.outputRoot ?? createDefaultCloudflareOutputRoot(rootDir)
  let wranglerConfig: unknown = {}
  try {
    wranglerConfig = JSON.parse(await readFile(resolve(outputRoot, "wrangler.json"), "utf8"))
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  return {
    wranglerConfig,
    wranglerConfigOwnership: await resolvePersistedProviderOutputOwnership(
      outputRoot,
      options.wranglerConfigOwnership,
      options.wranglerConfigOwnershipFiles,
    ),
  }
}

async function resolvePersistedProviderOutputOwnership(
  outputRoot: string,
  ownership: ProviderOutputConfigOwnership | undefined,
  files: Record<string, string> | undefined,
): Promise<ProviderOutputConfigOwnership | undefined> {
  if (!files || !Object.keys(files).length) return ownership
  const arrays = { ...ownership?.arrays }
  await Promise.all(Object.entries(files).map(async ([field, fileName]) => {
    const current = arrays[field]
    invariant(current, `ViteHub packages pass a Provider Output ownership file only for a field that they own as an array (${JSON.stringify(field)})`)
    arrays[field] = {
      ...current,
      values: [
        ...await readProviderOutputOwnershipFile(outputRoot, fileName),
        ...(current.values ?? []),
      ],
    }
  }))
  return { ...ownership, arrays }
}

async function writeProviderOutputOwnershipFiles(
  outputRoot: string,
  ownership: ProviderOutputConfigOwnership | undefined,
  files: Record<string, string> | undefined,
): Promise<void> {
  await Promise.all(Object.entries(files ?? {}).map(async ([field, fileName]) => {
    const file = resolveProviderOutputOwnershipFile(outputRoot, fileName)
    const values = [...new Set(ownership?.arrays?.[field]?.values ?? [])]
    if (!values.length) {
      await rm(file, { force: true })
      return
    }
    await mkdir(outputRoot, { recursive: true })
    await writeFile(file, `${JSON.stringify(values, null, 2)}\n`, "utf8")
  }))
}

export function createDefaultNetlifyOutputRoot(rootDir: string): string {
  return resolve(rootDir, ".netlify", "v1")
}

/** Restore a retained complete publication before generation or transaction snapshots. Call under the output lock. */
export function recoverNetlifyDeploymentOutput(rootDir: string): void {
  const outputRoot = createDefaultNetlifyOutputRoot(rootDir)
  const previousOutputRoot = `${outputRoot}.previous`
  if (!existsSync(outputRoot) && existsSync(previousOutputRoot)) renameSync(previousOutputRoot, outputRoot)
}

function assertNetlifyFunctionName(functionName: string): void {
  if (!functionName || functionName.includes("\\") || functionName.split("/").some(part => !part || part === "." || part === "..")) {
    throw invariantError(`ViteHub writes Netlify function names from safe Definition names (${functionName})`)
  }
}

function resolveNetlifyFunctionFile(functionsRoot: string, functionName: string): string {
  assertNetlifyFunctionName(functionName)
  return resolve(functionsRoot, `${functionName}.mjs`)
}

async function declaresTopLevelBinding(code: string, name: string): Promise<boolean> {
  const { parseSync } = await import("vite")
  return parseSync("bundle.mjs", code).program.body.some((statement) => {
    const node = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
    if (node?.type === "FunctionDeclaration" || node?.type === "ClassDeclaration") return node.id?.name === name
    return node?.type === "VariableDeclaration" && node.declarations.some(declaration => declaration.id.type === "Identifier" && declaration.id.name === name)
  })
}

async function appendNetlifyFunctionConfig(outfile: string, config: object | undefined): Promise<void> {
  if (!config) return
  const bundled = await readFile(outfile, "utf8")
  const literal = stringifyProviderOutputConfig(config)
  let exported = `export const config = ${literal}`
  if (await declaresTopLevelBinding(bundled, "config")) {
    const baseName = "vitehubNetlifyFunctionConfig"
    let name = baseName
    for (let suffix = 2; bundled.includes(name); suffix++) name = `${baseName}${suffix}`
    exported = `const ${name} = ${literal}\nexport { ${name} as config }`
  }
  await writeFile(outfile, `${bundled.trimEnd()}\n\n${exported}\n`, "utf8")
}

async function writeCloudflareDeploymentOutput(options: CloudflareDeploymentOutputOptions, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  const { clientDir, staticIndex } = resolveClientOutput(options.rootDir, options.clientOutDir)
  const outputRoot = options.outputRoot ?? createDefaultCloudflareOutputRoot(options.rootDir)
  const staticOutputDir = options.staticOutputDir ?? createDefaultCloudflareStaticOutputDir(options.rootDir)
  const copiesStaticOutput = Boolean(options.bundleEntry && staticIndex && resolve(clientDir) !== resolve(staticOutputDir))
  const files = Object.entries(options.files ?? {})
  const workerOutfile = options.bundleEntry
    ? resolve(outputRoot, options.bundleOutfileName ?? "index.js")
    : undefined
  if (workerOutfile && files.some(([fileName]) => resolve(outputRoot, fileName) === workerOutfile)) {
    throw invariantError(`no Cloudflare output file that ViteHub writes has the name of the bundle file (${workerOutfile})`)
  }
  const backupRoot = copiesStaticOutput
    ? await mkdtemp(resolve(options.rootDir, ".vitehub-cloudflare-output-"))
    : undefined
  const previousOutputRoot = backupRoot ? resolve(backupRoot, "output") : `${outputRoot}.previous`
  const previousStaticOutputDir = backupRoot ? resolve(backupRoot, "static") : `${staticOutputDir}.previous`

  if (!backupRoot) await rm(previousOutputRoot, { force: true, recursive: true })
  if (copiesStaticOutput && !backupRoot) await rm(previousStaticOutputDir, { force: true, recursive: true })
  let hadPreviousOutput = false
  let hadPreviousStaticOutput = false
  let publicationSucceeded = false
  let publicationStarted = false
  let outputRestorationSucceeded = false
  let staticRestorationSucceeded = false
  try {
    try {
      await cp(outputRoot, previousOutputRoot, { recursive: true })
      hadPreviousOutput = true
    }
    catch (error) {
      // SAFETY: Node filesystem failures expose their stable error code through ErrnoException.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    if (copiesStaticOutput) {
      try {
        await cp(staticOutputDir, previousStaticOutputDir, { recursive: true })
        hadPreviousStaticOutput = true
      }
      catch (error) {
        // SAFETY: Node filesystem failures expose their stable error code through ErrnoException.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      }
    }

    publicationStarted = true
    await mkdir(outputRoot, { recursive: true })
    const wranglerConfigOwnership = await resolvePersistedProviderOutputOwnership(
      outputRoot,
      options.wranglerConfigOwnership ?? { keys: options.wranglerConfigKeys },
      options.wranglerConfigOwnershipFiles,
    )

    const writes = [
      writeCloudflareWranglerConfig({
        outputRoot,
        rootDir: options.rootDir,
        wranglerConfig: options.wranglerConfig,
        wranglerConfigDefaults: options.wranglerConfigDefaults,
        wranglerConfigOwnership,
      }),
      options.bundleEntry && staticIndex
        ? copyClientOutput(clientDir, staticOutputDir, [outputRoot])
        : Promise.resolve(),
      ...files.map(([fileName, contents]) =>
        writeFile(resolve(outputRoot, fileName), contents, "utf8")),
    ]

    if (options.bundleEntry && workerOutfile) {
      const stagedWorkerOutfile = `${workerOutfile}.pending`
      writes.push((async () => {
        try {
          await rm(stagedWorkerOutfile, { force: true, recursive: true })
          await bundleEsmEntry(options.bundleEntry!, stagedWorkerOutfile, {
            ...options.bundleOptions,
            resolveEntryPackageAliases: options.bundleOptions?.resolveEntryPackageAliases ?? false,
            define: { ...options.bundleDefines, ...options.bundleOptions?.define },
            minifyIdentifiers: options.bundleOptions?.minifyIdentifiers ?? true,
            minifySyntax: options.bundleOptions?.minifySyntax ?? true,
            minifyWhitespace: options.bundleOptions?.minifyWhitespace ?? true,
            rootDir: options.sourceRootDir ?? options.rootDir,
            signal,
          })
          signal?.throwIfAborted()
          await rename(stagedWorkerOutfile, workerOutfile)
        }
        catch (error) {
          await rm(stagedWorkerOutfile, { force: true, recursive: true })
          throw error
        }
      })())
    }

    await settleWrites(writes)
    await writeProviderOutputOwnershipFiles(outputRoot, options.wranglerConfigOwnership, options.wranglerConfigOwnershipFiles)
    signal?.throwIfAborted()
    publicationSucceeded = true
  }
  catch (error) {
    if (publicationStarted) {
      await rm(outputRoot, { force: true, recursive: true })
      if (hadPreviousOutput) {
        await cp(previousOutputRoot, outputRoot, { recursive: true })
        outputRestorationSucceeded = true
      }
      if (copiesStaticOutput) {
        await rm(staticOutputDir, { force: true, recursive: true })
        if (hadPreviousStaticOutput) {
          await cp(previousStaticOutputDir, staticOutputDir, { recursive: true })
          staticRestorationSucceeded = true
        }
      }
    }
    throw error
  }
  finally {
    if (!publicationStarted || publicationSucceeded || outputRestorationSucceeded || !hadPreviousOutput) {
      await rm(previousOutputRoot, { force: true, recursive: true }).catch(() => undefined)
    }
    if (copiesStaticOutput && (!publicationStarted || publicationSucceeded || staticRestorationSucceeded || !hadPreviousStaticOutput)) {
      await rm(previousStaticOutputDir, { force: true, recursive: true }).catch(() => undefined)
    }
    if (backupRoot) await rmdir(backupRoot).catch(() => undefined)
  }
}

async function copyVercelClientOutput(rootDir: string, clientDir: string, staticOutputDir: string): Promise<void> {
  const cloudflareOutputRoot = createDefaultCloudflareOutputRoot(rootDir)
  const outputRelativePath = relative(clientDir, cloudflareOutputRoot)
  const excludesCloudflareOutput = outputRelativePath
    && outputRelativePath !== ".."
    && !outputRelativePath.startsWith(`..${sep}`)
    && !isAbsolute(outputRelativePath)

  await copyClientOutput(clientDir, staticOutputDir)
  if (resolve(clientDir) === resolve(staticOutputDir) || !excludesCloudflareOutput) return

  try {
    await readFile(resolve(cloudflareOutputRoot, "wrangler.json"))
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return
    throw error
  }

  await rm(resolve(staticOutputDir, outputRelativePath), { force: true, recursive: true })
}

async function writeVercelDeploymentOutput(options: VercelDeploymentOutputOptions, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  const { clientDir, staticIndex } = resolveClientOutput(options.rootDir, options.clientOutDir)
  const outputRoot = options.outputRoot ?? createDefaultVercelOutputRoot(options.rootDir)
  const stagedOutputRoot = `${outputRoot}.pending`
  const previousOutputRoot = `${outputRoot}.previous`
  const functionOutput = options.function ?? { kind: "root" }
  const serverFunctionName = functionOutput.kind === "root" ? "__server.func" : functionOutput.name
  const config = options.config ?? (functionOutput.kind === "root" ? createVercelConfigJson() : {})
  const serverDir = resolve(stagedOutputRoot, "functions", serverFunctionName)
  const serverEntry = resolve(serverDir, "index.mjs")
  const staticOutputDir = options.staticOutputDir ?? resolve(outputRoot, "static")
  const staticRelativePath = relative(outputRoot, staticOutputDir)
  const staticInsideOutputRoot = !staticRelativePath.startsWith(`..${sep}`) && !isAbsolute(staticRelativePath)
  const externalStaticNeedsCommit = staticIndex
    && !staticInsideOutputRoot
    && resolve(clientDir) !== resolve(staticOutputDir)
  const stagedStaticOutputDir = staticInsideOutputRoot
    ? resolve(stagedOutputRoot, staticRelativePath)
    : externalStaticNeedsCommit ? `${staticOutputDir}.pending` : staticOutputDir
  const previousStaticOutputDir = `${staticOutputDir}.previous`
  let replacedOutput = false
  let installedOutput = false
  let replacedExternalStatic = false
  let installedExternalStatic = false

  try {
    await rm(stagedOutputRoot, { force: true, recursive: true })
    try {
      await cp(outputRoot, stagedOutputRoot, { recursive: true })
    }
    catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error
    }
    await mkdir(serverDir, { recursive: true })
    await rm(serverDir, { force: true, recursive: true })
    await mkdir(serverDir, { recursive: true })
    try {
      await cp(resolve(outputRoot, "functions", serverFunctionName, "node_modules"), resolve(serverDir, "node_modules"), { recursive: true })
    }
    catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error
    }
    await bundleEsmEntry(options.bundleEntry, serverEntry, {
      ...options.bundleOptions,
      resolveEntryPackageAliases: options.bundleOptions?.resolveEntryPackageAliases ?? false,
      define: { ...options.bundleDefines, ...options.bundleOptions?.define },
      minifyIdentifiers: options.bundleOptions?.minifyIdentifiers ?? true,
      minifySyntax: options.bundleOptions?.minifySyntax ?? true,
      minifyWhitespace: options.bundleOptions?.minifyWhitespace ?? true,
      rootDir: options.sourceRootDir ?? options.rootDir,
      signal,
    })
    await writeFile(
      resolve(serverDir, ".vc-config.json"),
      `${stringifyProviderOutputConfig(options.functionConfig ?? createNodeFunctionConfig())}\n`,
      "utf8",
    )
    const writes = await Promise.allSettled([
      writeProviderOutputConfig(resolve(stagedOutputRoot, "config.json"), config, { keys: options.configKeys }),
      staticIndex
        ? copyVercelClientOutput(options.rootDir, clientDir, stagedStaticOutputDir)
        : Promise.resolve(),
    ])
    const failedWrite = writes.find(result => result.status === "rejected")
    if (failedWrite?.status === "rejected") throw failedWrite.reason
    signal?.throwIfAborted()

    rmSync(previousOutputRoot, { force: true, recursive: true })
    if (existsSync(outputRoot)) {
      renameSync(outputRoot, previousOutputRoot)
      replacedOutput = true
    }
    try {
      renameSync(stagedOutputRoot, outputRoot)
      installedOutput = true
    }
    catch (error) {
      if (replacedOutput && existsSync(previousOutputRoot)) renameSync(previousOutputRoot, outputRoot)
      replacedOutput = false
      throw error
    }
    signal?.throwIfAborted()

    if (externalStaticNeedsCommit) {
      rmSync(previousStaticOutputDir, { force: true, recursive: true })
      if (existsSync(staticOutputDir)) {
        renameSync(staticOutputDir, previousStaticOutputDir)
        replacedExternalStatic = true
      }
      try {
        renameSync(stagedStaticOutputDir, staticOutputDir)
        installedExternalStatic = true
      }
      catch (error) {
        if (replacedExternalStatic && existsSync(previousStaticOutputDir)) renameSync(previousStaticOutputDir, staticOutputDir)
        replacedExternalStatic = false
        throw error
      }
      signal?.throwIfAborted()
    }

    try {
      rmSync(previousOutputRoot, { force: true, recursive: true })
    }
    catch {
      // Best-effort cleanup of the previous output directory after swap.
    }
    if (replacedExternalStatic) {
      try {
        rmSync(previousStaticOutputDir, { force: true, recursive: true })
      }
      catch {
        // Best-effort cleanup of the previous static directory after swap.
      }
    }
  }
  catch (error) {
    await rm(stagedOutputRoot, { force: true, recursive: true })
    if (externalStaticNeedsCommit) await rm(stagedStaticOutputDir, { force: true, recursive: true })
    if (installedExternalStatic) rmSync(staticOutputDir, { force: true, recursive: true })
    if (replacedExternalStatic) {
      if (existsSync(previousStaticOutputDir)) renameSync(previousStaticOutputDir, staticOutputDir)
    }
    if (installedOutput) rmSync(outputRoot, { force: true, recursive: true })
    if (replacedOutput) {
      if (existsSync(previousOutputRoot)) renameSync(previousOutputRoot, outputRoot)
    }
    throw error
  }
}

async function writeNetlifyDeploymentOutput(options: NetlifyDeploymentOutputOptions, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  const outputRoot = options.outputRoot ?? createDefaultNetlifyOutputRoot(options.rootDir)
  const stagedOutputRoot = `${outputRoot}.pending`
  const previousOutputRoot = `${outputRoot}.previous`
  const functionsRoot = resolve(stagedOutputRoot, "functions")
  let replacedOutput = false
  let installedOutput = false
  await rm(stagedOutputRoot, { force: true, recursive: true })
  await rm(previousOutputRoot, { force: true, recursive: true })
  try {
    await cp(outputRoot, stagedOutputRoot, { recursive: true })
  }
  catch (error) {
    // SAFETY: Node filesystem failures expose their stable error code through ErrnoException.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  const functionWrites = (options.functions ?? []).map(async (func) => {
    const outfile = resolveNetlifyFunctionFile(functionsRoot, func.functionName)
    await mkdir(dirname(outfile), { recursive: true })
    await bundleEsmEntry(func.bundleEntry, outfile, {
      ...func.bundleOptions,
      resolveEntryPackageAliases: func.bundleOptions.resolveEntryPackageAliases ?? false,
      conditions: func.bundleOptions.conditions ?? ["netlify", "node"],
      define: { ...options.bundleDefines, ...func.bundleOptions.define },
      minifyIdentifiers: func.config ? true : func.bundleOptions.minifyIdentifiers ?? true,
      minifySyntax: func.bundleOptions.minifySyntax ?? true,
      minifyWhitespace: func.bundleOptions.minifyWhitespace ?? true,
      rootDir: options.sourceRootDir ?? options.rootDir,
      signal,
    })
    await appendNetlifyFunctionConfig(outfile, func.config)
  })

  try {
    await mkdir(stagedOutputRoot, { recursive: true })
    await settleWrites([
      writeProviderOutputConfig(resolve(stagedOutputRoot, "config.json"), options.config ?? {}, { keys: options.configKeys }),
      ...functionWrites,
    ])
    signal?.throwIfAborted()
    if (existsSync(outputRoot)) {
      renameSync(outputRoot, previousOutputRoot)
      replacedOutput = true
    }
    renameSync(stagedOutputRoot, outputRoot)
    installedOutput = true
    signal?.throwIfAborted()
  }
  catch (error) {
    await rm(stagedOutputRoot, { force: true, recursive: true })
    if (installedOutput) rmSync(outputRoot, { force: true, recursive: true })
    if (replacedOutput && existsSync(previousOutputRoot)) renameSync(previousOutputRoot, outputRoot)
    throw error
  }
  try {
    rmSync(previousOutputRoot, { force: true, recursive: true })
  }
  catch {
    // Best-effort cleanup of the previous output directory after swap.
  }
}

async function cleanupCloudflareDeploymentOutput(rootDir: string, cleanupInput: CloudflareProviderDeploymentCleanup | (() => CloudflareProviderDeploymentCleanup | Promise<CloudflareProviderDeploymentCleanup>), signal?: AbortSignal): Promise<void> {
  const cleanup = typeof cleanupInput === "function" ? await cleanupInput() : cleanupInput
  signal?.throwIfAborted()
  const outputRoot = cleanup.outputRoot ?? createDefaultCloudflareOutputRoot(rootDir)
  if (!shouldRunCloudflareDeploymentOutputCleanup(outputRoot, cleanup)) return
  const wranglerConfigOwnership = await resolvePersistedProviderOutputOwnership(
    outputRoot,
    cleanup.wranglerConfigOwnership,
    cleanup.wranglerConfigOwnershipFiles,
  )
  const writes = (cleanup.fileNames ?? []).map(fileName => rm(resolve(outputRoot, fileName), { force: true, recursive: true }))
  writes.push(writeCloudflareWranglerConfig({
    outputRoot,
    rootDir,
    wranglerConfigOwnership,
  }))
  await Promise.all(writes)
  await writeProviderOutputOwnershipFiles(outputRoot, cleanup.wranglerConfigOwnership, cleanup.wranglerConfigOwnershipFiles)
  try {
    await rmdir(outputRoot)
  }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== "ENOENT" && code !== "ENOTEMPTY") throw error
  }
}

function shouldRunCloudflareDeploymentOutputCleanup(outputRoot: string, cleanup: CloudflareProviderDeploymentCleanup): boolean {
  return !cleanup.requirePersistedOwnership || Object.values(cleanup.wranglerConfigOwnershipFiles ?? {})
    .some(fileName => existsSync(resolveProviderOutputOwnershipFile(outputRoot, fileName)))
}

async function cleanupVercelDeploymentOutput(rootDir: string, cleanup: VercelProviderDeploymentCleanup, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  const outputRoot = cleanup.outputRoot ?? createDefaultVercelOutputRoot(rootDir)
  const writes: Array<Promise<void>> = []
  if (cleanup.serverFunctionName) {
    writes.push(rm(resolve(outputRoot, "functions", cleanup.serverFunctionName), { force: true, recursive: true }))
  }
  writes.push(cleanProviderOutputConfig(resolve(outputRoot, "config.json"), { keys: cleanup.configKeys }))
  await Promise.all(writes)
}

async function cleanupVercelDeploymentOutputs(rootDir: string, cleanup: VercelProviderDeploymentCleanup | VercelProviderDeploymentCleanup[], signal?: AbortSignal): Promise<void> {
  await Promise.all((Array.isArray(cleanup) ? cleanup : [cleanup]).map(item => cleanupVercelDeploymentOutput(rootDir, item, signal)))
}

async function cleanupNetlifyDeploymentOutput(rootDir: string, cleanup: NetlifyProviderDeploymentCleanup, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  const outputRoot = cleanup.outputRoot ?? createDefaultNetlifyOutputRoot(rootDir)
  const functionsRoot = resolve(outputRoot, "functions")
  const writes = (cleanup.functionNames ?? []).map(functionName =>
    rm(resolveNetlifyFunctionFile(functionsRoot, functionName), { force: true, recursive: true }))
  writes.push(cleanProviderOutputConfig(resolve(outputRoot, "config.json"), { keys: cleanup.configKeys }))
  await Promise.all(writes)
}

async function writeProviderDeploymentOutputsNow(
  options: ProviderDeploymentOutputOptions,
  signal?: AbortSignal,
  transaction?: ProviderDeploymentOutputRootTransaction,
): Promise<void> {
  signal?.throwIfAborted()
  const clientDir = resolve(options.rootDir, options.clientOutDir)
  await transaction?.snapshot(providerDeploymentOutputPaths(options), [clientDir])
  const writes: Array<Promise<void>> = []
  if (options.cloudflare) {
    writes.push(writeCloudflareDeploymentOutput({
      ...options.cloudflare,
      clientOutDir: options.clientOutDir,
      rootDir: options.rootDir,
      sourceRootDir: options.sourceRootDir,
      bundleDefines: options.bundleDefines,
    }, signal))
  }
  if (options.netlify) {
    writes.push(writeNetlifyDeploymentOutput({
      ...options.netlify,
      clientOutDir: options.clientOutDir,
      rootDir: options.rootDir,
      sourceRootDir: options.sourceRootDir,
      bundleDefines: options.bundleDefines,
    }, signal))
  }
  if (options.vercel) {
    writes.push(writeVercelDeploymentOutput({
      ...options.vercel,
      clientOutDir: options.clientOutDir,
      rootDir: options.rootDir,
      sourceRootDir: options.sourceRootDir,
      bundleDefines: options.bundleDefines,
    }, signal))
  }
  await settleWrites(writes)
  if (options.cloudflare && transaction) transaction.cloudflareWritten = true
  signal?.throwIfAborted()
  await options.afterWrite?.(signal)
  signal?.throwIfAborted()

  const cleanups: Array<() => Promise<void>> = []
  const cleanupPaths: string[] = []
  if (!options.cloudflare && options.cleanup?.cloudflare) {
    let cleanup = typeof options.cleanup.cloudflare === "function"
      ? await options.cleanup.cloudflare()
      : options.cleanup.cloudflare
    const outputRoot = cleanup.outputRoot ?? createDefaultCloudflareOutputRoot(options.rootDir)
    if (resolve(outputRoot) === clientDir) cleanup = { ...cleanup, fileNames: [] }
    else if (transaction?.cloudflareWritten) cleanup = { ...cleanup, fileNames: [] }
    if (shouldRunCloudflareDeploymentOutputCleanup(outputRoot, cleanup)) {
      cleanupPaths.push(outputRoot)
      cleanups.push(async () => await cleanupCloudflareDeploymentOutput(options.rootDir, cleanup, signal))
    }
  }
  if (!options.netlify && options.cleanup?.netlify) {
    const cleanup = options.cleanup.netlify
    cleanupPaths.push(cleanup.outputRoot ?? createDefaultNetlifyOutputRoot(options.rootDir))
    cleanups.push(async () => await cleanupNetlifyDeploymentOutput(options.rootDir, cleanup, signal))
  }
  if (!options.vercel && options.cleanup?.vercel) {
    const cleanup = typeof options.cleanup.vercel === "function" ? await options.cleanup.vercel() : options.cleanup.vercel
    signal?.throwIfAborted()
    if (cleanup) {
      const items = Array.isArray(cleanup) ? cleanup : [cleanup]
      cleanupPaths.push(...items.map(item => item.outputRoot ?? createDefaultVercelOutputRoot(options.rootDir)))
      cleanups.push(async () => await cleanupVercelDeploymentOutputs(options.rootDir, cleanup, signal))
    }
  }
  await transaction?.snapshot(cleanupPaths, [clientDir])
  await settleWrites(cleanups.map(cleanup => cleanup()))
  signal?.throwIfAborted()
}

function providerDeploymentOutputPaths(options: ProviderDeploymentOutputOptions): string[] {
  const clientDir = resolve(options.rootDir, options.clientOutDir)
  return [
    options.cloudflare && (options.cloudflare.outputRoot ?? createDefaultCloudflareOutputRoot(options.rootDir)),
    options.cloudflare?.staticOutputDir,
    options.netlify?.outputRoot,
    options.vercel?.outputRoot,
    options.vercel?.staticOutputDir,
  ].filter((path): path is string => Boolean(path) && resolve(path!) !== clientDir)
}

interface ProviderDeploymentOutputRootState {
  pending: number
}

async function withProviderDeploymentOutputRootLock<T>(rootDir: string, operation: (state: ProviderDeploymentOutputRootState) => Promise<T>): Promise<T> {
  const key = resolve(rootDir)
  const state = providerDeploymentOutputRootStates.get(key) ?? { pending: 0 }
  providerDeploymentOutputRootStates.set(key, state)
  state.pending++
  const previous = providerDeploymentOutputWrites.get(key) ?? Promise.resolve()
  const current = previous.catch(() => undefined).then(async () => await operation(state))
  providerDeploymentOutputWrites.set(key, current)
  try {
    return await current
  }
  finally {
    if (providerDeploymentOutputWrites.get(key) === current) providerDeploymentOutputWrites.delete(key)
    state.pending--
    if (state.pending === 0 && providerDeploymentOutputRootStates.get(key) === state) {
      providerDeploymentOutputRootStates.delete(key)
    }
  }
}

interface ProviderDeploymentOutputSnapshot {
  backup: string
  path: string
  present: boolean
  preservedPaths: string[]
}

interface ProviderDeploymentOutputRootTransaction {
  cloudflareWritten: boolean
  snapshot: (paths: string[], preservedPaths?: string[]) => Promise<void>
}

function pathContains(parent: string, child: string): boolean {
  const nested = relative(parent, child)
  return !nested || (!nested.startsWith(`..${sep}`) && nested !== ".." && !isAbsolute(nested))
}

async function restoreProviderDeploymentOutputSnapshot(snapshot: ProviderDeploymentOutputSnapshot): Promise<void> {
  if (snapshot.present) await mkdir(dirname(snapshot.path), { recursive: true })
  const restoreRoot = await mkdtemp(resolve(snapshot.present ? dirname(snapshot.path) : tmpdir(), "vitehub-provider-output-restore-"))
  const staged = resolve(restoreRoot, "snapshot")
  const preservedRoot = resolve(restoreRoot, "preserved")
  try {
    await mkdir(preservedRoot, { recursive: true })
    const preserved = snapshot.preservedPaths.map((path, index) => ({
      backup: resolve(preservedRoot, String(index)),
      path,
      present: existsSync(path),
    }))
    await Promise.all(preserved.map(async (entry) => {
      if (entry.present) await cp(entry.path, entry.backup, { recursive: true })
    }))
    if (snapshot.present) await cp(snapshot.backup, staged, { recursive: true })
    await rm(snapshot.path, { force: true, recursive: true })
    if (snapshot.present) await rename(staged, snapshot.path)
    for (const entry of preserved) {
      await rm(entry.path, { force: true, recursive: true })
      if (entry.present) {
        await mkdir(dirname(entry.path), { recursive: true })
        await cp(entry.backup, entry.path, { recursive: true })
      }
    }
  }
  finally {
    await rm(restoreRoot, { force: true, recursive: true })
  }
}

async function withProviderDeploymentOutputRootTransaction<T>(
  rootDir: string,
  operation: (transaction: ProviderDeploymentOutputRootTransaction) => Promise<T>,
  options: { snapshotInitialRoots?: boolean } = {},
): Promise<T> {
  recoverNetlifyDeploymentOutput(rootDir)
  const roots = [
    createDefaultCloudflareOutputRoot(rootDir),
    createDefaultNetlifyOutputRoot(rootDir),
    createDefaultVercelOutputRoot(rootDir),
    resolve(rootDir, ".vitehub/agent"),
    resolve(rootDir, ".vitehub/blob/cloudflare-output.json"),
    resolve(rootDir, ".vitehub/queue/cloudflare-output.json"),
    resolve(rootDir, ".vitehub/queue/registry.mjs"),
    resolve(rootDir, ".vitehub/queue/vercel-output.json"),
    resolve(rootDir, ".vitehub/schedule"),
    resolve(rootDir, ".vitehub/workflow"),
  ]
  const transactionRoot = await mkdtemp(resolve(tmpdir(), "vitehub-provider-output-"))
  const snapshots = new Map<string, ProviderDeploymentOutputSnapshot>()
  let snapshotIndex = 0
  const transaction: ProviderDeploymentOutputRootTransaction = {
    cloudflareWritten: false,
    async snapshot(paths, preservedPaths = []) {
      const resolvedPreservedPaths = [...new Set(preservedPaths.map(path => resolve(path)))]
      for (const snapshot of snapshots.values()) {
        const additions = resolvedPreservedPaths.filter(path => path !== snapshot.path && pathContains(snapshot.path, path) && !snapshot.preservedPaths.includes(path))
        snapshot.preservedPaths.push(...additions)
        if (snapshot.present) {
          await Promise.all(additions.map(path => rm(resolve(snapshot.backup, relative(snapshot.path, path)), { force: true, recursive: true })))
        }
      }
      const candidates = [...new Set(paths.map(path => resolve(path)))]
        .sort((left, right) => left.length - right.length)
        .filter((path, index, all) => !all.slice(0, index).some(parent => pathContains(parent, path)))
        .filter(path => ![...snapshots.keys()].some(parent => pathContains(parent, path)))
      const pending = candidates.map(path => ({
        backup: resolve(transactionRoot, String(snapshotIndex++)),
        path,
        present: existsSync(path),
        preservedPaths: resolvedPreservedPaths.filter(preserved => preserved !== path && pathContains(path, preserved)),
      }))
      const results = await Promise.allSettled(pending.map(async (snapshot) => {
        if (snapshot.present) {
          await cp(snapshot.path, snapshot.backup, { recursive: true })
          await Promise.all(snapshot.preservedPaths.map(path => rm(resolve(snapshot.backup, relative(snapshot.path, path)), { force: true, recursive: true })))
        }
      }))
      const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected")
      if (failure) {
        await Promise.all(pending.map(snapshot => rm(snapshot.backup, { force: true, recursive: true })))
        throw failure.reason
      }
      for (const snapshot of pending) {
        const children = [...snapshots.values()].filter(child => pathContains(snapshot.path, child.path))
        if (snapshot.present) {
          for (const child of children) {
            const nestedBackup = resolve(snapshot.backup, relative(snapshot.path, child.path))
            await rm(nestedBackup, { force: true, recursive: true })
            if (child.present) {
              await mkdir(dirname(nestedBackup), { recursive: true })
              await cp(child.backup, nestedBackup, { recursive: true })
            }
          }
        }
        for (const child of children) {
          snapshots.delete(child.path)
          await rm(child.backup, { force: true, recursive: true })
        }
        snapshot.preservedPaths.push(...children.flatMap(child => child.preservedPaths).filter(path => !snapshot.preservedPaths.includes(path)))
        if (snapshot.present) {
          await Promise.all(snapshot.preservedPaths.map(path => rm(resolve(snapshot.backup, relative(snapshot.path, path)), { force: true, recursive: true })))
        }
        snapshots.set(snapshot.path, snapshot)
      }
    },
  }
  try {
    if (options.snapshotInitialRoots !== false) await transaction.snapshot(roots)
    const result = await operation(transaction)
    await removeProviderOutputArtifactDir(transactionRoot).catch(() => undefined)
    return result
  }
  catch (error) {
    const restorations = await Promise.allSettled([...snapshots.values()].map(restoreProviderDeploymentOutputSnapshot))
    if (restorations.every(result => result.status === "fulfilled")) {
      await rm(transactionRoot, { force: true, recursive: true })
    }
    const restorationFailure = restorations.find((result): result is PromiseRejectedResult => result.status === "rejected")
    if (restorationFailure) throw new AggregateError([error, restorationFailure.reason], "Provider Output rollback failed")
    throw error
  }
}

export function contributeProviderDeploymentOutput(
  catalog: ProviderOutputCatalogType | undefined,
  contribution: ProviderDeploymentOutputContribution,
  generation?: ProviderDeploymentOutputGeneration,
): void {
  closeProviderDeploymentOutputGenerationCapture(generation)
  catalog?.replaceDeploymentContribution(contribution, generation)
}

export function captureProviderDeploymentOutputGeneration(catalog: ProviderOutputCatalogType | undefined): ProviderDeploymentOutputGeneration | undefined {
  return catalog?.createDeploymentGeneration()
}

interface ProviderDeploymentOutputPluginContext {
  environment?: object
}

const providerDeploymentOutputEnvironmentGenerations = providerDeploymentOutputRegistry.__vitehubProviderDeploymentOutputEnvironmentGenerations
  ??= new WeakMap<ProviderOutputCatalogType, WeakMap<object, ProviderDeploymentOutputGeneration>>()
const providerDeploymentOutputGenerationEnvironments = providerDeploymentOutputRegistry.__vitehubProviderDeploymentOutputGenerationEnvironments
  ??= new WeakMap<ProviderDeploymentOutputGeneration, { catalog: ProviderOutputCatalogType, environment: object }>()
const providerDeploymentOutputFallbackEnvironment = providerDeploymentOutputRegistry.__vitehubProviderDeploymentOutputFallbackEnvironment
  ??= {}

function closeProviderDeploymentOutputGenerationCapture(generation: ProviderDeploymentOutputGeneration | undefined): void {
  if (!generation) return
  const captured = providerDeploymentOutputGenerationEnvironments.get(generation)
  if (!captured) return
  const generations = providerDeploymentOutputEnvironmentGenerations.get(captured.catalog)
  if (generations?.get(captured.environment) === generation) generations.delete(captured.environment)
  providerDeploymentOutputGenerationEnvironments.delete(generation)
}

export function createProviderDeploymentOutputGenerationState(): {
  capture: (context: ProviderDeploymentOutputPluginContext | undefined, catalog: ProviderOutputCatalogType | undefined) => void
  defer: (context: ProviderDeploymentOutputPluginContext | undefined, catalog: ProviderOutputCatalogType | undefined, contribution: ProviderDeploymentOutputContribution) => void
  get: (context: ProviderDeploymentOutputPluginContext | undefined) => ProviderDeploymentOutputGeneration | undefined
  ready: (context: ProviderDeploymentOutputPluginContext | undefined) => void
  reset: (context: ProviderDeploymentOutputPluginContext | undefined, catalog: ProviderOutputCatalogType | undefined, failure?: unknown) => Promise<void>
} {
  const generations = new WeakMap<object, ProviderDeploymentOutputGeneration | undefined>()
  const readiness = new WeakMap<object, { ready: boolean }>()
  const localEnvironment = (context: ProviderDeploymentOutputPluginContext | undefined): object => context?.environment ?? context ?? providerDeploymentOutputFallbackEnvironment
  const sharedEnvironment = (context: ProviderDeploymentOutputPluginContext | undefined): object => context?.environment ?? providerDeploymentOutputFallbackEnvironment
  return {
    capture(context, catalog) {
      const localEnvironmentKey = localEnvironment(context)
      readiness.delete(localEnvironmentKey)
      if (!catalog) {
        generations.set(localEnvironmentKey, undefined)
        return
      }
      const environmentKey = sharedEnvironment(context)
      let catalogGenerations = providerDeploymentOutputEnvironmentGenerations.get(catalog)
      if (!catalogGenerations) {
        catalogGenerations = new WeakMap()
        providerDeploymentOutputEnvironmentGenerations.set(catalog, catalogGenerations)
      }
      const sharedGeneration = catalogGenerations.get(environmentKey)
      const generation = !sharedGeneration || generations.get(localEnvironmentKey) === sharedGeneration
        ? catalog.createDeploymentGeneration()
        : sharedGeneration
      catalogGenerations.set(environmentKey, generation)
      providerDeploymentOutputGenerationEnvironments.set(generation, { catalog, environment: environmentKey })
      generations.set(localEnvironmentKey, generation)
    },
    defer(context, catalog, contribution) {
      const localEnvironmentKey = localEnvironment(context)
      const state = { ready: false }
      readiness.set(localEnvironmentKey, state)
      contributeProviderDeploymentOutput(catalog, {
        ...contribution,
        ready: () => state.ready,
      }, generations.get(localEnvironmentKey))
    },
    get(context) {
      return generations.get(localEnvironment(context))
    },
    ready(context) {
      const state = readiness.get(localEnvironment(context))
      if (state) state.ready = true
    },
    async reset(context, catalog, failure) {
      const localEnvironmentKey = localEnvironment(context)
      const generation = generations.get(localEnvironmentKey)
      readiness.delete(localEnvironmentKey)
      closeProviderDeploymentOutputGenerationCapture(generation)
      await resetProviderDeploymentOutputs(catalog, failure, generation)
    },
  }
}

export async function resetProviderDeploymentOutputs(
  catalog: ProviderOutputCatalogType | undefined,
  failure?: unknown,
  generation?: ProviderDeploymentOutputGeneration,
): Promise<void> {
  if (!catalog) return
  const completedReset = providerDeploymentOutputCompletedResets.get(catalog)
  if (completedReset && failure !== undefined && completedReset.failures.has(failure)) {
    if (generation) catalog.resetDeploymentContributions(generation, failure)
    await completedReset.promise
    return
  }
  if (completedReset) providerDeploymentOutputCompletedResets.delete(catalog)
  if (generation) catalog.resetDeploymentContributions(generation, failure)
  const active = providerDeploymentOutputFinalizations.get(catalog)
  if (active?.reset) {
    if (failure !== undefined && !active.reset.failures.has(failure)) {
      active.reset.failures.add(failure)
      if (!generation) catalog.resetDeploymentContributions(undefined, failure)
    }
    providerDeploymentOutputCompletedResets.set(catalog, active.reset)
    await active.reset.promise
    return
  }
  if (!generation) catalog.resetDeploymentContributions(undefined, failure)
  const resetsActiveFinalization = active && (!generation || active.state.generations.has(generation))
  if (resetsActiveFinalization) {
    active.state.rollback = true
    active.controller.abort(internalErrorDiagnostics.INTERNAL_B0039({ message: "Provider Output finalization reset" }))
    active.reset = {
      failures: new Set([failure]),
      promise: active.promise.catch(() => undefined),
    }
    providerDeploymentOutputCompletedResets.set(catalog, active.reset)
    await active.reset.promise
  }
  else if (failure !== undefined) {
    providerDeploymentOutputCompletedResets.set(catalog, {
      failures: new Set([failure]),
      promise: Promise.resolve(),
    })
  }
}

export async function finalizeProviderDeploymentOutputs(
  catalog: ProviderOutputCatalogType | undefined,
  options: FinalizeProviderDeploymentOutputOptions = {},
): Promise<void> {
  if (!catalog) return
  const existing = providerDeploymentOutputFinalizations.get(catalog)
  if (existing) {
    try {
      await existing.promise
    }
    catch (error) {
      if (!catalog.hasDeploymentContributions()) throw error
      existing.handoff ??= (async () => {
        await existing.promise.catch(() => undefined)
        if (providerDeploymentOutputFinalizations.get(catalog) === existing) {
          providerDeploymentOutputFinalizations.delete(catalog)
        }
        await finalizeProviderDeploymentOutputs(catalog, options)
      })()
      await existing.handoff
      return
    }
    if (providerDeploymentOutputFinalizations.get(catalog) === existing) {
      providerDeploymentOutputFinalizations.delete(catalog)
    }
    if (catalog.hasDeploymentContributions()) await finalizeProviderDeploymentOutputs(catalog, options)
    return
  }

  const bundleDefines = { ...catalog.bundleDefines }
  const controller = new AbortController()
  const state = {
    generations: new Set<ProviderDeploymentOutputGeneration>(),
    rollback: false,
  }
  const finalization = (async () => {
    const order = new Map(providerDeploymentOutputOwnerOrder.map((owner, index) => [owner, index]))
    const abort = () => controller.abort(options.signal?.reason)
    if (options.signal?.aborted) abort()
    else options.signal?.addEventListener("abort", abort, { once: true })
    try {
      while (true) {
        const contributions = catalog.takeDeploymentContributions()
        if (!contributions.length) return
        try {
          if (contributions.some(contribution => contribution.ready?.() === false)) {
            if (controller.signal.aborted) {
              await catalog.completeDeploymentContributions(contributions)
              throwIfProviderOutputAborted(controller.signal)
            }
            catalog.rollbackDeploymentContributions(contributions)
            return
          }
        }
        catch (error) {
          catalog.rollbackDeploymentContributions(contributions)
          throw error
        }
        for (const contribution of contributions) {
          const generation = catalog.deploymentContributionGeneration(contribution)
          if (generation) state.generations.add(generation)
        }
        contributions.sort((left, right) => order.get(left.owner)! - order.get(right.owner)!)
        const grouped = new Map<string, ProviderDeploymentOutputContribution[]>()
        for (const contribution of contributions) {
          const rootDir = resolve(contribution.rootDir)
          const rootContributions = grouped.get(rootDir) ?? []
          rootContributions.push(contribution)
          grouped.set(rootDir, rootContributions)
        }
        try {
          let decideRoots!: (error: unknown | undefined) => void
          const rootDecision = new Promise<unknown | undefined>((resolve) => {
            decideRoots = resolve
          })
          const roots = [...grouped.entries()].map(([rootDir, rootContributions]) => {
            let ready!: () => void
            let rejectReady!: (error: unknown) => void
            const readiness = new Promise<void>((resolve, reject) => {
              ready = resolve
              rejectReady = reject
            })
            const write = withProviderDeploymentOutputRootLock(rootDir, async () => {
              await withProviderDeploymentOutputRootTransaction(rootDir, async (transaction) => {
                try {
                  const vercelRuntimePackages = createVercelFunctionRuntimePackagesPass(nodeModules => transaction.snapshot([nodeModules]))
                  for (const contribution of rootContributions) {
                    throwIfProviderOutputAborted(controller.signal)
                    await contribution.write({
                      addVercelRuntimePackages: request => vercelRuntimePackages.add(request),
                      readCloudflareState: async options => await readCloudflareProviderDeploymentOutputState(rootDir, options),
                      signal: controller.signal,
                      write: async (writeOptions) => {
                        throwIfProviderOutputAborted(controller.signal)
                        await writeProviderDeploymentOutputsNow({ ...writeOptions, bundleDefines: { ...bundleDefines, ...writeOptions.bundleDefines } }, controller.signal, transaction)
                      },
                    })
                    throwIfProviderOutputAborted(controller.signal)
                  }
                  await vercelRuntimePackages.copy(controller.signal)
                  throwIfProviderOutputAborted(controller.signal)
                  ready()
                  const rollback = await rootDecision
                  if (rollback !== undefined) throw rollback
                  throwIfProviderOutputAborted(controller.signal)
                }
                catch (error) {
                  controller.abort(error)
                  rejectReady(error)
                  throw error
                }
              }, { snapshotInitialRoots: rootContributions.some(contribution => contribution.owner !== "kv") })
            })
            void write.catch(rejectReady)
            return { readiness, write }
          })
          const readiness = await Promise.allSettled(roots.map(root => root.readiness))
          const failedRoot = readiness.find((result): result is PromiseRejectedResult => result.status === "rejected")
          if (failedRoot) {
            decideRoots(failedRoot.reason)
            await settleWrites(roots.map(root => root.write))
          }
          try {
            await catalog.prepareDeploymentContributions(contributions)
            throwIfProviderOutputAborted(controller.signal)
          }
          catch (error) {
            decideRoots(error)
            await settleWrites(roots.map(root => root.write))
            throw error
          }
          catalog.commitDeploymentContributions(contributions)
          state.generations.clear()
          decideRoots(undefined)
          await settleWrites(roots.map(root => root.write))
          await catalog.completeDeploymentContributions(contributions)
        }
        catch (error) {
          if (state.rollback) catalog.rollbackDeploymentContributions(contributions)
          else await catalog.completeDeploymentContributions(contributions, error)
          throw error
        }
        finally {
          state.generations.clear()
        }
      }
    }
    finally {
      options.signal?.removeEventListener("abort", abort)
    }
  })()
  const active = { controller, promise: finalization, state }
  providerDeploymentOutputFinalizations.set(catalog, active)
  try {
    await finalization
  }
  finally {
    if (providerDeploymentOutputFinalizations.get(catalog) === active) {
      providerDeploymentOutputFinalizations.delete(catalog)
    }
  }
}

export async function withProviderDeploymentOutputLock<T>(
  rootDir: string,
  operation: (write: (options: ProviderDeploymentOutputOptions) => Promise<void>) => Promise<T>,
): Promise<T> {
  return await withProviderDeploymentOutputRootLock(rootDir, async () => await withProviderDeploymentOutputRootTransaction(
    rootDir,
    async transaction => await operation(async options => await writeProviderDeploymentOutputsNow(options, undefined, transaction)),
  ))
}

export async function writeProviderDeploymentOutputs(options: ProviderDeploymentOutputOptions): Promise<void> {
  await withProviderDeploymentOutputLock(options.rootDir, async write => await write(options))
}

import { writeQueueTypes } from "../registry-types.ts"
import { readFileSync } from "node:fs"
import { mkdir, readdir, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, resolve } from "node:path"

import { parseDuration } from "@vite-hub/runtime"
import { computePackageDir, createImportPath, resolveRuntimeModule as resolveRuntimeFromPkg } from "@vite-hub/internal/build/paths"
import { viteHubGeneratedCodeDir } from "@vite-hub/internal/build/vite"
import type { ViteHubGeneratedOwner } from "@vite-hub/internal/build/vite"
import { createRuntimeRegistryContents, writeFileIfChanged } from "@vite-hub/internal/definition-catalog"

import { defaultLocalQueueBase, normalizeQueueOptions } from "../config.ts"
import { isQueueBatchTimeout, isQueueConcurrency, isQueueDeadLetter, isQueueMaxBatchSize, isQueueRetryDelay } from "../definition.ts"
import { discoverQueueDefinitions } from "../discovery.ts"
import { getCloudflareQueueBindingName } from "../integrations/cloudflare.ts"
import { getNetlifyQueueEventName } from "../integrations/netlify.ts"
import { getVercelQueueTopicName } from "../integrations/vercel.ts"
import { getCloudflareQueueName } from "./cloudflare-resource-name.ts"
import { defaultQueueRetries } from "./retries.ts"
import { locatedProperties, resolveExpression } from "./static-bindings.ts"
import type { LocatedProperty } from "./static-bindings.ts"

import type { DiscoveredQueueDefinition, QueueOptions } from "../types.ts"
import type { QueueRuntimeOptions } from "./runtime/types.ts"
import { queueErrorDiagnostics } from "../error-diagnostics.ts"

export const queuePackageName = "@vite-hub/queue"
const productName = "queue"

const generatedRegistryFileName = "registry.mjs"
/** The generated Queue files of an owner, relative to the project root. */
export function queueGeneratedPaths(owner: ViteHubGeneratedOwner = "app") {
  const dir = viteHubGeneratedCodeDir(owner)
  return {
    middleware: `${dir}/nitro/queue/middleware.ts`,
    netlifyConsumer: `${dir}/nitro/queue/netlify.mjs`,
    plugin: `${dir}/nitro/queue/plugin.ts`,
    registryDir: `${dir}/${productName}`,
    testSetup: `${dir}/${productName}/test-setup.mjs`,
    vercelConsumerDir: `${dir}/nitro/queue/vercel`,
  }
}

/** The Nitro route that runs the Netlify Async Workloads deliveries of every Queue Definition. */
export const netlifyQueueConsumerRoute = "/api/vitehub/queues/netlify"
/** The folder of the generated Netlify workload functions, relative to the Nitro root. Netlify reads it as `build.functions`. */
export const netlifyQueueFunctionsDir = ".netlify/v1/vitehub-queue"
export const vercelQueueFunctionEnv = "VITEHUB_VERCEL_QUEUE_FUNCTION"
const vercelQueueConsumerRoutePrefix = "/api/vitehub/queues/vercel"
const packageDir = computePackageDir(import.meta.url)
const packageRequire = createRequire(resolve(packageDir, "package.json"))
const resolvePackageDependency = (specifier: string) => packageRequire.resolve(specifier)

function resolveVercelDependency(specifier: "@vercel/functions" | "@vercel/queue") {
  try {
    return packageRequire.resolve(specifier)
  }
  catch (cause) {
    throw queueErrorDiagnostics.QUEUE_VERCEL_SDK_UNAVAILABLE({ cause })
  }
}
function resolveNetlifyDependency(pluginFile: string) {
  try {
    return createRequire(pluginFile).resolve("@netlify/async-workloads")
  }
  catch (cause) {
    throw queueErrorDiagnostics.QUEUE_NETLIFY_SDK_UNAVAILABLE({ cause })
  }
}
const resolveRuntimeModule = (modulePath: string) => resolveRuntimeFromPkg(packageDir, modulePath)

export type NormalizedQueueOptions = false | NonNullable<ReturnType<typeof normalizeQueueOptions>>

export interface CloudflareQueueBindings {
  consumers: CloudflareQueueConsumer[]
  producers: Array<{ binding: string, queue: string }>
}

/** One Nitro route that Vercel calls for one Queue Definition. */
export interface VercelQueueConsumerRoute {
  /** Stable Vercel consumer group name. */
  consumer: string
  /** Generated Nitro handler, relative to the project root. */
  handler: string
  name: string
  route: string
  topic: string
}

/** How the generated server reaches the app's Database, for the postgres provider. */
export interface QueueDatabaseIntegration {
  /** The module that exports the app's `databases`. Defaults to `@vite-hub/database/runtime/registry`. */
  import?: string
  /** The Default Database is on Postgres, as the Database integration resolved it. */
  postgres?: boolean
  /**
   * The app has a Default Database, on any dialect. Cloudflare stores `idempotencyKey` values in it, and
   * `send({ transaction })` keeps jobs in its outbox until the commit.
   */
  default?: boolean
}

export const defaultQueueDatabaseImport = "@vite-hub/database/runtime/registry"
const standaloneDatabaseImport = "@vite-hub/database"

function resolveOutputQueueConfig(queue: QueueOptions | undefined, hosting: string, postgresDatabase: boolean): NormalizedQueueOptions {
  if (typeof queue === "undefined") return false
  return normalizeQueueOptions(queue, { hosting, postgresDatabase }) || false
}

function resolveRuntimeQueueConfig(queueConfig: false | QueueRuntimeOptions, development: boolean, rootDir: string): false | QueueRuntimeOptions {
  if (!development || queueConfig === false) return queueConfig
  if (queueConfig.driver === "local") return { ...queueConfig, development }
  return {
    base: resolve(rootDir, defaultLocalQueueBase),
    ...(queueConfig.cache === undefined ? {} : { cache: queueConfig.cache }),
    ...(queueConfig.defaultDatabase ? { defaultDatabase: true } : {}),
    development,
    driver: "local",
    rules: queueConfig.driver,
  }
}

function createCloudflareQueueDefinitionNames(definitions: DiscoveredQueueDefinition[], namePrefix = ""): Record<string, string> {
  const names = new Map<string, DiscoveredQueueDefinition>()
  for (const definition of definitions) {
    const physicalName = getCloudflareQueueName(definition.name, namePrefix)
    const existing = names.get(physicalName)
    if (existing) {
      throw queueErrorDiagnostics.QUEUE_NAME_COLLISION({ first: existing.name, resolved: physicalName, second: definition.name })
    }
    names.set(physicalName, definition)
  }
  return Object.fromEntries([...names].map(([physicalName, definition]) => [physicalName, definition.name]))
}

type QueueModuleScanner = typeof import("@vite-hub/internal/build/scan-module")

/** The Queue options that the build reads from a Definition file to configure the host. */
export interface QueueBuildOptions {
  concurrency?: number
  deadLetter?: string
  maxBatchSize?: number
  maxBatchTimeoutSeconds?: number
  retriesDelaySeconds?: number
  retriesLimit?: number
}

export type CloudflareQueueConsumer = {
  dead_letter_queue?: string
  max_batch_size?: number
  max_batch_timeout?: number
  max_concurrency?: number
  max_retries?: number
  queue: string
  retry_delay?: number
}

function readLiteral<T>(scanner: QueueModuleScanner, properties: LocatedProperty[], key: string, valid: (value: unknown) => value is T, exported: boolean, invalid: () => never): T | undefined {
  const property = properties.findLast(candidate => candidate.key === key)
  if (!property) return undefined
  const value = property.value && resolveExpression(scanner, property.value)?.node
  if (!exported || property.node.type !== "Property" || property.node.kind !== "init" || property.node.method
    || value?.type !== "Literal" || !valid(value.value)) return invalid()
  return value.value
}

function isQueueRetriesLimit(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100
}

/**
 * Reads `concurrency`, `maxBatchSize`, and `retries.limit` from a default-exported Queue Definition. The Cloudflare
 * consumer and the Vercel trigger are configured at build time, so the build fails when it cannot prove a value. A value
 * can be a literal, or a constant that holds one: a top-level `const` of the file, or an export of a file that it
 * imports with a relative path. The options and `retries` can be such constants too, or spread from them. The build
 * fails on a computed key, on a value that comes from a call, a package, or a variable that is not a `const`, and on the
 * option of a `defineQueue()` call that is not the default export.
 */
export function readQueueBuildOptions(file: string, scanner: QueueModuleScanner): QueueBuildOptions {
  const { argumentExpression, defaultExportExpression, findCalls, scanModule } = scanner
  const module = scanModule(readFileSync(file, "utf8"), file)
  const unreadable = (): never => {
    throw queueErrorDiagnostics.QUEUE_BUILD_OPTIONS_UNREADABLE({ where: file })
  }
  const invalidConcurrency = (): never => {
    throw queueErrorDiagnostics.QUEUE_CONCURRENCY_INVALID({ where: file })
  }
  const invalidBatchSize = (): never => {
    throw queueErrorDiagnostics.QUEUE_MAX_BATCH_SIZE_INVALID({ where: file })
  }
  const invalidBatchTimeout = (): never => {
    throw queueErrorDiagnostics.QUEUE_BATCH_TIMEOUT_INVALID({ where: file })
  }
  const invalidDeadLetter = (): never => {
    throw queueErrorDiagnostics.QUEUE_DEAD_LETTER_INVALID({ where: file })
  }
  const invalidRetriesDelay = (): never => {
    throw queueErrorDiagnostics.QUEUE_RETRIES_DELAY_INVALID({ where: file })
  }
  const invalidRetries = (): never => {
    throw queueErrorDiagnostics.QUEUE_RETRIES_LIMIT_INVALID({ where: file })
  }
  const exported = defaultExportExpression(module)
  const names = new Set(["defineQueue"])
  for (const statement of module.program.body) {
    if (statement.type !== "ImportDeclaration") continue
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportSpecifier" && specifier.imported.type === "Identifier" && specifier.imported.name === "defineQueue") {
        names.add(specifier.local.name)
      }
    }
  }
  const options: QueueBuildOptions = {}
  const calls = findCalls(module, names)
  const definitions = calls.map((call) => {
    const argument = argumentExpression(call.arguments[0])
    return { options: argument && resolveExpression(scanner, { module, node: argument }), exported: call === exported }
  })
  if (exported?.type === "ObjectExpression") definitions.push({ options: { module, node: exported }, exported: true })
  for (const definition of definitions) {
    if (definition.options?.node.type !== "ObjectExpression") return unreadable()
    const properties = locatedProperties(scanner, { module: definition.options.module, node: definition.options.node })
    if (!properties) return unreadable()
    const concurrency = readLiteral(scanner, properties, "concurrency", isQueueConcurrency, definition.exported, invalidConcurrency)
    if (concurrency !== undefined) options.concurrency = concurrency
    const maxBatchSize = readLiteral(scanner, properties, "maxBatchSize", isQueueMaxBatchSize, definition.exported, invalidBatchSize)
    if (maxBatchSize !== undefined) options.maxBatchSize = maxBatchSize
    const batchTimeout = readLiteral(scanner, properties, "maxBatchTimeout", isQueueBatchTimeout, definition.exported, invalidBatchTimeout)
    if (batchTimeout !== undefined) options.maxBatchTimeoutSeconds = parseDuration(batchTimeout) / 1000
    const deadLetter = readLiteral(scanner, properties, "deadLetter", isQueueDeadLetter, definition.exported, invalidDeadLetter)
    if (deadLetter !== undefined) options.deadLetter = deadLetter
    const retries = properties.findLast(candidate => candidate.key === "retries")
    if (!retries) continue
    const retriesObject = retries.value && resolveExpression(scanner, retries.value)
    if (retries.node.type !== "Property" || retries.node.kind !== "init" || retries.node.method || retriesObject?.node.type !== "ObjectExpression") return invalidRetries()
    const retryProperties = locatedProperties(scanner, { module: retriesObject.module, node: retriesObject.node })
    if (!retryProperties) return invalidRetries()
    const limit = readLiteral(scanner, retryProperties, "limit", isQueueRetriesLimit, definition.exported, invalidRetries)
    if (limit !== undefined) options.retriesLimit = limit
    const retryDelay = readLiteral(scanner, retryProperties, "delay", isQueueRetryDelay, definition.exported, invalidRetriesDelay)
    if (retryDelay !== undefined) options.retriesDelaySeconds = parseDuration(retryDelay) / 1000
  }
  if (!definitions.some(definition => definition.exported)) return unreadable()
  return options
}

/** Reads the build options of every Queue Definition, in order. */
export async function readQueueDefinitionsBuildOptions(definitions: DiscoveredQueueDefinition[]): Promise<QueueBuildOptions[]> {
  const scanner = await import("@vite-hub/internal/build/scan-module")
  return definitions.map(definition => readQueueBuildOptions(definition.handler, scanner))
}

function cloudflareQueueConsumer(queue: string, { concurrency, deadLetter, maxBatchSize, maxBatchTimeoutSeconds, retriesDelaySeconds, retriesLimit }: QueueBuildOptions, namePrefix: string): CloudflareQueueConsumer {
  return {
    ...(deadLetter === undefined ? {} : { dead_letter_queue: getCloudflareQueueName(deadLetter, namePrefix) }),
    ...(maxBatchSize === undefined ? {} : { max_batch_size: maxBatchSize }),
    ...(maxBatchTimeoutSeconds === undefined ? {} : { max_batch_timeout: maxBatchTimeoutSeconds }),
    ...(concurrency === undefined ? {} : { max_concurrency: 1 }),
    ...(retriesLimit === undefined ? {} : { max_retries: retriesLimit }),
    queue,
    ...(retriesDelaySeconds === undefined ? {} : { retry_delay: retriesDelaySeconds }),
  }
}

/** The Vercel queue trigger of one consumer: `maxDeliveries` stops a job after its last retry, and `maxConcurrency` limits the queue in the deployment. */
export function createVercelQueueTrigger(consumer: string, topic: string, { concurrency, retriesLimit = defaultQueueRetries.limit }: QueueBuildOptions) {
  return {
    consumer,
    ...(concurrency === undefined ? {} : { maxConcurrency: concurrency }),
    maxDeliveries: retriesLimit + 1,
    topic,
    type: "queue/v2beta" as const,
  }
}

export async function createCloudflareQueueBindings(definitions: DiscoveredQueueDefinition[], namePrefix = ""): Promise<CloudflareQueueBindings | undefined> {
  if (!definitions.length) {
    return undefined
  }

  createCloudflareQueueDefinitionNames(definitions, namePrefix)
  const options = await readQueueDefinitionsBuildOptions(definitions)
  for (const [index, { deadLetter }] of options.entries()) {
    if (deadLetter !== undefined && !definitions.some(definition => definition.name === deadLetter)) {
      throw queueErrorDiagnostics.QUEUE_DEAD_LETTER_INVALID({ where: definitions[index]!.handler })
    }
  }
  return {
    consumers: definitions.map((definition, index) => cloudflareQueueConsumer(getCloudflareQueueName(definition.name, namePrefix), options[index]!, namePrefix)),
    producers: definitions.map(definition => ({
      binding: getCloudflareQueueBindingName(definition.name),
      queue: getCloudflareQueueName(definition.name, namePrefix),
    })),
  }
}

function renderNitroPlugin(pluginFile: string, registryFile: string, queueConfig: false | QueueRuntimeOptions, cloudflareQueues: boolean, queueDefinitions: Record<string, string>, development: boolean, databaseImport: string, idempotencyImport: string, outbox: boolean) {
  const cloudflareRuntime = queueConfig !== false && queueConfig.driver === "cloudflare"
  const vercelRuntime = queueConfig !== false && queueConfig.driver === "vercel"
  const netlifyRuntime = queueConfig !== false && queueConfig.driver === "netlify"
  const localRuntime = queueConfig !== false && queueConfig.driver === "local"
  const postgresRuntime = queueConfig !== false && queueConfig.driver === "postgres"
  const postgresDatabase = queueConfig !== false && queueConfig.driver === "postgres" ? queueConfig.database : undefined
  const cloudflare = cloudflareQueues && cloudflareRuntime
  const cloudflareGlobals = cloudflareRuntime && !development
  const cloudflareIdempotency = cloudflareRuntime && queueConfig.defaultDatabase
  const databaseImports = [...(outbox ? ["useOutbox"] : []), ...(cloudflareIdempotency ? ["withIdempotency"] : [])]
  const runtimeClientFactory = cloudflareRuntime
    ? "createCloudflareQueueRuntimeClient"
    : vercelRuntime
      ? "createVercelQueueRuntimeClient"
      : netlifyRuntime
        ? "createNetlifyQueueRuntimeClient"
        : localRuntime
        ? "createLocalQueueRuntimeClient"
        : postgresRuntime
          ? "createPostgresQueueRuntimeClient"
          : undefined
  return [
    "import { definePlugin } from 'nitro'",
    ...(vercelRuntime ? [`import * as __vitehubVercelQueue from ${JSON.stringify(createImportPath(pluginFile, resolveVercelDependency("@vercel/queue")))}`] : []),
    ...(netlifyRuntime ? [`import * as __vitehubNetlifyQueue from ${JSON.stringify(createImportPath(pluginFile, resolveNetlifyDependency(pluginFile)))}`] : []),
    ...(cloudflareGlobals ? ["import * as vitehubCloudflareWorkers from 'cloudflare:workers'"] : []),
    ...(cloudflare ? [`import { createQueueCloudflareWorker } from ${JSON.stringify(createImportPath(pluginFile, resolveRuntimeModule("internal/runtime/cloudflare-vite")))}`] : []),
    ...(cloudflareRuntime ? [`import { createCloudflareQueueRuntimeClient } from ${JSON.stringify(createImportPath(pluginFile, resolveRuntimeModule("internal/runtime/cloudflare-client")))}`] : []),
    ...(localRuntime ? [`import { closeLocalQueues, createLocalQueueRuntimeClient, startLocalQueue } from ${JSON.stringify(createImportPath(pluginFile, resolveRuntimeModule("internal/runtime/local-client")))}`] : []),
    ...(netlifyRuntime ? [`import { createNetlifyQueueRuntimeClient } from ${JSON.stringify(createImportPath(pluginFile, resolveRuntimeModule("internal/runtime/netlify-client")))}`] : []),
    ...(postgresRuntime ? [`import { closePostgresQueues, createPostgresQueueRuntimeClient, readQueueWorkers, startPostgresQueue } from ${JSON.stringify(createImportPath(pluginFile, resolveRuntimeModule("internal/runtime/postgres-client")))}`] : []),
    ...(vercelRuntime ? [`import { createVercelQueueRuntimeClient } from ${JSON.stringify(createImportPath(pluginFile, resolveRuntimeModule("internal/runtime/vercel-client")))}`] : []),
    ...(databaseImports.length > 0 ? [`import { ${databaseImports.join(", ")} } from ${JSON.stringify(idempotencyImport)}`] : []),
    `import { setQueueRuntimeConfig, setQueueRuntimeEventDefaults, ${cloudflareIdempotency ? "setQueueRuntimeIdempotency, " : ""}${outbox ? "setQueueRuntimeOutbox, " : ""}setQueueRuntimeRegistry } from ${JSON.stringify(createImportPath(pluginFile, resolveRuntimeModule("internal/runtime/state")))}`,
    `import queueRegistry from ${JSON.stringify(createImportPath(pluginFile, registryFile))}`,
    "",
    ...(cloudflareGlobals ? ["const { env: vitehubEnv, waitUntil: vitehubWaitUntil } = vitehubCloudflareWorkers as unknown as { env: Record<string, unknown>, waitUntil(promise: Promise<unknown>): void }", ""] : []),
    ...(vercelRuntime ? ["globalThis.__vitehubVercelQueue = __vitehubVercelQueue", ""] : []),
    ...(netlifyRuntime ? ["globalThis.__vitehubNetlifyQueue = __vitehubNetlifyQueue", ""] : []),
    `const queueConfig = ${JSON.stringify(queueConfig, null, 2)}`,
    ...(postgresRuntime ? ["const queueWorkers = readQueueWorkers()"] : []),
    ...(cloudflare ? [`const queueDefinitions = ${JSON.stringify(queueDefinitions, null, 2)}`, "const queueWorker = createQueueCloudflareWorker({ definitions: queueDefinitions, queue: queueConfig, registry: queueRegistry })"] : []),
    "",
    `export default definePlugin((${cloudflare || localRuntime || postgresRuntime ? "nitro" : ""}) => {`,
    `  setQueueRuntimeConfig(queueConfig${runtimeClientFactory ? `, ${runtimeClientFactory}` : ""})`,
    "  setQueueRuntimeRegistry(queueRegistry)",
    ...(cloudflareIdempotency ? ['  setQueueRuntimeIdempotency((key, send, options) => withIdempotency(key, send, { ttl: options?.ttl ?? "1d" }))'] : []),
    ...(outbox ? ["  setQueueRuntimeOutbox(() => useOutbox())"] : []),
    ...(cloudflareGlobals ? ["  setQueueRuntimeEventDefaults({ env: vitehubEnv, waitUntil: vitehubWaitUntil })"] : []),
    ...(cloudflare ? ["  nitro.hooks.hook('cloudflare:queue', ({ batch, context, env }) => queueWorker.queue(batch, env, context))"] : []),
    ...(localRuntime ? ["  startLocalQueue(queueConfig)", "  nitro.hooks.hook('close', closeLocalQueues)"] : []),
    ...(postgresRuntime ? [
      postgresDatabase
        ? `  startPostgresQueue(queueConfig, () => import(${JSON.stringify(databaseImport)}).then(module => module.databases), queueWorkers)`
        : "  startPostgresQueue(queueConfig, undefined, queueWorkers)",
      "  nitro.hooks.hook('close', closePostgresQueues)",
    ] : []),
    "})",
    "",
  ].join("\n")
}

function renderNitroMiddleware(middlewareFile: string, queueConfig: NormalizedQueueOptions, hasDefinitions: boolean, development: boolean) {
  const cloudflare = queueConfig !== false && queueConfig.driver === "cloudflare"
  const cloudflareGlobals = cloudflare && !development
  const vercel = hasDefinitions && queueConfig !== false && queueConfig.driver === "vercel"
  return [
    "import { defineMiddleware } from 'nitro'",
    ...(vercel ? [`import { waitUntil as vitehubWaitUntil } from ${JSON.stringify(createImportPath(middlewareFile, resolveVercelDependency("@vercel/functions")))}`] : []),
    ...(cloudflareGlobals ? ["import * as vitehubCloudflareWorkers from 'cloudflare:workers'"] : []),
    `import { runWithQueueRequestEvent } from ${JSON.stringify(createImportPath(middlewareFile, resolveRuntimeModule("internal/runtime/state")))}`,
    "",
    ...(cloudflareGlobals ? ["const { env: vitehubEnv, waitUntil: vitehubWaitUntil } = vitehubCloudflareWorkers as unknown as { env: Record<string, unknown>, waitUntil(promise: Promise<unknown>): void }", ""] : []),
    "export default defineMiddleware((event, next) => {",
    ...(cloudflare ? ["  const runtimeEvent = event as any"] : []),
    ...(vercel ? ["  Object.assign(event, { waitUntil: vitehubWaitUntil })"] : []),
    ...(cloudflare ? [`  Object.assign(event, { env: runtimeEvent.env ?? runtimeEvent.context?.cloudflare?.env ?? runtimeEvent.context?._platform?.cloudflare?.env ?? runtimeEvent.req?.runtime?.cloudflare?.env${cloudflareGlobals ? " ?? vitehubEnv, waitUntil: vitehubWaitUntil" : ""} })`] : []),
    "  return runWithQueueRequestEvent(event, next)",
    "})",
    "",
  ].join("\n")
}

/** Writes the generated Queue integration and returns the Queue config that its Nitro plugin uses. */
export async function writeQueueNitroIntegration(rootDir: string, queue: QueueOptions | undefined, hosting: string, cloudflareQueues = true, definitions: DiscoveredQueueDefinition[] = discoverQueueDefinitions({ rootDir }), development = false, importBase: string = queuePackageName, database: QueueDatabaseIntegration = {}, owner: ViteHubGeneratedOwner = "app"): Promise<NormalizedQueueOptions> {
  const paths = queueGeneratedPaths(owner)
  await writeQueueTypes(rootDir, definitions, importBase)
  const generatedDir = resolve(rootDir, paths.registryDir)
  const registryFile = resolve(generatedDir, generatedRegistryFileName)
  const pluginFile = resolve(rootDir, paths.plugin)
  const middlewareFile = resolve(rootDir, paths.middleware)
  const queueConfig = resolveOutputQueueConfig(typeof queue === "undefined" ? {} : queue, hosting, database.postgres === true)
  const queueDefinitions = cloudflareQueues && queueConfig !== false && queueConfig.driver === "cloudflare"
    ? createCloudflareQueueDefinitionNames(definitions, queueConfig.namePrefix)
    : {}
  const hasCloudflareDatabase = queueConfig !== false && queueConfig.driver === "cloudflare" && database.default === true
  const configWithDatabase = hasCloudflareDatabase ? { ...queueConfig, defaultDatabase: true } : queueConfig
  const runtimeConfig = resolveRuntimeQueueConfig(configWithDatabase, development, rootDir)
  const idempotencyImport = importBase === "vite-hub/queue" ? "vite-hub/database" : standaloneDatabaseImport
  await Promise.all([
    mkdir(dirname(pluginFile), { recursive: true }),
    mkdir(generatedDir, { recursive: true }),
  ])
  const netlifyConsumerFile = resolve(rootDir, paths.netlifyConsumer)
  const netlifyConsumer = queueConfig !== false && queueConfig.driver === "netlify" && definitions.length > 0
  if (!netlifyConsumer) await rm(netlifyConsumerFile, { force: true })
  const vercelConsumerDir = resolve(rootDir, paths.vercelConsumerDir)
  const vercelConsumers = queueConfig !== false && queueConfig.driver === "vercel" ? createVercelQueueConsumerRoutes(definitions, owner) : []
  const vercelConsumerFiles = new Set(vercelConsumers.map((consumer) => resolve(rootDir, consumer.handler)))
  const staleVercelConsumerFiles = (await readdir(vercelConsumerDir).catch(() => []))
    .map((name) => resolve(vercelConsumerDir, name))
    .filter((file) => !vercelConsumerFiles.has(file))
  await Promise.all(staleVercelConsumerFiles.map((file) => rm(file, { force: true, recursive: true })))
  await Promise.all([
    writeFileIfChanged(registryFile, createRuntimeRegistryContents(registryFile, definitions)),
    writeFileIfChanged(pluginFile, renderNitroPlugin(pluginFile, registryFile, runtimeConfig, cloudflareQueues, queueDefinitions, development, database.import ?? defaultQueueDatabaseImport, idempotencyImport, runtimeConfig !== false && database.default === true)),
    writeFileIfChanged(middlewareFile, renderNitroMiddleware(middlewareFile, runtimeConfig, definitions.length > 0, development)),
    ...(netlifyConsumer ? [writeFileIfChanged(netlifyConsumerFile, renderNetlifyQueueConsumerHandler(netlifyConsumerFile))] : []),
    ...vercelConsumers.map(async (consumer) => {
      const file = resolve(rootDir, consumer.handler)
      await writeFileIfChanged(file, renderVercelQueueConsumerHandler(file, consumer))
    }),
    ...(process.env.VITEST ? [writeFileIfChanged(resolve(rootDir, paths.testSetup), [
      `import { setQueueRuntimeConfig, setQueueRuntimeRegistry } from ${JSON.stringify(createImportPath(resolve(rootDir, paths.testSetup), resolveRuntimeModule("internal/runtime/state")))}`,
      `import registry from "./${generatedRegistryFileName}"`,
      `setQueueRuntimeConfig(${JSON.stringify(configWithDatabase)})`,
      "setQueueRuntimeRegistry(registry)",
      "",
    ].join("\n"))] : []),
  ])
  return queueConfig
}

function sanitizeVercelConsumerName(functionPath: string) {
  let result = ""
  for (const char of functionPath) {
    if (char === "_") {
      result += "__"
    } else if (char === "/") {
      result += "_S"
    } else if (char === ".") {
      result += "_D"
    } else if (/[A-Za-z0-9-]/.test(char)) {
      result += char
    } else {
      result += `_${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`
    }
  }
  return result
}

/**
 * Maps each Queue Definition to a Nitro route with a Vercel queue trigger.
 * The consumer name keeps the function path of earlier ViteHub releases, so a redeploy keeps the Vercel consumer group.
 */
export function createVercelQueueConsumerRoutes(definitions: DiscoveredQueueDefinition[], owner: ViteHubGeneratedOwner = "app"): VercelQueueConsumerRoute[] {
  const { vercelConsumerDir } = queueGeneratedPaths(owner)
  const routes = new Map<string, DiscoveredQueueDefinition>()
  return definitions.map((definition) => {
    const segments = definition.name.replace(/[^a-z0-9/_-]+/gi, "_").split("/")
    const route = `${vercelQueueConsumerRoutePrefix}/${segments.join("/")}`
    const existing = routes.get(route)
    if (existing) {
      throw queueErrorDiagnostics.QUEUE_NAME_COLLISION({ first: existing.name, resolved: route, second: definition.name })
    }
    routes.set(route, definition)
    const consumer = sanitizeVercelConsumerName(`${route.slice(1)}.func`)
    return {
      consumer,
      handler: `${vercelConsumerDir}/${consumer}.mjs`,
      name: definition.name,
      route,
      topic: getVercelQueueTopicName(definition.name),
    }
  })
}

function renderVercelQueueConsumerHandler(file: string, { consumer, name }: VercelQueueConsumerRoute) {
  return [
    `import { handleHostedVercelQueueCallback } from ${JSON.stringify(createImportPath(file, resolveRuntimeModule("runtime/hosted")))}`,
    `import { loadQueueDefinition, missingQueueDefinitionError } from ${JSON.stringify(createImportPath(file, resolveRuntimeModule("internal/runtime/state")))}`,
    "",
    `const name = ${JSON.stringify(name)}`,
    `const isConsumerFunction = process.env.${vercelQueueFunctionEnv} === ${JSON.stringify(consumer)}`,
    "",
    "export default {",
    "  async fetch(request) {",
    "    if (!isConsumerFunction) return new Response(null, { status: 404 })",
    "    const definition = await loadQueueDefinition(name)",
    "    if (!definition) throw missingQueueDefinitionError(name)",
    "    return await handleHostedVercelQueueCallback(request, name, definition)",
    "  },",
    "}",
    "",
  ].join("\n")
}

function renderNetlifyQueueConsumerHandler(file: string) {
  return [
    `import { handleHostedNetlifyQueueRequest } from ${JSON.stringify(createImportPath(file, resolveRuntimeModule("runtime/hosted-netlify")))}`,
    "",
    "export default { fetch: handleHostedNetlifyQueueRequest }",
    "",
  ].join("\n")
}

/** One generated Netlify Async Workloads function, which forwards the deliveries of one Queue Definition to Nitro. */
export interface NetlifyQueueWorkload {
  event: string
  /** The file name in `netlifyQueueFunctionsDir`. Netlify names the function after it. */
  file: string
  name: string
}

/** Maps each Queue Definition to its Async Workloads event and its workload function. */
export function createNetlifyQueueWorkloads(definitions: DiscoveredQueueDefinition[]): NetlifyQueueWorkload[] {
  return definitions.map((definition) => {
    const event = getNetlifyQueueEventName(definition.name)
    return { event, file: `${event}.mjs`, name: definition.name }
  })
}

/**
 * Renders one workload function. The Async Workloads build step finds it by the literal `export const
 * asyncWorkloadConfig`, and its router imports that config, so the file imports only `@netlify/async-workloads`.
 */
export function renderNetlifyQueueWorkload({ event, name }: NetlifyQueueWorkload, route: string, { retriesLimit = defaultQueueRetries.limit }: QueueBuildOptions): string {
  return [
    "import { asyncWorkloadFn, ErrorDoNotRetry, ErrorRetryAfterDelay } from \"@netlify/async-workloads\"",
    "",
    `const queue = ${JSON.stringify(name)}`,
    "",
    "export default asyncWorkloadFn(async (event) => {",
    `  const response = await fetch(new URL(${JSON.stringify(route)}, event.request.url), {`,
    "    body: JSON.stringify({ attempt: event.attempt, data: event.eventData, id: event.eventId, queue }),",
    "    headers: { authorization: event.request.headers.get(\"authorization\") ?? \"\", \"content-type\": \"application/json\" },",
    "    method: \"POST\",",
    "  })",
    "  const result = response.ok ? await response.json().catch(() => undefined) : undefined",
    "  if (result?.outcome === \"done\") return",
    "  if (result?.outcome === \"retry\") throw new ErrorRetryAfterDelay({ forceDelayTime: true, message: `[vitehub] Queue \"${queue}\" retries the job.`, retryDelay: Math.max(1, Number(result.delayMs) || 0) })",
    "  if (result?.outcome === \"fail\") throw new ErrorDoNotRetry(String(result.message))",
    "  throw new Error(`[vitehub] The Queue route answered ${response.status} for \"${queue}\".`)",
    "})",
    "",
    `export const asyncWorkloadConfig = ${JSON.stringify({ events: [event], maxRetries: retriesLimit })}`,
    "",
  ].join("\n")
}

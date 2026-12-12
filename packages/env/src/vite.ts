import { describeServerEnv } from "./server.ts"
import { createHash, randomBytes } from "node:crypto"
import { chmod, mkdir, open, readFile, rename, stat, unlink, writeFile } from "node:fs/promises"
import { dirname, isAbsolute, relative, resolve, win32 } from "node:path"

import { ownModule } from "@vite-hub/internal/build/paths"
import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { readViteHubSecret } from "@vite-hub/internal/secret"
import { loadAllEnv } from "@vite-hub/internal/vite-stage"
import type { DeploymentEnvContribution } from "@vite-hub/internal/build/deployment-plan-output"
import {
  collectServerEnv,
  createNoExternalAddition,
  createViteHubEnvImportAliases,
  isServerEnvironment,
  PACKAGE_SERVER_ENV_FIELD,
  resolveViteHubProjectRoot,
  VITEHUB_ENV_PUBLIC_ID,
  VITEHUB_ENV_SERVER_ID,
  viteHubEnvAmbientTypesPath,
  viteHubEnvDescriptionModulePath,
  viteHubEnvPublicModulePath,
  viteHubEnvPublicModuleTypesPath,
  viteHubEnvServerModulePath,
  viteHubEnvServerModuleTypesPath,
  viteHubGeneratedOwner,
} from "@vite-hub/internal/build/vite"
import type { ViteHubGeneratedOwner } from "@vite-hub/internal/build/vite"
import MagicString from "magic-string"
import { loadEnv } from "vite"

import { createEnvCliContributor } from "./cli.ts"
import { formatDiagnostics } from "./core/diagnostics.ts"
import { env, runtimeValueSchema } from "./core/declarations.ts"
import { createRuntimeRegistry, createSourceContext, markBuiltInServerEnv, markPackageServerEnv, resolveBuildConfig, resolveEnvEntries, validateEnvConfigShape } from "./core/resolve.ts"

export { buildEnvVariableNames, deploymentServerEnvRegistry } from "./core/resolve.ts"
import { parseSchema } from "./schema.ts"
import {
  isRuntimeEnvEntry as isEnvEntry,
  isRuntimeLiteralEntry as isLiteralEntry,
  isRuntimeProviderEntry as isProviderEntry,
  runtimeRegistryEntries,
} from "./core/registry.ts"
import { envValueTypeName, stringValueSchema } from "./core/values.ts"

export { createRuntimeRegistry as createRuntimeEnvRegistry } from "./core/resolve.ts"
export { envSchema } from "./env-schema/index.ts"
export type { EnvSchemaOptions } from "./env-schema/index.ts"

import type {
  EnvDeclarations,
  EnvOptions,
  EnvRuntimeConfigOptions,
  EnvRuntimeImportSpecifiers,
  EnvRuntimeRegistry,
  EnvRuntimeRegistryValue,
} from "./types.ts"
import type { ViteHubCliContributor } from "@vite-hub/internal/cli"
import type { OperationContributionEntry } from "@vite-hub/internal/operations"
import type { Plugin, UserConfig } from "vite"
import { envErrorDiagnostics } from "./error-diagnostics.ts"

export const ENV_VITE_PLUGIN_NAME = "@vite-hub/env/vite"
const envNoExternal = createNoExternalAddition("@vite-hub/env")

export const ENV_PUBLIC_ID: typeof VITEHUB_ENV_PUBLIC_ID = VITEHUB_ENV_PUBLIC_ID
export const ENV_SERVER_ID: typeof VITEHUB_ENV_SERVER_ID = VITEHUB_ENV_SERVER_ID

const ENV_DESCRIPTION_ID = "#vitehub/env/description"
const RESOLVED_DESCRIPTION_ID = `\0${ENV_DESCRIPTION_ID}`
const RESOLVED_PUBLIC_ID = "\0virtual:vitehub/env/public"
const RESOLVED_SERVER_ID = `\0${ENV_SERVER_ID}`
const ID_PATTERN = /^#vitehub\/env\/(?:description|public|server)$/
const RESOLVED_ID_PATTERN = /^\0(?:#vitehub\/env\/(?:description|server)|virtual:vitehub\/env\/public)$/
const defaultRuntimeImports = {
  secret: "@vite-hub/env",
  server: "@vite-hub/env/internal/server",
}
let envVitePluginSequence = 0
const developmentSecretLocks = new Map<string, Promise<{ secret: string, generated: boolean, envKey: string }>>()

export { env }

export interface EnvVitePluginAPI {
  createServerEnvRegistry: (declarations: EnvRuntimeConfigOptions | undefined) => EnvRuntimeRegistry
  describeServerEnv: () => ReturnType<typeof describeServerEnv>
  /** `VITEHUB_SECRET`, which `deriveSecret()` and `seal()` read at runtime. Optional here: features that need it say so. */
  deploymentEnv: DeploymentEnvContribution
  getPublicEnv: () => Record<string, unknown>
  getServerEnvRegistry: () => EnvRuntimeRegistry
  onServerEnvRegistry: (handler: (registry: EnvRuntimeRegistry, config: UserConfig) => void) => void
  prepareTypes: (declarations: EnvDeclarations | undefined, viteRoot: string, owner?: ViteHubGeneratedOwner) => Promise<void>
  /** The declarations of this plugin's options, with the Server Env that ViteHub features add to this Vite config. */
  resolveDeclarations: (config: object) => EnvDeclarations | undefined
  resolveProjectRoot: (viteRoot: string) => string
}

function isDeclarationGroup(value: unknown): value is EnvRuntimeConfigOptions {
  return Object.prototype.toString.call(value) === "[object Object]"
    && Reflect.get(Object(value), "kind") !== "env-variable"
}

function mergeDeclarationGroups(base: EnvRuntimeConfigOptions, overrides: EnvRuntimeConfigOptions): EnvRuntimeConfigOptions {
  return {
    ...base,
    ...Object.fromEntries(Object.entries(overrides).map(([key, value]) => {
      const inherited = Object.hasOwn(base, key) ? base[key] : undefined
      return [key, isDeclarationGroup(inherited) && isDeclarationGroup(value) ? mergeDeclarationGroups(inherited, value) : value]
    })),
  }
}

function declarePackageFields(value: unknown): unknown {
  if (!isDeclarationGroup(value)) return value
  if (value.kind === PACKAGE_SERVER_ENV_FIELD) {
    const names: unknown = value.names
    const description: unknown = value.description
    if (!Array.isArray(names) || !names.every(name => typeof name === "string") || typeof description !== "string") return value
    const sourcePatterns = isDeclarationGroup(value.sourcePatterns)
      ? Object.fromEntries(Object.entries(value.sourcePatterns).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
      : undefined
    return markPackageServerEnv(env({ optional: true, secret: value.secret === true, source: env.source(names, { canonical: false }), description }), sourcePatterns)
  }
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, declarePackageFields(field)]))
}

function resolveDeclarations(options: EnvDeclarations, config: object): EnvDeclarations | undefined {
  const contributed: unknown = declarePackageFields(collectServerEnv(config))
  let server = options.server
  if (isDeclarationGroup(contributed)) {
    markBuiltInServerEnv(contributed)
    server = mergeDeclarationGroups(contributed, options.server ?? {})
  }
  if (!options.define && !options.public && !server) return undefined
  return {
    ...(options.define ? { define: options.define } : {}),
    ...(options.public ? { public: options.public } : {}),
    ...(server ? { server } : {}),
  }
}

export type EnvVitePlugin = Plugin & {
  api: EnvVitePluginAPI
  /** Contributes `vitehub env list`, `vitehub env check`, and the `env.inspect` operation. */
  vitehub: { cli: () => ViteHubCliContributor, operations: readonly OperationContributionEntry[] }
}

const operationsModule = ownModule(import.meta.url, "operations")

interface ResolvedEnvState {
  diagnosticsText: string | undefined
  projectRoot: string
  providerModules: Record<string, string>
  schemaModules: Record<string, string>
  publicConfig: Record<string, unknown>
  publicTypes: Record<string, string>
  serverRegistry: EnvRuntimeRegistry
  developmentSecret?: string
  developmentSecretGenerated?: boolean
  developmentSecretEnvKey?: string
}

export interface EnvGeneratedPathOptions {
  projectRoot?: string
  relativeTo?: string
}

export function createEnvImportAliases(options: EnvGeneratedPathOptions = {}): Record<string, string> {
  return createViteHubEnvImportAliases(resolveEnvProjectRoot(options))
}

export function createEnvTypeScriptPaths(options: EnvGeneratedPathOptions = {}): Record<string, string[]> {
  const root = resolveEnvProjectRoot(options)
  const toTypeScriptPath = (path: string) => stripModuleExtension(options.relativeTo ? relative(resolve(options.relativeTo), path) : path)
  return {
    [ENV_PUBLIC_ID]: [toTypeScriptPath(viteHubEnvPublicModulePath(root))],
    [ENV_SERVER_ID]: [toTypeScriptPath(viteHubEnvServerModulePath(root))],
  }
}

/**
 * Returns the declarations that the Vite Integration writes to `.vitehub/types/env.d.ts` for an `env` config: the
 * `PublicEnv` and `ServerEnv` types of `#vitehub/env/public` and `#vitehub/env/server`. A TypeScript host that does
 * not run Vite, such as a test or a docs check, can write them itself.
 */
export function createEnvTypes(config: EnvDeclarations | undefined, options: Pick<EnvOptions, "prefix" | "runtimeImports" | "projectRoot"> = {}): string {
  validateEnvConfigShape(config, "vite")
  const root = resolve(options.projectRoot ?? process.cwd())
  const registry = createRuntimeRegistry(config?.server, { prefix: options.prefix, schemaModules: true })
  return createViteTypes(createPublicTypeEntries(config?.public), registry, resolveRuntimeImports(options.runtimeImports), resolveSchemaModules(registry, root), viteHubEnvAmbientTypesPath(root))
}

export function hubEnv(options: EnvOptions = {}): EnvVitePlugin {
  validateEnvConfigShape(options, "vite")
  let buildPublicConfig: Record<string, unknown> = {}
  let serverRegistry: EnvRuntimeRegistry = {}
  const resolvedStates = new Map<string, ResolvedEnvState>()
  const generatedStateWrites = new Map<string, Promise<void>>()
  const resolvedConfigStates = new WeakMap<object, ResolvedEnvState>()
  const pendingConfigStates = new Map<string, ResolvedEnvState>()
  const configStateKey = `__vitehubEnvState${++envVitePluginSequence}`
  const environmentStateKey = `${configStateKey}Resolved`
  let configStateSequence = 0
  const serverRegistryHandlers = new Set<(registry: EnvRuntimeRegistry, config: UserConfig) => void>()
  const getPublicEnv = () => buildPublicConfig
  const getServerEnvRegistry = () => serverRegistry
  const createServerEnvRegistry = (declarations: EnvRuntimeConfigOptions | undefined) => createRuntimeRegistry(declarations, { prefix: options.prefix, schemaModules: true })
  const resolveProjectRoot = (viteRoot: string) => resolveViteHubProjectRoot(resolve(viteRoot), { projectRoot: options.projectRoot })
  const runtimeImports = resolveRuntimeImports(options.runtimeImports)
  const prepareTypes = async (declarations: EnvDeclarations | undefined, viteRoot: string, owner: ViteHubGeneratedOwner = "app") => {
    const root = resolveProjectRoot(viteRoot)
    const packageRoot = await resolvePackageRoot(viteRoot, root)
    const registry = createServerEnvRegistry(declarations?.server)
    assertConfiguredProviders(registry, resolveProviderModules(options.providers, root))
    await prepareEnvGeneratedTypes(root, packageRoot, declarations?.public, registry, runtimeImports, resolveSchemaModules(registry, root), owner)
  }
  const resolveState = async (config: UserConfig, envConfig: EnvDeclarations | undefined, mode: string, developmentSecret?: string, developmentSecretGenerated?: boolean, developmentSecretEnvKey?: string) => {
    const projectRoot = resolveProjectRoot(config.root || process.cwd())
    const providerModules = resolveProviderModules(options.providers, projectRoot)
    if (!envConfig) {
      return {
        defineValues: {},
        projectRoot,
        state: {
          diagnosticsText: undefined,
          projectRoot,
          providerModules,
          schemaModules: {},
          publicConfig: {},
          publicTypes: {},
          serverRegistry: {},
          developmentSecret,
          developmentSecretGenerated,
          developmentSecretEnvKey,
        } satisfies ResolvedEnvState,
      }
    }

    const loadedEnv = loadAllEnv(loadEnv, mode, projectRoot)
    const context = createSourceContext({
      env: { ...loadedEnv, ...process.env },
      mode: "build",
      rootDir: projectRoot,
    })
    const publicResult = await resolveEnvEntries(envConfig.public, {
      context,
      exposure: "build public",
      prefix: options.prefix,
      section: "env.public",
      timing: "Vite config/dev/build",
    })
    const defineResult = await resolveBuildConfig(envConfig.define, {
      context,
      exposure: "compile-time replacement",
      prefix: options.prefix,
      section: "env.define",
      timing: "Vite transform/build",
    })
    const publicConfig = Object.fromEntries(publicResult.entries.map(entry => [entry.key, entry.value]))
    const registry = createServerEnvRegistry(envConfig.server)
    assertConfiguredProviders(registry, providerModules)
    return {
      defineValues: defineResult.values,
      projectRoot,
      state: {
        diagnosticsText: formatDiagnostics([...publicResult.diagnostics, ...defineResult.diagnostics], options.diagnostics),
        projectRoot,
        providerModules,
        schemaModules: resolveSchemaModules(registry, projectRoot),
        publicConfig,
        publicTypes: createPublicTypeEntries(envConfig.public, publicConfig),
        serverRegistry: registry,
        developmentSecret,
        developmentSecretGenerated,
        developmentSecretEnvKey,
      } satisfies ResolvedEnvState,
    }
  }

  return {
    name: ENV_VITE_PLUGIN_NAME,
    api: {
      createServerEnvRegistry,
      describeServerEnv: () => describeServerEnv(serverRegistry),
      deploymentEnv: () => [{ names: ["VITEHUB_SECRET"], required: false, secret: true, hasDefault: false, owners: ["env"] }],
      getPublicEnv,
      getServerEnvRegistry,
      onServerEnvRegistry: handler => serverRegistryHandlers.add(handler),
      prepareTypes,
      resolveDeclarations: config => resolveDeclarations(options, config),
      resolveProjectRoot,
    },
    vitehub: {
      cli: () => createEnvCliContributor({ resolveProjectRoot }),
      operations: [{ export: "envOperations", load: async () => (await import(/* @vite-ignore */ import.meta.url.endsWith(".ts") ? "./operations.ts" : "./operations.js")).envOperations, module: operationsModule }],
    },
    configEnvironment(name, config) {
      if (!isServerEnvironment(name, config)) return
      return { resolve: { noExternal: envNoExternal(config.resolve?.noExternal) } }
    },
    async config(config, env) {
      if (Reflect.get(config, "vitehubEnvMetadataOnly") === true) {
        serverRegistry = createServerEnvRegistry(resolveDeclarations(options, config)?.server)
        return
      }
      let developmentSecret: string | undefined
      let developmentSecretGenerated = false
      let developmentSecretEnvKey: string | undefined
      if (env.command === "serve") {
        const projectRoot = resolveProjectRoot(config.root || process.cwd())
        const resolvedSecret = await resolveDevelopmentSecret(projectRoot, loadAllEnv(loadEnv, env.mode, projectRoot))
        developmentSecret = resolvedSecret.secret
        developmentSecretGenerated = resolvedSecret.generated
        developmentSecretEnvKey = resolvedSecret.envKey
        if (developmentSecretEnvKey) process.env[developmentSecretEnvKey] = developmentSecret
      }
      const envConfig = resolveDeclarations(options, config)
      const { defineValues, state } = await resolveState(config, envConfig, env.mode, developmentSecret, developmentSecretGenerated, developmentSecretEnvKey)
      buildPublicConfig = state.publicConfig
      serverRegistry = state.serverRegistry
      const configStateId = String(++configStateSequence)
      pendingConfigStates.set(configStateId, state)
      for (const handler of serverRegistryHandlers) handler(serverRegistry, config)
      if (!envConfig) return { [configStateKey]: configStateId, __vitehubEnvDevelopmentSecret: developmentSecret, __vitehubEnvDevelopmentSecretEnvKey: developmentSecretEnvKey }

      return {
        [configStateKey]: configStateId,
        __vitehubEnvDevelopmentSecret: developmentSecret,
        __vitehubEnvDevelopmentSecretEnvKey: developmentSecretEnvKey,
        define: {
          ...Object.fromEntries(Object.entries(defineValues).map(([key, value]) => [key, JSON.stringify(value)])),
          ...config.define,
        },
      }
    },
    async configResolved(config) {
      if (Reflect.get(config, "vitehubEnvMetadataOnly") === true) return
      const projectRoot = resolveProjectRoot(config.root)
      const configStateId = String(Object.getOwnPropertyDescriptor(config, configStateKey)?.value ?? "")
      const state = pendingConfigStates.get(configStateId) ?? resolvedStates.get(projectRoot)
      if (!state) throw envErrorDiagnostics.ENV_B0001({ message: `Missing resolved Env state for ${projectRoot}` })
      pendingConfigStates.delete(configStateId)
      resolvedConfigStates.set(config, state)
      Reflect.defineProperty(config, "__vitehubEnvDevelopmentSecretEnvKey", {
        configurable: true,
        value: state.developmentSecretEnvKey,
      })
      Reflect.defineProperty(config, "__vitehubEnvDevelopmentSecret", {
        configurable: true,
        value: state.developmentSecret,
      })
      const onResolved = (config as typeof config & { __vitehubEnvOnResolved?: Array<(envKey: string | undefined) => Promise<void> | void> }).__vitehubEnvOnResolved
      if (onResolved?.length) {
        await Promise.all(onResolved.map(callback => callback(state.developmentSecretEnvKey)))
        onResolved.length = 0
      }
      for (const environmentConfig of Object.values(config.environments || {})) {
        resolvedConfigStates.set(environmentConfig, state)
        Reflect.defineProperty(environmentConfig, environmentStateKey, {
          configurable: true,
          value: state,
        })
      }
      Reflect.deleteProperty(config, configStateKey)
      resolvedStates.set(projectRoot, state)
      if (state.diagnosticsText) config.logger.info(state.diagnosticsText)
      const previousGeneratedStateWrite = generatedStateWrites.get(projectRoot) ?? Promise.resolve()
      const generatedStateWrite = previousGeneratedStateWrite.catch(() => undefined).then(async () => {
        const packageRoot = await resolvePackageRoot(config.root, projectRoot)
        await refreshEnvGeneratedFiles(projectRoot, packageRoot, state.publicConfig, state.publicTypes, state.serverRegistry, runtimeImports, state.providerModules, state.schemaModules, viteHubGeneratedOwner(config), state.developmentSecretEnvKey, state.developmentSecretGenerated)
      })
      generatedStateWrites.set(projectRoot, generatedStateWrite)
      try {
        await generatedStateWrite
      }
      finally {
        if (generatedStateWrites.get(projectRoot) === generatedStateWrite) generatedStateWrites.delete(projectRoot)
      }
    },
    load: {
      filter: { id: RESOLVED_ID_PATTERN },
      handler(id) {
        const viteConfig = this?.environment?.config
        // SAFETY: environmentStateKey is defined only with ResolvedEnvState values above.
        const environmentState = viteConfig ? Reflect.get(viteConfig, environmentStateKey) as ResolvedEnvState | undefined : undefined
        const state = environmentState
          ?? (viteConfig ? resolvedConfigStates.get(viteConfig) : undefined)
          ?? (viteConfig?.root ? resolvedStates.get(resolveProjectRoot(viteConfig.root)) : undefined)
          ?? (viteConfig?.root ? Array.from(pendingConfigStates.values()).findLast(state => state.projectRoot === resolveProjectRoot(viteConfig.root)) : undefined)
          ?? Array.from(resolvedStates.values()).at(-1)
          ?? Array.from(pendingConfigStates.values()).at(-1)
        const publicConfig = state?.publicConfig ?? buildPublicConfig
        const registry = state?.serverRegistry ?? serverRegistry
        const providerModules = state?.providerModules ?? {}
        const schemaModules = state?.schemaModules ?? {}
        if (id === RESOLVED_DESCRIPTION_ID) {
          return createServerEnvDescriptionModule(registry)
        }
        if (id === RESOLVED_PUBLIC_ID) {
          return createPublicEnvModule(publicConfig)
        }
        if (id === RESOLVED_SERVER_ID) {
          return createServerEnvModule(registry, runtimeImports, providerModules, schemaModules, undefined, state?.developmentSecretEnvKey, state?.developmentSecretGenerated)
        }
      },
    },
    resolveId: {
      order: "pre",
      filter: { id: ID_PATTERN },
      handler(id) {
        if (id === ENV_DESCRIPTION_ID) {
          return RESOLVED_DESCRIPTION_ID
        }
        if (id === ENV_PUBLIC_ID) {
          return RESOLVED_PUBLIC_ID
        }
        if (id === ENV_SERVER_ID) {
          return RESOLVED_SERVER_ID
        }
      },
    },
    transform: {
      filter: { code: "/* @vitehub-env */" },
      handler(code) {
        if (!code.includes("/* @vitehub-env */") || !code.includes(ENV_SERVER_ID)) return
        const output = new MagicString(code)
        output.replaceAll(/\/\* @vite-ignore \*\/\s*\/\* @vitehub-env \*\/\s*[\w$]+/g, JSON.stringify(ENV_SERVER_ID))
        if (!output.hasChanged()) return
        return { code: output.toString(), map: output.generateMap({ hires: "boundary" }) }
      },
    },
  }
}

async function prepareEnvGeneratedTypes(
  root: string,
  packageRoot: string | undefined,
  publicConfig: EnvDeclarations["public"],
  serverRegistry: EnvRuntimeRegistry,
  runtimeImports: Required<EnvRuntimeImportSpecifiers>,
  schemaModules: Record<string, string>,
  owner: ViteHubGeneratedOwner,
): Promise<void> {
  const publicTypes = createPublicTypeEntries(publicConfig)
  await Promise.all([
    ...(packageRoot && packageRoot !== root
      ? [
          writeFileIfChanged(viteHubEnvPublicModuleTypesPath(packageRoot), createPublicEnvModuleTypes(publicTypes)),
          writeFileIfChanged(viteHubEnvServerModuleTypesPath(packageRoot), createServerEnvModuleTypes(serverRegistry, runtimeImports, schemaModules, viteHubEnvServerModuleTypesPath(packageRoot))),
          writeFileIfChanged(viteHubEnvAmbientTypesPath(packageRoot), createAmbientTypesReference(packageRoot, root)),
        ]
      : []),
    writeFileIfChanged(viteHubEnvAmbientTypesPath(root), createViteTypes(publicTypes, serverRegistry, runtimeImports, schemaModules, viteHubEnvAmbientTypesPath(root))),
    writeFileIfChanged(envAccessorTypesPath(root), createEnvAccessorTypes(publicTypes, serverRegistry, runtimeImports, schemaModules, envAccessorTypesPath(root))),
    writeFileIfChanged(viteHubEnvPublicModuleTypesPath(root), createPublicEnvModuleTypes(publicTypes)),
    writeFileIfChanged(viteHubEnvDescriptionModulePath(root, owner), createServerEnvDescriptionModule(serverRegistry)),
    writeFileIfChanged(viteHubEnvServerModuleTypesPath(root), createServerEnvModuleTypes(serverRegistry, runtimeImports, schemaModules, viteHubEnvServerModuleTypesPath(root))),
  ])
}

function resolveEnvProjectRoot(options: EnvGeneratedPathOptions): string {
  return resolveViteHubProjectRoot(process.cwd(), { projectRoot: options.projectRoot })
}

function stripModuleExtension(path: string): string {
  return path.replace(/\.mjs$/, "")
}

function resolveRuntimeImports(imports: EnvRuntimeImportSpecifiers | undefined): Required<EnvRuntimeImportSpecifiers> {
  return {
    secret: imports?.secret ?? defaultRuntimeImports.secret,
    server: imports?.server ?? defaultRuntimeImports.server,
  }
}

function resolveProviderModules(providers: Record<string, string> | undefined, root: string): Record<string, string> {
  const output: Record<string, string> = {}
  for (const [name, specifier] of Object.entries(providers || {})) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)) {
      throw envErrorDiagnostics.ENV_B0002({ message: "[vitehub] Env provider names must start with a letter and contain only letters, numbers, underscores, or hyphens." })
    }
    if (typeof specifier !== "string" || !specifier.trim()) {
      throw envErrorDiagnostics.ENV_B0003({ message: `[vitehub] Env provider ${JSON.stringify(name)} requires a non-empty module specifier.` })
    }
    const normalized = specifier.trim()
    if (/^(?:\\\\[?.]\\|\/\/[?.]\/)/.test(normalized)) {
      throw envErrorDiagnostics.ENV_B0004({ message: `[vitehub] Env provider ${JSON.stringify(name)} uses an unsupported namespaced Windows module path.` })
    }
    output[name] = normalized.startsWith(".") ? resolve(root, normalized) : normalized
  }
  return output
}

function assertConfiguredProviders(registry: EnvRuntimeRegistry, providers: Record<string, string>): void {
  for (const { entry, path } of runtimeRegistryEntries(registry)) {
    if (isProviderEntry(entry) && !Object.hasOwn(providers, entry.source.provider)) {
      throw envErrorDiagnostics.ENV_B0005({ message: `[vitehub] ${path} references Env provider ${JSON.stringify(entry.source.provider)}, but hubEnv({ providers }) does not configure it.` })
    }
  }
}

function resolveSchemaModules(registry: EnvRuntimeRegistry, root: string): Record<string, string> {
  const output: Record<string, string> = {}
  for (const { entry } of runtimeRegistryEntries(registry)) {
    if (!(isEnvEntry(entry) || isProviderEntry(entry)) || !entry.schemaModule) continue
    const specifier = entry.schemaModule.module
    output[specifier] = specifier.startsWith(".") ? resolve(root, specifier) : specifier
  }
  return output
}

function schemaModuleTypeSpecifier(specifier: string, outputPath: string): string {
  const typed = specifier.replace(/\.([cm]?)tsx?$/, ".$1js")
  if (!isAbsolute(typed)) return typed
  const target = relative(dirname(outputPath), typed).replace(/\\/g, "/")
  return target.startsWith(".") ? target : `./${target}`
}

const generatedSecretPattern = /^[0-9a-f]{64}$/

async function resolveDevelopmentSecret(projectRoot: string, loadedEnv: Record<string, string>): Promise<{ secret: string, generated: boolean, envKey: string }> {
  const existing = developmentSecretLocks.get(projectRoot)
  if (existing) return existing
  const pending = resolveDevelopmentSecretUnlocked(projectRoot, loadedEnv)
  developmentSecretLocks.set(projectRoot, pending)
  try {
    return await pending
  }
  finally {
    if (developmentSecretLocks.get(projectRoot) === pending) developmentSecretLocks.delete(projectRoot)
  }
}

async function resolveDevelopmentSecretUnlocked(projectRoot: string, loadedEnv: Record<string, string>): Promise<{ secret: string, generated: boolean, envKey: string }> {
  const configured = readViteHubSecret(loadedEnv)
  const envKey = `VITEHUB_SECRET_${createHash("sha256").update(resolve(projectRoot)).digest("hex").slice(0, 16)}`
  if (configured) return { generated: false, secret: configured, envKey }
  const secretPath = resolve(projectRoot, ".vitehub", "env", "secret")
  let secret = await readFile(secretPath, "utf8").then(value => value.trim(), () => "")
  if (!generatedSecretPattern.test(secret)) {
    await mkdir(dirname(secretPath), { recursive: true })
    const lockPath = `${secretPath}.lock`
    let lock: Awaited<ReturnType<typeof open>> | undefined
    for (let attempt = 0; attempt < 120 && !lock; attempt++) {
      try {
        lock = await open(lockPath, "wx", 0o600)
        await lock.writeFile(`${process.pid}\n`)
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
        try {
          const lockStat = await stat(lockPath)
          const owner = await readFile(lockPath, "utf8").catch(() => "")
          let ownerAlive = false
          const ownerPid = Number.parseInt(owner, 10)
          if (Number.isInteger(ownerPid) && ownerPid > 0) {
            try {
              process.kill(ownerPid, 0)
              ownerAlive = true
            }
            catch (error) {
              ownerAlive = (error as NodeJS.ErrnoException).code !== "ESRCH"
            }
          }
          if (!ownerAlive && Date.now() - lockStat.mtimeMs > 30_000) {
            const stalePath = `${lockPath}.${process.pid}.${Date.now()}.stale`
            await rename(lockPath, stalePath).catch(() => {})
            await unlink(stalePath).catch(() => {})
          }
        }
        catch {
          // Lock file may disappear while checking staleness; retry on the next loop.
        }
        await new Promise(resolve => setTimeout(resolve, 5))
      }
    }
    if (!lock) throw envErrorDiagnostics.ENV_B0007({ message: `[vitehub] Timed out waiting for the generated secret lock: ${secretPath}.lock` })
    const replacementPath = `${secretPath}.${process.pid}.${Date.now()}.tmp`
    try {
      secret = await readFile(secretPath, "utf8").then(value => value.trim(), () => "")
      if (!generatedSecretPattern.test(secret)) {
        secret = randomBytes(32).toString("hex")
        await writeFile(replacementPath, secret, { flag: "wx", mode: 0o600 })
        await rename(replacementPath, secretPath)
      }
    }
    finally {
      const owned = await lock.stat().then(lockStat =>
        stat(lockPath).then(pathStat => lockStat.dev === pathStat.dev && lockStat.ino === pathStat.ino, () => false),
      )
      await lock.close()
      if (owned) await unlink(lockPath).catch(() => {})
      await unlink(replacementPath).catch(() => {})
    }
  }
  await chmod(secretPath, 0o600)
  return { generated: true, secret, envKey }
}

async function refreshEnvGeneratedFiles(
  root: string,
  packageRoot: string | undefined,
  publicConfig: Record<string, unknown>,
  publicTypes: Record<string, string>,
  serverRegistry: EnvRuntimeRegistry,
  runtimeImports: Required<EnvRuntimeImportSpecifiers>,
  providerModules: Record<string, string>,
  schemaModules: Record<string, string>,
  owner: ViteHubGeneratedOwner,
  developmentSecretEnvKey?: string,
  developmentSecretGenerated?: boolean,
): Promise<void> {
  await Promise.all([
    ...(packageRoot && packageRoot !== root
      ? [
          ...packageEnvModuleWrites(packageRoot, publicConfig, publicTypes, serverRegistry, runtimeImports, providerModules, schemaModules, owner, developmentSecretEnvKey, developmentSecretGenerated),
          writeFileIfChanged(
            viteHubEnvAmbientTypesPath(packageRoot),
            createAmbientTypesReference(packageRoot, root),
          ),
        ]
      : []),
    writeFileIfChanged(viteHubEnvAmbientTypesPath(root), createViteTypes(publicTypes, serverRegistry, runtimeImports, schemaModules, viteHubEnvAmbientTypesPath(root))),
    writeFileIfChanged(envAccessorTypesPath(root), createEnvAccessorTypes(publicTypes, serverRegistry, runtimeImports, schemaModules, envAccessorTypesPath(root))),
    writeFileIfChanged(viteHubEnvPublicModulePath(root, owner), createPublicEnvModule(publicConfig)),
    writeFileIfChanged(viteHubEnvPublicModuleTypesPath(root), createPublicEnvModuleTypes(publicTypes)),
    writeFileIfChanged(viteHubEnvDescriptionModulePath(root, owner), createServerEnvDescriptionModule(serverRegistry)),
    writeFileIfChanged(
      viteHubEnvServerModulePath(root, owner),
      createServerEnvModule(serverRegistry, runtimeImports, providerModules, schemaModules, viteHubEnvServerModulePath(root, owner), developmentSecretEnvKey, developmentSecretGenerated),
    ),
    writeFileIfChanged(viteHubEnvServerModuleTypesPath(root), createServerEnvModuleTypes(serverRegistry, runtimeImports, schemaModules, viteHubEnvServerModuleTypesPath(root))),
  ])
}

function createAmbientTypesReference(packageRoot: string, projectRoot: string): string {
  const target = relative(dirname(viteHubEnvAmbientTypesPath(packageRoot)), viteHubEnvAmbientTypesPath(projectRoot)).replace(/\\/g, "/")
  const specifier = target.startsWith(".") ? target : `./${target}`
  return `/// <reference path=${JSON.stringify(specifier)} />\n`
}

function packageEnvModuleWrites(
  root: string,
  publicConfig: Record<string, unknown>,
  publicTypes: Record<string, string>,
  serverRegistry: EnvRuntimeRegistry,
  runtimeImports: Required<EnvRuntimeImportSpecifiers>,
  providerModules: Record<string, string>,
  schemaModules: Record<string, string>,
  owner: ViteHubGeneratedOwner,
  developmentSecretEnvKey?: string,
  developmentSecretGenerated?: boolean,
): Promise<void>[] {
  return [
    writeFileIfChanged(viteHubEnvPublicModulePath(root, owner), createPublicEnvModule(publicConfig)),
    writeFileIfChanged(viteHubEnvPublicModuleTypesPath(root), createPublicEnvModuleTypes(publicTypes)),
    writeFileIfChanged(
      viteHubEnvServerModulePath(root, owner),
      createServerEnvModule(serverRegistry, runtimeImports, providerModules, schemaModules, viteHubEnvServerModulePath(root, owner), developmentSecretEnvKey, developmentSecretGenerated),
    ),
    writeFileIfChanged(viteHubEnvServerModuleTypesPath(root), createServerEnvModuleTypes(serverRegistry, runtimeImports, schemaModules, viteHubEnvServerModuleTypesPath(root))),
  ]
}

async function resolvePackageRoot(viteRoot: string, projectRoot: string): Promise<string | undefined> {
  const stop = resolve(projectRoot)
  let current = resolve(viteRoot)

  while (true) {
    if (await hasPackageManifest(current)) return current
    if (current === stop) return undefined

    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

async function hasPackageManifest(root: string): Promise<boolean> {
  try {
    return (await stat(resolve(root, "package.json"))).isFile()
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw error
  }
}

function createPublicEnvModule(publicConfig: Record<string, unknown>): string {
  return [
    `const publicEnv = ${JSON.stringify(publicConfig, null, 2)};`,
    "export function usePublicEnv() { return publicEnv; }",
    "export { publicEnv };",
    "",
  ].join("\n")
}

function createPublicEnvModuleTypes(publicTypes: Record<string, string>): string {
  return [
    "export interface PublicEnv {",
    ...createPublicTypeFields(publicTypes, 2),
    "}",
    "export const publicEnv: PublicEnv",
    "export function usePublicEnv(): PublicEnv",
    "",
  ].join("\n")
}

/** Keep only the source metadata that a server startup presence check needs. */
export function serverEnvStartCheckRegistry(registry: EnvRuntimeRegistry): EnvRuntimeRegistry {
  const entries: [string, EnvRuntimeRegistryValue][] = []
  for (const [key, entry] of Object.entries(registry)) {
    if (isEnvEntry(entry)) {
      if (entry.required && entry.default === undefined) {
        entries.push([key, { required: true, secret: entry.secret, source: { ...entry.source, serializable: true } }])
      }
    } else if (!isProviderEntry(entry) && !isLiteralEntry(entry)) {
      const nested = serverEnvStartCheckRegistry(entry as EnvRuntimeRegistry)
      if (Object.keys(nested).length) entries.push([key, nested])
    }
  }
  return Object.fromEntries(entries)
}

function createServerEnvModule(
  serverRegistry: EnvRuntimeRegistry,
  runtimeImports: Required<EnvRuntimeImportSpecifiers>,
  providerModules: Record<string, string>,
  schemaModules: Record<string, string>,
  outputPath?: string,
  developmentSecretEnvKey?: string,
  developmentSecretGenerated?: boolean,
): string {
  const referenced = referencedProviderNames(serverRegistry)
  const providers = Object.entries(providerModules).filter(([name]) => referenced.has(name))
  const schemas = Object.entries(schemaModules)
  return [
    `import * as envRuntime from ${JSON.stringify(runtimeImports.server)};`,

    ...providers.map(([, specifier], index) => `import envProvider${index} from ${JSON.stringify(providerImportSpecifier(specifier, outputPath))};`),
    ...schemas.map(([, specifier], index) => `import * as envSchemas${index} from ${JSON.stringify(providerImportSpecifier(specifier, outputPath))};`),
    `const registry = JSON.parse(${JSON.stringify(JSON.stringify(serverRegistry))});`,
    ...(schemas.length
      ? [`envRuntime.bindServerEnvSchemas(registry, { ${schemas.map(([name], index) => `${JSON.stringify(name)}: envSchemas${index}`).join(", ")} });`]
      : []),
    `const providers = Object.fromEntries([${providers.map(([name], index) => `[${JSON.stringify(name)}, envProvider${index}]`).join(", ")}]);`,
    createServerEnvDescriptionModule(serverRegistry).trimEnd(),
    "export function useServerEnv(event) { return envRuntime.resolveServerEnv(registry, event); }",
    `export async function deriveSecret(purpose, options) { return await envRuntime.deriveSecret(purpose, options, { envKey: ${JSON.stringify(developmentSecretEnvKey)}, generated: ${JSON.stringify(developmentSecretGenerated)} }); }`,
    `let sealing;`,
    `function useSealing() { return sealing ??= envRuntime.createSealing((purpose, event, root) => envRuntime.deriveSecret(purpose, { event, root }, { envKey: ${JSON.stringify(developmentSecretEnvKey)}, generated: root === undefined && ${JSON.stringify(developmentSecretGenerated)} })); }`,
    "export async function seal(purpose, value, options) { return await useSealing().seal(purpose, value, options); }",
    "export async function unseal(purpose, sealed, options) { return await useSealing().unseal(purpose, sealed, options); }",
    "export async function loadServerEnv(event, options) { return await envRuntime.loadServerEnv(registry, event, { ...options, providers }); }",
    "export async function inspectServerEnv(event, options) { return await envRuntime.inspectServerEnv(registry, event, { ...options, providers }); }",
    "export async function runWithServerEnv(event, callback, options) { return await callback(await loadServerEnv(event, options)); }",
    "",
  ].join("\n")
}

function createServerEnvDescriptionModule(serverRegistry: EnvRuntimeRegistry): string {
  return `export function describeServerEnv() { return JSON.parse(${JSON.stringify(JSON.stringify(describeServerEnv(serverRegistry)))}); }\n`
}

function providerImportSpecifier(specifier: string, outputPath: string | undefined): string {
  const windowsAbsolute = win32.isAbsolute(specifier)
  if (!isAbsolute(specifier) && !windowsAbsolute) return specifier
  if (!outputPath) {
    const normalized = specifier.replace(/\\/g, "/")
    if (normalized.startsWith("//")) return `/@fs/${encodeModulePath(normalized)}`
    return /^[A-Za-z]:\//.test(normalized) ? `/${normalized}` : normalized
  }
  const outputIsWindows = win32.isAbsolute(outputPath)
  if (windowsAbsolute !== outputIsWindows) return absoluteProviderImportSpecifier(specifier)
  const target = windowsAbsolute
    ? win32.relative(win32.dirname(outputPath), specifier)
    : relative(dirname(outputPath), specifier)
  if (isAbsolute(target) || win32.isAbsolute(target)) return absoluteProviderImportSpecifier(target)
  const encodedTarget = encodeModulePath(target.replace(/\\/g, "/"))
  return encodedTarget.startsWith(".") ? encodedTarget : `./${encodedTarget}`
}

function absoluteProviderImportSpecifier(path: string): string {
  const normalized = path.replace(/\\/g, "/")
  const encoded = encodeModulePath(normalized)
  return /^[A-Za-z]:\//.test(normalized) ? `/${encoded}` : encoded
}

function encodeModulePath(path: string): string {
  return path.split("/").map(segment => /^[A-Za-z]:$/.test(segment) ? segment : encodeURIComponent(segment)).join("/")
}

function referencedProviderNames(registry: EnvRuntimeRegistry): Set<string> {
  const names = new Set<string>()
  for (const { entry } of runtimeRegistryEntries(registry)) {
    if (isProviderEntry(entry)) names.add(entry.source.provider)
  }
  return names
}

interface ServerSchemaTypes {
  modules: Record<string, string>
  outputPath: string
}

function createServerEnvModuleTypes(serverRegistry: EnvRuntimeRegistry, runtimeImports: Required<EnvRuntimeImportSpecifiers>, schemaModules: Record<string, string>, outputPath: string): string {
  const schemaTypes = { modules: schemaModules, outputPath }
  return [
    `import type { SecretEnv } from ${JSON.stringify(runtimeImports.secret)}`,
    "",
    ...createServerEnvInspectionTypes(0),
    "export interface ServerEnv {",
    ...createServerTypeFields(serverRegistry, 2, schemaTypes),
    "}",
    `export function useServerEnv(event?: import(${JSON.stringify(runtimeImports.server)}).ViteHubContext): ServerEnv`,
    `export function deriveSecret(purpose: string, options?: { event?: import(${JSON.stringify(runtimeImports.server)}).ViteHubContext; root?: string }): Promise<string>`,
    `export const seal: typeof import(${JSON.stringify(runtimeImports.server)}).seal`,
    `export const unseal: typeof import(${JSON.stringify(runtimeImports.server)}).unseal`,
    ...createReadonlyServerEnvTypes(0, "SecretEnv"),
    `export function loadServerEnv(event?: import(${JSON.stringify(runtimeImports.server)}).ViteHubContext, options?: { signal?: AbortSignal; access?: import(${JSON.stringify(runtimeImports.server)}).EnvAccessContext }): Promise<ReadonlyServerEnv>`,
    `export function inspectServerEnv(event?: import(${JSON.stringify(runtimeImports.server)}).ViteHubContext, options?: { signal?: AbortSignal; access?: import(${JSON.stringify(runtimeImports.server)}).EnvAccessContext }): Promise<ServerEnvInspection>`,
    `export function runWithServerEnv<T>(event: import(${JSON.stringify(runtimeImports.server)}).ViteHubContext | undefined, callback: (env: ReadonlyServerEnv) => T | Promise<T>, options?: { signal?: AbortSignal; access?: import(${JSON.stringify(runtimeImports.server)}).EnvAccessContext }): Promise<T>`,
    "",
  ].join("\n")
}

function envAccessorTypesPath(root: string): string {
  return resolve(root, ".vitehub", "types", "env-accessors.d.ts")
}

function createEnvAccessorTypes(
  publicTypes: Record<string, string>,
  serverRegistry: EnvRuntimeRegistry,
  runtimeImports: Required<EnvRuntimeImportSpecifiers>,
  schemaModules: Record<string, string>,
  outputPath: string,
): string {
  const schemaTypes = { modules: schemaModules, outputPath }
  const block = (moduleName: string) => [
    `declare module ${JSON.stringify(moduleName)} {`,
    "  interface PublicEnv {",
    ...createPublicTypeFields(publicTypes, 4),
    "  }",
    "  interface ServerEnv {",
    ...createServerTypeFields(serverRegistry, 4, schemaTypes, `import(${JSON.stringify(runtimeImports.secret)}).SecretEnv`),
    "  }",
    "}",
  ]
  return [...block("@vite-hub/env"), ...block("vite-hub/env"), "", "export {}", ""].join("\n")
}

function createViteTypes(
  publicTypes: Record<string, string>,
  serverRegistry: EnvRuntimeRegistry,
  runtimeImports: Required<EnvRuntimeImportSpecifiers>,
  schemaModules: Record<string, string>,
  outputPath: string,
): string {
  const schemaTypes = { modules: schemaModules, outputPath }
  return [
    "declare module \"#vitehub/env/public\" {",
    "  export interface PublicEnv {",
    ...createPublicTypeFields(publicTypes, 4),
    "  }",
    "  export const publicEnv: PublicEnv",
    "  export function usePublicEnv(): PublicEnv",
    "}",
    "declare module \"#vitehub/env/server\" {",
    ...createServerEnvInspectionTypes(2),
    "  export interface ServerEnv {",
    ...createServerTypeFields(serverRegistry, 4, schemaTypes, `import(${JSON.stringify(runtimeImports.secret)}).SecretEnv`),
    "  }",
    `  export function useServerEnv(event?: import(${JSON.stringify(runtimeImports.server)}).ViteHubContext): ServerEnv`,
    `  export function deriveSecret(purpose: string, options?: { event?: import(${JSON.stringify(runtimeImports.server)}).ViteHubContext; root?: string }): Promise<string>`,
    `  export const seal: typeof import(${JSON.stringify(runtimeImports.server)}).seal`,
    `  export const unseal: typeof import(${JSON.stringify(runtimeImports.server)}).unseal`,
    ...createReadonlyServerEnvTypes(2, `import(${JSON.stringify(runtimeImports.secret)}).SecretEnv`),
    `  export function loadServerEnv(event?: import(${JSON.stringify(runtimeImports.server)}).ViteHubContext, options?: { signal?: AbortSignal; access?: import(${JSON.stringify(runtimeImports.server)}).EnvAccessContext }): Promise<ReadonlyServerEnv>`,
    `  export function inspectServerEnv(event?: import(${JSON.stringify(runtimeImports.server)}).ViteHubContext, options?: { signal?: AbortSignal; access?: import(${JSON.stringify(runtimeImports.server)}).EnvAccessContext }): Promise<ServerEnvInspection>`,
    `  export function runWithServerEnv<T>(event: import(${JSON.stringify(runtimeImports.server)}).ViteHubContext | undefined, callback: (env: ReadonlyServerEnv) => T | Promise<T>, options?: { signal?: AbortSignal; access?: import(${JSON.stringify(runtimeImports.server)}).EnvAccessContext }): Promise<T>`,
    "}",
    "",
  ].join("\n")
}

function createServerEnvInspectionTypes(indent: number): string[] {
  const prefix = " ".repeat(indent)
  return [
    `${prefix}export interface ServerEnvDescriptionEntry { path?: string; description?: string; names?: readonly string[]; source: "env" | "literal" | "provider"; provider?: string; secret: boolean; required: boolean; hasDefault: boolean; type?: string }`,
    `${prefix}export interface ServerEnvDescription { entries: readonly ServerEnvDescriptionEntry[] }`,
    `${prefix}export function describeServerEnv(): ServerEnvDescription`,
    `${prefix}export interface ServerEnvInspectionEntry extends ServerEnvDescriptionEntry {`,
    `${prefix}  name?: string`,
    `${prefix}  status: "available" | "defaulted" | "error" | "invalid" | "missing"`,
    `${prefix}  via?: "canonical" | "conventional"`,
    `${prefix}  conflict?: true`,
    `${prefix}}`,
    `${prefix}export interface ServerEnvInspection {`,
    `${prefix}  entries: readonly ServerEnvInspectionEntry[]`,
    `${prefix}}`,
  ]
}

function createReadonlyServerEnvTypes(indent: number, secretType: string): string[] {
  const prefix = " ".repeat(indent)
  return [
    `${prefix}export type ReadonlyServerEnv = DeepReadonly<ServerEnv>`,
    `${prefix}type DeepReadonly<T> = T extends ${secretType}<unknown>`,
    `${prefix}  ? T`,
    `${prefix}  : T extends (...args: infer TArguments) => infer TResult`,
    `${prefix}  ? (...args: TArguments) => TResult`,
    `${prefix}  : T extends object`,
    `${prefix}    ? { readonly [TKey in keyof T]: DeepReadonly<T[TKey]> }`,
    `${prefix}    : T`,
  ]
}

function createPublicTypeEntries(publicConfig: EnvDeclarations["public"], resolvedValues?: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(publicConfig ?? {}).map(([key, declaration]) => {
    const valueSchema = runtimeValueSchema(declaration)
    const fallbackValue = resolvedValues
      ? resolvedValues[key]
      : typeof declaration.default === "undefined"
        ? undefined
        : parseSchema(declaration.schema, declaration.default, `env.public.${key}`)
    const fallbackType = fallbackValue === null ? "null" : fallbackValue === undefined ? "unknown" : typeof fallbackValue
    return [
      key,
      `${declaration.type
        ?? (valueSchema ? envValueTypeName(valueSchema) : undefined)
        ?? fallbackType}${!declaration.required && typeof declaration.default === "undefined" ? " | undefined" : ""}`,
    ]
  }))
}

function createPublicTypeFields(publicTypes: Record<string, string>, indent: number): string[] {
  const prefix = " ".repeat(indent)
  return Object.entries(publicTypes).map(([key, type]) => `${prefix}${JSON.stringify(key)}: ${type}`)
}

function createServerTypeFields(registry: EnvRuntimeRegistry, indent: number, schemaTypes: ServerSchemaTypes, secretType = "SecretEnv"): string[] {
  const prefix = " ".repeat(indent)
  return Object.entries(registry).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([key, value]) => {
    const optional = isOptionalServerValue(value) ? "?" : ""
    return `${prefix}${JSON.stringify(key)}${optional}: ${serverTypeFor(value, indent, schemaTypes, secretType)}`
  })
}

function serverTypeFor(value: EnvRuntimeRegistryValue, indent: number, schemaTypes: ServerSchemaTypes, secretType: string): string {
  if (isLiteralEntry(value)) return literalType(value.value)
  if (isEnvEntry(value) || isProviderEntry(value)) {
    const type = value.schemaModule
      ? schemaOutputType(value.schemaModule.module, value.schemaModule.export, schemaTypes)
      : envValueTypeName(value.schema ?? stringValueSchema)
    return value.secret ? `${secretType}<${type}>` : type
  }

  const fields = createServerTypeFields(value as EnvRuntimeRegistry, indent + 2, schemaTypes, secretType)
  if (!fields.length) return "Record<string, never>"
  const prefix = " ".repeat(indent)
  return `{\n${fields.join("\n")}\n${prefix}}`
}

function schemaOutputType(specifier: string, exportName: string, schemaTypes: ServerSchemaTypes): string {
  const module = schemaModuleTypeSpecifier(schemaTypes.modules[specifier] ?? specifier, schemaTypes.outputPath)
  return `typeof import(${JSON.stringify(module)})[${JSON.stringify(exportName)}] extends { readonly "~standard": { readonly types?: { readonly output: infer Output } | undefined } } ? Output : unknown`
}

function isOptionalServerValue(value: EnvRuntimeRegistryValue): boolean {
  return (isEnvEntry(value) || isProviderEntry(value)) && !value.required && typeof value.default === "undefined"
}

function literalType(value: unknown): string {
  if (value === null) return "null"
  if (Array.isArray(value)) {
    const items = value.map(item => literalType(item)).join(", ")
    return `readonly [${items}]`
  }
  switch (typeof value) {
    case "boolean":
    case "number":
    case "string":
      return JSON.stringify(value)
    default:
      return "unknown"
  }
}

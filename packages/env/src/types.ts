import type { EnvManagement } from "./http.ts"
import type { EnvAccessContext } from "./bridge.ts"
import type { SecretEnv } from "./secret.ts"

export type EnvDiagnostics = "off" | "summary" | "trace"
export type EnvMode = "build" | "runtime"

/** Options of `vitehub({ env })` and `hubEnv()`: the Env declarations and how ViteHub resolves them. */
export interface EnvOptions extends EnvDeclarations {
  diagnostics?: EnvDiagnostics
  /**
   * Prefix of canonical variable names. Every env-backed declaration first reads the prefix plus its
   * path in upper snake case, then its conventional names. Defaults to `"VITEHUB_"`. `false` disables it.
   */
  prefix?: string | false
  projectRoot?: string
  providers?: Record<string, string>
  runtimeImports?: EnvRuntimeImportSpecifiers
}

export interface EnvRuntimeImportSpecifiers {
  secret?: string
  server?: string
}

export interface EnvSourceContext {
  build: {
    timestamp: () => string
  }
  env: Record<string, string | undefined>
  git: {
    /** Reads `GIT_BRANCH`, then `GITHUB_HEAD_REF`, then `GITHUB_REF_NAME` on a GitHub branch ref, then local Git. */
    branch: () => Promise<string>
    /** Reads `GIT_SHA`, then `GITHUB_SHA`, then local Git. */
    commit: (options?: { short?: boolean }) => Promise<string>
    /** Reads `GIT_TAG`, then `GITHUB_REF_NAME` on a GitHub tag ref, then local Git. */
    tag: () => Promise<string | undefined>
  }
  mode: EnvMode
  packageJson: () => Promise<Record<string, unknown>>
  rootDir: string
}

export type EnvSourceResolver = (context: EnvSourceContext) => unknown | Promise<unknown>

export type EnvSource =
  | {
    kind: "custom"
    label: string
    resolver: EnvSourceResolver
    serializable: false
  }
  | {
    kind: "env"
    label: string
    name: string
    names?: string[]
    /** The canonical name, `VITEHUB_<PATH>`, which the ordered names read first. */
    canonical?: string | false
    serializable: true
  }
  | {
    kind: "git-branch"
    label: "git:branch"
    serializable: true
  }
  | {
    kind: "git-commit"
    label: "git:commit"
    serializable: true
    short?: boolean
  }
  | {
    kind: "git-tag"
    label: "git:tag"
    serializable: true
  }
  | {
    kind: "build-timestamp"
    label: "build:timestamp"
    serializable: true
  }
  | {
    kind: "package-json"
    label: string
    path: string
    serializable: true
  }
  | {
    key: string
    kind: "provider"
    label: "provider"
    provider: string
    serializable: true
  }

/** One declared value. `TValue` is the type that Server Env code reads, such as `number` or `SecretEnv<string> | undefined`. */
export interface EnvVariableDeclaration<TValue = unknown> {
  default?: unknown
  description?: string
  kind: "env-variable"
  required: boolean
  schema: unknown
  secret: boolean
  source?: EnvSource
  type?: string
  readonly "~value"?: TValue
}

/** The declaration that a helper returns for `options`: secret values are `SecretEnv`, and optional values can be `undefined`. */
export type EnvDeclared<TValue, TOptions> = EnvVariableDeclaration<TOptions extends unknown
  ? (TOptions extends { secret: true } ? never : TValue)
    | ("secret" extends keyof TOptions ? true extends TOptions["secret"] ? SecretEnv<TValue> : never : never)
    | ("optional" extends keyof TOptions ? true extends TOptions["optional"] ? undefined : never : never)
  : never>

/** The Server Env type of `env.server` declarations, as `defineEnv().useServerEnv()` returns it. */
export type InferServerEnv<TDeclarations> = {
  -readonly [K in keyof TDeclarations]: TDeclarations[K] extends EnvVariableDeclaration<infer TValue>
    ? TValue
    : TDeclarations[K] extends EnvRuntimeStaticValue | readonly EnvRuntimeStaticValue[]
      ? TDeclarations[K]
      : InferServerEnv<TDeclarations[K]>
}

interface EnvVariableBaseOptions {
  description?: string
  schema?: unknown
  secret?: boolean
  source?: EnvSource | EnvSourceResolver
  type?: string
}

/**
 * A value is required by default. `optional: true` lets it be missing.
 * A `default` makes the value always present, so it cannot be combined with `optional: true`.
 */
export type EnvRequirednessOptions<TValue> =
  | { default?: TValue, optional?: false }
  | { default?: never, optional: true }

export type EnvVariableOptions = EnvVariableBaseOptions & EnvRequirednessOptions<unknown>

/** Options for `env.boolean()`, `env.number()`, `env.enum()`, `env.list()`, and `env.json()`. The helper owns the parser and type. */
export type EnvTypedVariableOptions<TValue> = Omit<EnvVariableBaseOptions, "schema" | "type"> & EnvRequirednessOptions<TValue>

/** Serializable parser for one Server Env value. Host and provider values are strings before parsing. */
export type EnvValueSchema =
  | { kind: "boolean" }
  | { kind: "enum", values: readonly string[] }
  | { kind: "number", min?: number, max?: number, isInt?: boolean, decimal?: boolean }
  | { kind: "string", minLength?: number, maxLength?: number }
  | { kind: "url" }
  | { kind: "array", items?: EnvValueSchema }
  | { kind: "object", properties?: Record<string, EnvValueSchema> }
  /** Items from `env.list()`, separated by commas or line breaks. Each item is trimmed, and empty items are dropped. */
  | { kind: "list", items?: EnvValueSchema }
  /** Any JSON value from `env.json()`. */
  | { kind: "json" }

/**
 * A Standard Schema that the server build imports from a module. Server Env runs it on the raw value when it resolves,
 * so refinements and transforms work. Create it with `env.schemaFrom()`.
 */
export interface EnvSchemaModuleReference {
  kind: "schema-module"
  /** Module specifier. A relative path resolves from the project root, like `hubEnv({ providers })`. */
  module: string
  /** Name of the export that holds the schema. */
  export: string
  /** `json` parses a string value as JSON before the schema runs. `env.json()` sets it. */
  input?: "json"
}

export type EnvBuildStaticValue = null | string | number | boolean | EnvBuildStaticValue[]

type EnvBuildConfigValue = EnvBuildConfigOptions | EnvBuildStaticValue | EnvVariableDeclaration

export interface EnvBuildConfigOptions {
  [key: string]: EnvBuildConfigValue
}

/** Declarations of Public Env, Server Env, and build-time replacements. */
export interface EnvDeclarations {
  /** Values that replace identifiers at build time. */
  define?: Record<string, EnvBuildConfigValue>
  /** Public Env, resolved at build time and readable in browser code. */
  public?: Record<string, EnvVariableDeclaration>
  /** Server Env, resolved at runtime and readable only in server code. */
  server?: EnvRuntimeConfigOptions
}

export type EnvRuntimeStaticValue = null | string | number | boolean | EnvRuntimeStaticValue[]

type EnvRuntimeConfigValue = EnvRuntimeConfigOptions | EnvRuntimeStaticValue | EnvVariableDeclaration

export interface EnvRuntimeConfigOptions {
  [key: string]: EnvRuntimeConfigValue
}


export interface EnvDiagnosticEntry {
  exposed: string
  key: string
  masked: boolean
  mode: EnvMode
  source: string
  status: "defaulted" | "missing" | "valid"
  timing: string
  type?: string
}

export interface ResolvedEnvEntry {
  key: string
  masked: boolean
  source: string
  type: string
  value: unknown
}

interface EnvRegistryEntry {
  default?: unknown
  required: boolean
  schema?: EnvValueSchema
  schemaModule?: EnvSchemaModuleReference
  secret: boolean
  source: Extract<EnvSource, { kind: "env" | "provider" }>
}

interface EnvRuntimeLiteralEntry {
  kind: "literal"
  value: EnvRuntimeStaticValue
}

export type EnvRuntimeRegistryValue = EnvRegistryEntry | EnvRuntimeLiteralEntry | EnvRuntimeRegistry

declare const serverEnvType: unique symbol

export interface EnvRuntimeRegistry<TServerEnv extends Record<string, unknown> = Record<string, unknown>> {
  [key: string]: EnvRuntimeRegistryValue
  readonly [serverEnvType]?: (value: TServerEnv) => void
}

/** Server Env. ViteHub generates its fields from the Env declarations into `.vitehub/types/`. */
export interface ServerEnv {}
/** Public Env. ViteHub generates its fields from the Env declarations into `.vitehub/types/`. */
export interface PublicEnv {}
export type ReadonlyServerEnv = DeepReadonly<ServerEnv>

export interface EnvProviderContext<TEnv extends Record<string, unknown> = Record<string, unknown>> {
  env: DeepReadonly<TEnv>
  access?: EnvAccessContext
  signal?: AbortSignal
}

export type EnvProviderValues = Readonly<Record<string, string | undefined>>

export interface EnvProvider<TEnv extends Record<string, unknown> = Record<string, unknown>> {
  management?: EnvManagement
  read(input: EnvProviderContext<TEnv> & { keys: readonly string[] }): EnvProviderValues | Promise<EnvProviderValues>
}

export type EnvProviders = Record<string, EnvProvider>

export interface LoadServerEnvOptions {
  access?: EnvAccessContext
  providers?: EnvProviders
  signal?: AbortSignal
}

export type DeepReadonly<T> = T extends SecretEnv<unknown>
  ? T
  : T extends (...args: infer TArguments) => infer TResult
  ? (...args: TArguments) => TResult
  : T extends object
    ? { readonly [TKey in keyof T]: DeepReadonly<T[TKey]> }
    : T

export type ServerEnvInspectionStatus = "available" | "defaulted" | "error" | "invalid" | "missing"

/** A `ServerEnvDescriptionEntry` with the host status of the declaration. Inspection never returns values. */
export interface ServerEnvInspectionEntry extends ServerEnvDescriptionEntry {
  /** The host variable name that supplied the value, one of `names`. Omitted when no name is set. */
  name?: string
  status: ServerEnvInspectionStatus
  /** Which kind of variable name supplied an env value: the canonical `VITEHUB_<PATH>` name, or a conventional name. */
  via?: "canonical" | "conventional"
  /** The canonical name and a conventional name are both set to different values. The canonical name wins. */
  conflict?: true
}

export interface ServerEnvDescriptionEntry {
  path?: string
  description?: string
  /**
   * The host variable names of an env declaration, in read order: the canonical name such as `VITEHUB_CLIPROXY_API_KEY`
   * first, unless `canonical: false` or `prefix: false` disables it, then the `env.source()` names or the unprefixed path
   * name. The first name that is set supplies the value. Omitted for literal and provider declarations.
   */
  names?: readonly string[]
  source: "env" | "literal" | "provider"
  provider?: string
  secret: boolean
  required: boolean
  hasDefault: boolean
  /** TypeScript type of the parsed value, for example `boolean` or `"draft" | "send"`. Omitted for literals. */
  type?: string
}

/** A variable that ViteHub or a primitive reads itself, such as `VITEHUB_SECRET`. It is not an app declaration. */
export interface ViteHubEnvDescriptionEntry {
  names: readonly string[]
  /** Any variable that starts with this prefix is read too. */
  prefix?: string
  required: boolean
  secret: boolean
}

export interface ServerEnvDescription {
  entries: readonly ServerEnvDescriptionEntry[]
  /** The variables that the enabled primitives read, from their `api.deploymentEnv`. */
  viteHub?: readonly ViteHubEnvDescriptionEntry[]
}

export interface ServerEnvInspection {
  entries: readonly ServerEnvInspectionEntry[]
}

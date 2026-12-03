import { isRecord } from "@vite-hub/internal/object"

import { authErrorDiagnostics } from "./error-diagnostics.ts"

import type { BetterAuthOptions } from "better-auth"
import type { AuthDefinition, AuthDefinitionInput } from "./types.ts"

type UserAdditionalFields = NonNullable<NonNullable<BetterAuthOptions["user"]>["additionalFields"]>

/** What a part of the Auth Definition can add. Every other option stays in `defineAuth()`. */
export interface AuthExtensionOptions {
  /** Better Auth server plugins, added after the plugins of the Definition. */
  plugins?: NonNullable<BetterAuthOptions["plugins"]>
  user?: {
    /** Fields of the `user` table. A field that another source declares must have the same attributes. */
    additionalFields?: UserAdditionalFields
  }
}

/** A part of the Auth Definition, from `extendAuth()` in `server/auth.extend.ts`. */
export interface AuthExtension<TOptions extends AuthExtensionOptions = AuthExtensionOptions> {
  extension: TOptions
}

/** `TOptions` with each key outside `TKeys` as `never`, so the editor reports an option that a part cannot set. */
export type OnlyKeys<TOptions, TKeys extends PropertyKey> = TOptions & { [Key in Exclude<keyof TOptions, TKeys>]: never }

type OnlyExtensionOptions<TOptions extends AuthExtensionOptions> = OnlyKeys<TOptions, keyof AuthExtensionOptions>
  & { user?: OnlyKeys<NonNullable<TOptions["user"]>, "additionalFields"> }

/** The options of a part. The build scanner checks the same keys in the source. */
export const authExtensionKeys: ReadonlySet<string> = new Set(["plugins", "user"])

/**
 * A part of the Auth Definition: Better Auth server plugins and `user` fields that a Nuxt layer, or the app, adds to
 * the Definition of `server/auth.ts`. Export it as the default export of `server/auth.extend.ts`.
 */
export function extendAuth<const TOptions extends AuthExtensionOptions>(options: OnlyExtensionOptions<TOptions>): AuthExtension<TOptions> {
  const option = Object.keys(options).find(key => !authExtensionKeys.has(key))
    ?? Object.keys(options.user ?? {}).filter(key => key !== "additionalFields").map(key => `user.${key}`)[0]
  if (option) throw authErrorDiagnostics.AUTH_EXTENSION_OPTION_INVALID({ option })
  return { extension: options }
}

/** One file of the resolved source list, with the plugin ids it adds. */
export interface AuthPluginSource {
  file: string
  ids: readonly string[]
}

/** Fails when two sources add a plugin with the same id, or one source adds it twice. */
export function assertUniquePluginIds(sources: readonly AuthPluginSource[]): void {
  const owners = new Map<string, string>()
  for (const { file, ids } of sources) {
    for (const id of ids) {
      const first = owners.get(id)
      if (first !== undefined) throw authErrorDiagnostics.AUTH_DUPLICATE_PLUGIN({ plugin: id, files: [first, file] })
      owners.set(id, file)
    }
  }
}

/** The attributes that two declarations of one field do not share. */
export function differentFieldAttributes(left: object, right: object): string[] {
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].filter(key => !sameAttribute(Reflect.get(left, key), Reflect.get(right, key)))
}

function sameAttribute(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((value: unknown, index) => sameAttribute(value, right[index]))
  return isRecord(left) && isRecord(right) && Object.getPrototypeOf(left) === Object.prototype && Object.getPrototypeOf(right) === Object.prototype
    && differentFieldAttributes(left, right).length === 0
}

export const authCoreModels = ["user", "session", "account", "verification"] as const

export function effectiveFieldAttributes(attributes: object): Record<string, unknown> {
  const resolved: Record<string, unknown> = { ...attributes }
  for (const [key, fallback] of Object.entries({ required: false, unique: false, index: false, bigint: false, returned: true, input: true })) resolved[key] ??= fallback
  return resolved
}

/** One declaration of a field, with the file that declares it. */
export interface AuthFieldDeclaration<TField extends object = object> {
  model: string
  field: string
  file: string
  attributes: TField
}

/** The fields of each model, with the first declaration of each. A later declaration must have the same attributes. */
export function mergeFieldDeclarations<TField extends object>(declarations: readonly AuthFieldDeclaration<TField>[], compare: (left: TField, right: TField) => string[] = differentFieldAttributes): Record<string, Record<string, TField>> {
  const first = new Map<string, AuthFieldDeclaration<TField>>()
  const merged: Record<string, Record<string, TField>> = {}
  for (const declaration of declarations) {
    const key = `${declaration.model}.${declaration.field}`
    const existing = first.get(key)
    if (!existing) {
      first.set(key, declaration)
      ;(merged[declaration.model] ??= {})[declaration.field] = declaration.attributes
      continue
    }
    const attributes = compare(existing.attributes, declaration.attributes)
    if (attributes.length) throw authErrorDiagnostics.AUTH_FIELD_CONFLICT({ model: declaration.model, field: declaration.field, files: [existing.file, declaration.file], attributes })
  }
  return merged
}

type MergeableOptions = { plugins?: readonly unknown[] } & Partial<Record<typeof authCoreModels[number], { additionalFields?: object }>>

const pluginIds = (options: MergeableOptions): string[] => (options.plugins ?? []).flatMap(plugin => isRecord(plugin) && typeof plugin.id === "string" ? [plugin.id] : [])

const optionFields = (file: string, options: MergeableOptions): AuthFieldDeclaration[] => authCoreModels.flatMap(model => Object.entries(options[model]?.additionalFields ?? {})
  .map(([field, attributes]) => ({ model, field, file, attributes: Object(attributes) as object })))

function pluginFields(file: string, options: MergeableOptions): AuthFieldDeclaration[] {
  return (options.plugins ?? []).flatMap(plugin => {
    if (!isRecord(plugin) || !isRecord(plugin.schema)) return []
    const schema = plugin.schema
    return authCoreModels.flatMap(model => {
      const table = schema[model]
      if (!isRecord(table) || !isRecord(table.fields)) return []
      return Object.entries(table.fields).flatMap(([field, attributes]) => isRecord(attributes) ? [{ model, field, file, attributes }] : [])
    })
  })
}

const compareEffectiveFields = (left: object, right: object) => differentFieldAttributes(effectiveFieldAttributes(left), effectiveFieldAttributes(right))

/**
 * The Auth Definition with the plugins and `user` fields of its parts: the Definition first, then each part in the
 * order of `extensions`. A Definition callback gets them on each resolution.
 */
export function applyAuthExtensions(definition: AuthDefinition, file: string, extensions: ReadonlyArray<{ file: string, extension: AuthExtension }>): AuthDefinition {
  const parts = extensions.map(({ file, extension }) => ({ file, options: extension.extension as MergeableOptions }))
  const merge = <TOptions extends MergeableOptions>(options: TOptions): TOptions => {
    const sources = [{ file, options: options as MergeableOptions }, ...parts]
    assertUniquePluginIds(sources.map(source => ({ file: source.file, ids: pluginIds(source.options) })))
    const additional = sources.flatMap(source => optionFields(source.file, source.options))
    mergeFieldDeclarations([...additional, ...sources.flatMap(source => pluginFields(source.file, source.options))], compareEffectiveFields)
    const fields = mergeFieldDeclarations(additional.filter(field => field.model === "user"), compareEffectiveFields).user
    return {
      ...options,
      plugins: sources.flatMap(source => source.options.plugins ?? []),
      ...(fields ? { user: { ...options.user, additionalFields: fields } } : {}),
    }
  }
  const { options } = definition
  const merged: AuthDefinitionInput = typeof options === "function" ? context => merge(options(context)) : merge(options)
  return { options: merged }
}

type PluginsOf<TOptions> = TOptions extends { plugins: infer TPlugins extends readonly unknown[] } ? TPlugins : []
type UserOf<TOptions> = TOptions extends { user: infer TUser } ? TUser : {}
type UserFieldsOf<TOptions> = UserOf<TOptions> extends { additionalFields: infer TFields } ? TFields : {}

type ExtensionPlugins<TExtensions extends readonly unknown[]> = TExtensions extends readonly [AuthExtension<infer TOptions>, ...infer TRest]
  ? [...PluginsOf<TOptions>, ...ExtensionPlugins<TRest>]
  : []
type ExtensionUserFields<TExtensions extends readonly unknown[]> = TExtensions extends readonly [AuthExtension<infer TOptions>, ...infer TRest]
  ? UserFieldsOf<TOptions> & ExtensionUserFields<TRest>
  : {}

type ExtendedOptions<TOptions, TExtensions extends readonly unknown[]> = Omit<TOptions, "plugins" | "user"> & {
  plugins: [...PluginsOf<TOptions>, ...ExtensionPlugins<TExtensions>]
  user: Omit<UserOf<TOptions>, "additionalFields"> & { additionalFields: UserFieldsOf<TOptions> & ExtensionUserFields<TExtensions> }
}

/**
 * The type of an Auth Definition with its parts, which generated declarations register. `TExtensions` is the tuple of
 * the default exports of the `server/auth.extend.ts` files, in merge order.
 */
export type ExtendedAuthDefinition<TDefinition extends AuthDefinition, TExtensions extends readonly unknown[]> = {
  options: TDefinition["options"] extends (context: infer TContext) => infer TResolved
    ? (context: TContext) => ExtendedOptions<TResolved, TExtensions>
    : ExtendedOptions<TDefinition["options"], TExtensions>
}

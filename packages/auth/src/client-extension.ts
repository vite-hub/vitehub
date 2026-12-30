import { authClientErrorDiagnostics } from "./client-error-diagnostics.ts"

import type { BetterAuthClientOptions } from "better-auth"
import type { OnlyKeys } from "./extension.ts"

/**
 * The options of the app's Auth client, such as Better Auth's client plugins. Export them from `app/auth.client.ts` in
 * a Nuxt app, or from `auth.client.ts` in the Vite root, and the default client, `useUserSession()`, and the Nuxt page
 * guard use them.
 */
export function defineAuthClient<Option extends BetterAuthClientOptions>(options: Option): Option {
  return options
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
      if (first !== undefined) throw authClientErrorDiagnostics.AUTH_DUPLICATE_PLUGIN({ plugin: id, files: [first, file] })
      owners.set(id, file)
    }
  }
}

/** What a part of the Auth client options can add. Every other option stays in `defineAuthClient()`. */
export interface AuthClientExtensionOptions {
  /** Better Auth client plugins, added after the plugins of `auth.client.ts`. */
  plugins?: NonNullable<BetterAuthClientOptions["plugins"]>
}

/** A part of the Auth client options, from `extendAuthClient()` in `auth.client.extend.ts`. */
export interface AuthClientExtension<TOptions extends AuthClientExtensionOptions = AuthClientExtensionOptions> {
  extension: TOptions
}

/**
 * A part of the Auth client options: Better Auth client plugins that a Nuxt layer, or the app, adds to the options of
 * `auth.client.ts`. Export it as the default export of `auth.client.extend.ts`, which is in `app/` in a Nuxt app.
 */
export function extendAuthClient<const TOptions extends AuthClientExtensionOptions>(options: OnlyKeys<TOptions, "plugins">): AuthClientExtension<TOptions> {
  const option = Object.keys(options).find(key => key !== "plugins")
  if (option) throw authClientErrorDiagnostics.AUTH_EXTENSION_OPTION_INVALID({ file: "`extendAuthClient()`", option })
  return { extension: options }
}

/** A part with the file that exports it, as the generated client module lists them. */
export interface AuthClientExtensionSource {
  file: string
  extension: AuthClientExtension
}

const pluginIds = (options: AuthClientExtensionOptions | undefined): string[] => (options?.plugins ?? []).map(plugin => plugin.id)

/** The client options with the plugins of their parts: the options first, then each part in the order of `extensions`. */
export function applyAuthClientExtensions<TOptions extends BetterAuthClientOptions>(options: TOptions | undefined, extensions: readonly AuthClientExtensionSource[] = []): TOptions | undefined {
  if (!extensions.length) return options
  const sources = [{ file: "auth.client.ts", options }, ...extensions.map(({ file, extension }) => ({ file, options: extension.extension }))]
  assertUniquePluginIds(sources.map(source => ({ file: source.file, ids: pluginIds(source.options) })))
  // SAFETY: the result has the options of `TOptions` with more plugins, which the generated registry types.
  return { ...options, plugins: sources.flatMap(source => source.options?.plugins ?? []) } as TOptions
}

type ClientPluginsOf<TOptions> = TOptions extends { plugins: infer TPlugins extends readonly unknown[] } ? TPlugins : []

type ClientExtensionPlugins<TExtensions extends readonly unknown[]> = TExtensions extends readonly [AuthClientExtension<infer TOptions>, ...infer TRest]
  ? [...ClientPluginsOf<TOptions>, ...ClientExtensionPlugins<TRest>]
  : []

/**
 * The type of the client options with their parts, which generated declarations register. `TExtensions` is the tuple of
 * the default exports of the `auth.client.extend.ts` files, in merge order.
 */
export type ExtendedAuthClientOptions<TOptions, TExtensions extends readonly unknown[]> = Omit<TOptions, "plugins"> & {
  plugins: [...ClientPluginsOf<TOptions>, ...ClientExtensionPlugins<TExtensions>]
}

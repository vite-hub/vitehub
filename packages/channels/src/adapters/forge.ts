import { isRecord } from "@vite-hub/internal/object"

import { forgejoCapabilities, githubCapabilities, gitlabCapabilities, type ChannelCapabilities } from "../capabilities.ts"

type MaybePromise<T> = T | Promise<T>
type Secret = string | { unseal: () => string }

/** The Forges that have a Channel adapter. */
export type ForgeChannelKind = "github" | "gitlab" | "forgejo"

/** The context that the option callbacks of a Forge adapter receive. `vite-hub/agent` adds the Agent callback context. */
export interface ForgeAdapterContext {}

/** A value, or a function of the context that returns it. */
export type ForgeAdapterValue<T> = T | ((context: ForgeAdapterContext) => MaybePromise<T>) | { resolve: (context: ForgeAdapterContext) => MaybePromise<T> }

/** Options of `github()` that another package adds, such as `pullRequest` and `app` from `vite-hub/agent`. */
export interface GitHubAdapterExtensionOptions<TData, TMethods, THistoryItem> {}

/** Options of `gitlab()` that another package adds, such as `pullRequest` from `vite-hub/agent`. */
export interface GitLabAdapterExtensionOptions<TData, TMethods, THistoryItem> {}

/** Options of `forgejo()` that another package adds, such as `pullRequest` from `vite-hub/agent`. */
export interface ForgejoAdapterExtensionOptions<TData, TMethods, THistoryItem> {}

/**
 * The Channel type of a Forge adapter that another package adds, such as the Agent Channel from `vite-hub/agent`.
 * `TWorkspace` is `true` when the options check out the pull request into the Workspace.
 */
export interface ForgeAdapterDefinitions<TKind extends ForgeChannelKind, TData, TMethods, TWorkspace extends boolean> {}

export type ForgeAdapterDefinitionOf<TKind extends ForgeChannelKind, TData, TMethods, TWorkspace extends boolean> =
  ForgeAdapterDefinitions<TKind, TData, TMethods, TWorkspace> extends { definition: infer TDefinition } ? TDefinition : { readonly kind: TKind }

/** The value that `github()`, `gitlab()` and `forgejo()` return. */
export interface ForgeChannelAdapter<TDefinition extends { readonly kind: ForgeChannelKind }> {
  readonly kind: TDefinition["kind"]
  readonly channelCapabilities: ChannelCapabilities
  readonly "~channel"?: TDefinition
}

export interface GitHubChannelOptions<TData = unknown, TMethods = Record<never, never>, THistoryItem = unknown> extends GitHubAdapterExtensionOptions<TData, TMethods, THistoryItem> {}

interface ForgeInstanceOptions {
  baseUrl?: ForgeAdapterValue<string | undefined>
  token?: ForgeAdapterValue<Secret | undefined>
  webhookSecret?: ForgeAdapterValue<Secret | undefined>
  sync?: { repositories: readonly string[] }
}

export interface ForgeChannelOptions<TData = unknown, TMethods = Record<never, never>, THistoryItem = unknown> extends ForgeInstanceOptions, GitLabAdapterExtensionOptions<TData, TMethods, THistoryItem> {}

export interface ForgejoChannelOptions<TData = unknown, TMethods = Record<never, never>, THistoryItem = unknown> extends ForgeInstanceOptions, ForgejoAdapterExtensionOptions<TData, TMethods, THistoryItem> {}

/** The kind and the options of a `github()`, `gitlab()` or `forgejo()` value. */
export type ForgeChannelConfig =
  | { kind: "github", options: GitHubChannelOptions }
  | { kind: "gitlab", options: ForgeChannelOptions }
  | { kind: "forgejo", options: ForgejoChannelOptions }

const forgeChannelConfig = Symbol.for("vitehub.channels.forge")

function forgeAdapter(config: ForgeChannelConfig, channelCapabilities: ChannelCapabilities): object {
  const channel = { kind: config.kind, channelCapabilities }
  Object.defineProperty(channel, forgeChannelConfig, { value: config })
  return channel
}

/**
 * The GitHub adapter. An Agent that lists the Channel starts Invocations from GitHub webhooks, such as a pull request
 * comment that mentions the App. The pull request options come from `vite-hub/agent`.
 */
export function github<TData = unknown, const TMethods = Record<never, never>, THistoryItem = unknown>(options: GitHubChannelOptions<TData, TMethods, THistoryItem> & { pullRequest: true | { workspace?: true | { mount?: string } } }): ForgeChannelAdapter<ForgeAdapterDefinitionOf<"github", TData, TMethods, true>>
export function github<TData = unknown, const TMethods = Record<never, never>, THistoryItem = unknown>(options?: GitHubChannelOptions<TData, TMethods, THistoryItem>): ForgeChannelAdapter<ForgeAdapterDefinitionOf<"github", TData, TMethods, false>>
export function github(options: GitHubChannelOptions = {}): object {
  return forgeAdapter({ kind: "github", options }, githubCapabilities)
}

/** The GitLab adapter. It reads its instance URL, token and webhook secret from the options or Server Env `gitlab`. */
export function gitlab<TData = unknown, const TMethods = Record<never, never>, THistoryItem = unknown>(options?: ForgeChannelOptions<TData, TMethods, THistoryItem>): ForgeChannelAdapter<ForgeAdapterDefinitionOf<"gitlab", TData, TMethods, false>>
export function gitlab(options: ForgeChannelOptions = {}): object {
  return forgeAdapter({ kind: "gitlab", options }, gitlabCapabilities)
}

/** The Forgejo adapter. It reads its instance URL, token and webhook secret from the options or Server Env `forgejo`. */
export function forgejo<TData = unknown, const TMethods = Record<never, never>, THistoryItem = unknown>(options?: ForgejoChannelOptions<TData, TMethods, THistoryItem>): ForgeChannelAdapter<ForgeAdapterDefinitionOf<"forgejo", TData, TMethods, false>>
export function forgejo(options: ForgejoChannelOptions = {}): object {
  return forgeAdapter({ kind: "forgejo", options }, forgejoCapabilities)
}

/** The kind and the options of a value from `github()`, `gitlab()` or `forgejo()`, or `undefined` for other values. */
export function getForgeChannelConfig(value: unknown): ForgeChannelConfig | undefined {
  if (!isRecord(value)) return undefined
  const config: unknown = Reflect.get(value, forgeChannelConfig)
  return isForgeChannelConfig(config) ? config : undefined
}

function isForgeChannelConfig(value: unknown): value is ForgeChannelConfig {
  return isRecord(value) && (value.kind === "github" || value.kind === "gitlab" || value.kind === "forgejo") && isRecord(value.options)
}

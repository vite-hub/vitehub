import { resolveBuildHost } from "@vite-hub/internal/deployment"
import { resolveViteHubProjectRoot } from "@vite-hub/internal/build/vite"

import { configFilePlugin, layerViteHubOptions, loadVitehubConfig, withDefaultHost } from "./config-file.ts"
import { withShortInspect } from "./hook-errors.ts"
import { startPackageChecks } from "./internal/optional-owners.ts"
import { includedNitro } from "./nitro-plugin.ts"
import { viteHubPlugins } from "./plugins.ts"

import type { PluginOption } from "vite"
import type { ViteHubOptions } from "./plugins.ts"

export { defineVitehubConfig, loadVitehubConfig } from "./config-file.ts"
export { detectHost } from "./deployment.ts"
export type { ViteHubHost } from "./deployment.ts"

export type {
  AgentInvocationsDefault,
  AgentInvocationsDefaultJournal,
  AgentOptions,
  AuthOptions,
  BlobOptions,
  BrowserOptions,
  CacheOptions,
  ChannelsOptions,
  CloudflareOptions,
  ConnectionsOptions,
  ConsoleOptions,
  DatabaseOptions,
  DeployOptions,
  EmailOptions,
  EnvOptions,
  EventLoopWarningOptions,
  HealthOptions,
  I18nOptions,
  KVOptions,
  LogsOptions,
  ObservabilityEvlogOptions,
  ObservabilityOptions,
  QueueOptions,
  RateLimitOptions,
  RealtimeOptions,
  RedirectsOptions,
  SameOriginWritesOptions,
  SandboxTaskOptions,
  ScheduleOptions,
  SecurityHeaders,
  SecurityOptions,
  SeoOptions,
  SystemdOptions,
  ViteHubDeviceOptions,
  ViteHubNodeOptions,
  ViteHubOptions,
  ViteHubQueueOptions,
  WebContainerOptions,
  WorkflowOptions,
  WorkspaceOptions,
} from "./plugins.ts"

/**
 * The ViteHub Vite plugins and Nitro, the server of the app. Nitro steps aside when the app adds `nitro()` itself.
 * Inline options win over the options of `vitehub.config.ts`.
 */
export function vitehub(options: ViteHubOptions = {}): PluginOption[] {
  try {
    startPackageChecks()
    const config = loadVitehubConfig(resolveViteHubProjectRoot(process.cwd()))
    const layered = layerViteHubOptions(config.file, [["file", config.options], ["inline", options]])
    return [...viteHubPlugins(layered.options, false), configFilePlugin(withDefaultHost(layered, resolveBuildHost(layered.options.host)), true), includedNitro()]
  }
  catch (error) {
    throw withShortInspect(error)
  }
}

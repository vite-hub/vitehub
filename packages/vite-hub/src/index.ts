import { withShortInspect } from "./hook-errors.ts"
import { startPackageChecks } from "./internal/optional-owners.ts"
import { sharedRuntimePlugin } from "./internal/shared-runtime.ts"
import { viteConfigFilePlugins } from "./internal/vite-config-file.ts"
import { withNitroHostPlugins } from "./nitro-host-plugins.ts"
import { includedNitro } from "./nitro-plugin.ts"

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
  AnalyticsOptions,
  BrowserOptions,
  CacheOptions,
  ChannelsOptions,
  CloudflareOptions,
  CompressMode,
  CompressOption,
  CompressOptions,
  CompressPolicy,
  ConnectionsOptions,
  ConsoleOptions,
  DatabaseOptions,
  DeployOptions,
  EmailOptions,
  Encoding,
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
    return [sharedRuntimePlugin(), ...viteConfigFilePlugins(options, withNitroHostPlugins(options)), includedNitro()]
  }
  catch (error) {
    throw withShortInspect(error)
  }
}

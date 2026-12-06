import { withShortInspect } from "./hook-errors.ts"
import { startPackageChecks } from "./internal/optional-owners.ts"
import { hasNitroConfigFile, withNitroConfigHost } from "./nitro-config-host.ts"
import { includedNitro } from "./nitro-plugin.ts"
import { viteHubPlugins } from "./plugins.ts"

import type { PluginOption } from "vite"
import type { ViteHubOptions } from "./plugins.ts"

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

/** The ViteHub Vite plugins and Nitro, the server of the app. Nitro steps aside when the app adds `nitro()` itself. */
export function vitehub(options: ViteHubOptions = {}): PluginOption[] {
  try {
    startPackageChecks()
    const root = process.cwd()
    if (!hasNitroConfigFile(root)) return [...viteHubPlugins(options, false), includedNitro()]
    const plugins = withNitroConfigHost(options, root).then(resolved => viteHubPlugins(resolved, false)).catch((error: unknown) => { throw withShortInspect(error) })
    return [plugins, includedNitro()]
  }
  catch (error) {
    throw withShortInspect(error)
  }
}

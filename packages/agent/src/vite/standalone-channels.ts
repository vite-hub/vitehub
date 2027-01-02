import { discoverChannelDefinitions, discoverInboundChannels } from "@vite-hub/channels/vite"
import { resolveBuildRunner } from "@vite-hub/internal/deployment"

import { agentDiagnostics } from "../agent-diagnostics.ts"

import type { InboundChannel } from "@vite-hub/channels/vite"

/** A Channel module in `server/channels` that an Agent hosts. */
export interface StandaloneChannel extends InboundChannel {
  /**
   * The Agent that hosts the Channel's webhook route when no Agent lists the Channel, `channel-<name>`. It is not a
   * public Agent Definition. An Agent that lists the Channel by name hosts it instead.
   */
  agent: string
}

/** Every Channel module in `server/channels`, for the registry that resolves `defineAgent({ channels: [name] })`. */
export function discoverAgentChannelModules(serverDirs: string[]): Array<{ handler: string, name: string }> {
  return discoverChannelDefinitions({ mode: "server-channels", scanDirs: serverDirs }).map(({ handler, name }) => ({ handler, name }))
}

/** The Channel modules of `discoverInboundChannels()`, each with the Agent that hosts it. The app keeps them, so a runner has none. */
export function discoverStandaloneChannels(rootDir: string, serverDirs?: string[]): StandaloneChannel[] {
  if (resolveBuildRunner()) return []
  return discoverInboundChannels(rootDir, serverDirs).map(channel => ({ ...channel, agent: `channel-${channel.name}` }))
}

/** Adds a webhook alias for each path of each standalone Channel. A path that already selects another target is an error. */
export function standaloneChannelWebhookAliases(
  channels: readonly StandaloneChannel[],
  aliases: Record<string, { agent: string, webhook: string }> = {},
): Record<string, { agent: string, webhook: string }> {
  const result = { ...aliases }
  const normalized = new Map(Object.entries(aliases).map(([path, target]) => [normalizeAliasPath(path), { path, target }]))
  for (const channel of channels) {
    for (const path of channel.paths) {
      const existing = normalized.get(normalizeAliasPath(path))
      if (existing) {
        if (aliases[existing.path]) continue
        if (existing.target?.agent === channel.agent && existing.target?.webhook === channel.name) continue
        throw agentDiagnostics.AGENT_CHANNEL_WEBHOOK_PATH_TAKEN({ channel: channel.handler, path, target: `${existing.target?.agent}/${existing.target?.webhook}` })
      }
      const target = { agent: channel.agent, webhook: channel.name }
      normalized.set(normalizeAliasPath(path), { path, target })
      result[path] = target
    }
  }
  return result
}

function normalizeAliasPath(path: string): string {
  return `/${path.replace(/^\/+/, "")}`.replace(/\/+$/, "") || "/"
}

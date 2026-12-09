import { forgejo as forgejoAdapter, github as githubAdapter, gitlab as gitlabAdapter, type ForgeChannelOptions, type ForgejoChannelOptions, type GitHubChannelOptions } from "@vite-hub/channels/adapters"

import type { AgentChannelDefinition } from "../../src/types.ts"
import { agentForgeChannel } from "../../src/channels.ts"

function agentChannel(value: unknown): AgentChannelDefinition {
  const channel = agentForgeChannel(value)
  if (!channel) throw new Error("Expected a forge Channel.")
  return channel
}

export const github = (options?: GitHubChannelOptions) => agentChannel(githubAdapter(options))
export const gitlab = (options?: ForgeChannelOptions) => agentChannel(gitlabAdapter(options))
export const forgejo = (options?: ForgejoChannelOptions) => agentChannel(forgejoAdapter(options))

export const generatedAgentNameTypes = ".vitehub/types/agents.d.ts"

/**
 * Declares the discovered Agent names, so `useAgent()` rejects an unknown name at compile time.
 * Inline Agent Channels join the Channel names, so `useChannel()` accepts them with Chat SDK send options.
 */
export function renderAgentNameTypes(definitions: { name: string }[], inlineChannels: readonly string[] = []): string {
  const channels = [...new Set(inlineChannels)].sort()
  return [
    "declare global {",
    "  interface ViteHubAgentRegistry {",
    ...[...new Set(definitions.map(definition => definition.name))].sort().map(name => `    ${JSON.stringify(name)}: true`),
    "  }",
    ...channels.length
      ? [
          "  interface ViteHubChannelDefinitionModules {",
          ...channels.map(name => `    ${JSON.stringify(name)}: { default: { adapter: import("@vite-hub/channels/adapters").ChatConnector } }`),
          "  }",
        ]
      : [],
    "}",
    "",
    "export {}",
    "",
  ].join("\n")
}

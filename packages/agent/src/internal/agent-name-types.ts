export const generatedAgentNameTypes = ".vitehub/types/agents.d.ts"

/** Declares the discovered Agent names, so `useAgent()` rejects an unknown name at compile time. */
export function renderAgentNameTypes(definitions: { name: string }[]): string {
  return [
    "declare global {",
    "  interface ViteHubAgentRegistry {",
    ...[...new Set(definitions.map(definition => definition.name))].sort().map(name => `    ${JSON.stringify(name)}: true`),
    "  }",
    "}",
    "",
    "export {}",
    "",
  ].join("\n")
}

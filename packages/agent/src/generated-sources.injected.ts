/** The `driver` of the host Agent of a standalone Channel. Its `run()` fails, because the Channel trigger must pick an Agent with a task. */
export function standaloneChannelDriverSource(channel: string): string {
  return `{ run() { throw new Error(${JSON.stringify(`[vitehub] The trigger of Channel "${channel}" must select an Agent with a task.`)}) } }`
}

/** The ChatGPT model provider module of an app without Connections. */
export const chatgptWithoutConnectionsSource = `export function createOpenAI() { throw new Error(${JSON.stringify("[vitehub] The ChatGPT model needs Connections. Enable connections in vitehub() and rebuild.")}) }`

function excludedProvider(name: string, factory: string): [string, string] {
  const message = `[vitehub] This build excludes @ai-sdk/${name} from Gateways. Add "${name}" to agent.models.providers and rebuild.`
  return [`@ai-sdk/${name}`, `export function ${factory}() { throw new Error(${JSON.stringify(message)}) }`]
}

export const excludedGatewayProviderSources = new Map([
  excludedProvider("openai", "createOpenAI"),
  excludedProvider("anthropic", "createAnthropic"),
  excludedProvider("openai-compatible", "createOpenAICompatible"),
])

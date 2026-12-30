import { consoleOAuthScopes } from "@vite-hub/internal/console-operations"

export const consoleMcpScopes = Object.keys(consoleOAuthScopes)

const scopes = consoleMcpScopes.map(scope => `\`${scope}\``).join(", ")

/** Guidance shared by the public and account MCP endpoints. */
export const consoleMcpInstructions = `The public endpoint \`/mcp\` serves only docs tools. For \`whoami\`, connect to \`/mcp/account\` instead of \`/mcp\`. On the account endpoint, some tools need OAuth scopes: ${scopes}. \`tools/list\` hides tools when the client grant lacks their scopes. Call \`whoami\` on \`/mcp/account\` to see the granted and missing scopes and the tools that each missing scope unlocks. To get a missing scope, ask the user to reconnect to \`/mcp/account\` and approve it.`

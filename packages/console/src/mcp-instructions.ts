import { consoleOAuthScopes } from "@vite-hub/internal/console-operations"

const scopes = Object.keys(consoleOAuthScopes).map(scope => `\`${scope}\``).join(" and ")

/** What `initialize` tells an Agent about the account MCP. */
export const consoleMcpInstructions = `This is the ViteHub account MCP. Tools that change teams, members, invitations, apps between teams, or API keys need the OAuth scopes ${scopes}. \`tools/list\` hides a tool when the grant of this client lacks its scope, so a missing tool may exist. Call \`whoami\` to see the scopes that the grant has and lacks, and the tools that each missing scope unlocks. To get a missing scope, ask the user to connect this client again and approve the scopes. A failed call says what went wrong.`

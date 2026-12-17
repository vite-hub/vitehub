import { consoleCredentialsFile, consoleTeamVariable, consoleTokenVariable, dateFormat } from "../console-auth.ts"

import type { ConsoleFormatters, ConsoleNamespaceDescriptions } from "./formatter.ts"

export const descriptions: ConsoleNamespaceDescriptions = {
  whoami: `Show the person, the key, and the team that the call acts on, for the Console API key: ${consoleTokenVariable}, else the key of \`vitehub login\`. A key from \`vitehub login\` is account-wide: it acts on any team that you are in, the default team of the key unless --team or ${consoleTeamVariable} names one.`,
  account: "Manage your account in the ViteHub Console. Each command matches a tool of the Console MCP. Needs `vitehub login`.",
}

export const formatters: ConsoleFormatters = {
  "account.whoami": ({ key, projectIds, roles, team, user }, { credential, env, origin, teamChosen }) => {
    const source = credential.source === "env" ? consoleTokenVariable : consoleCredentialsFile(env)
    const expiresAt = key?.expiresAt ?? credential.saved?.expiresAt
    const accountWide = key?.accountWide === true
    const scope = projectIds ? `${projectIds.length} project${projectIds.length === 1 ? "" : "s"}` : "every project of the team"
    const person = `${user.name ?? user.email ?? user.id}${user.name && user.email ? ` (${user.email})` : ""}`
    return [
      `${person} in team ${team.name} (${roles.join(", ")}) on ${origin}`,
      `Key from ${source}, ${accountWide ? "account-wide, " : ""}for ${scope}${expiresAt === undefined ? "" : `, expires on ${dateFormat.format(new Date(expiresAt))}`}.`,
      ...(accountWide ? [`It acts on every team that you are in. This call acts on team ${team.name}, ${teamChosen ? "the team that you chose" : "the default team of the key"}. Pass --team <id|slug> to act on another.`] : []),
    ].join("\n")
  },
  "account.update": result => `Your name is now ${result.user.name}.`,
}

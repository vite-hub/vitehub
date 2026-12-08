import { consoleCredentialsFile, consoleTeamVariable, consoleTokenVariable, dateFormat } from "../console-auth.ts"
import { callConsole, write } from "./call.ts"

import type { ConsoleNamespaceDescriptions, ConsolePresenters } from "./call.ts"

export const descriptions: ConsoleNamespaceDescriptions = {
  whoami: `Show the person, the key, and the team that the call acts on, for the Console API key: ${consoleTokenVariable}, else the key of \`vitehub login\`. A key from \`vitehub login\` is account-wide: it acts on any team that you are in, the default team of the key unless --team or ${consoleTeamVariable} names one.`,
  account: "Manage your account in the ViteHub Console. Each command matches a tool of the Console MCP. Needs `vitehub login`.",
}

export const presenters: ConsolePresenters = {
  "account.whoami": async (call) => {
    const { key, projectIds, roles, team, user } = await callConsole(call, "account.whoami")
    const source = call.credential.source === "env" ? consoleTokenVariable : consoleCredentialsFile(call.context.env)
    const expiresAt = key?.expiresAt ?? call.credential.saved?.expiresAt
    const accountWide = key?.accountWide === true
    const teamChosen = call.input.team !== undefined
    const scope = projectIds ? `${projectIds.length} project${projectIds.length === 1 ? "" : "s"}` : "every project of the team"
    const person = `${user.name ?? user.email ?? user.id}${user.name && user.email ? ` (${user.email})` : ""}`
    return write(
      call,
      { accountWide, ...(expiresAt === undefined ? {} : { expiresAt: new Date(expiresAt).toISOString() }), projectIds, roles, source, team, teamChosen, user },
      `${person} in team ${team.name} (${roles.join(", ")}) on ${call.client.origin}\nKey from ${source}, ${accountWide ? "account-wide, " : ""}for ${scope}${expiresAt === undefined ? "" : `, expires on ${dateFormat.format(new Date(expiresAt))}`}.\n`
        + (accountWide ? `It acts on every team that you are in. This call acts on team ${team.name}, ${teamChosen ? "the team that you chose" : "the default team of the key"}. Pass --team <id|slug> to act on another.\n` : ""),
    )
  },
  "account.update": async (call) => {
    const result = await callConsole(call, "account.update")
    return write(call, result, `Your name is now ${result.user.name}.\n`)
  },
}

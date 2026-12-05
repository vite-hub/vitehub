import { consoleCredentialsFile, consoleTokenVariable, dateFormat } from "../console-auth.ts"
import { callConsole, write } from "./call.ts"

import type { ConsoleNamespaceDescriptions, ConsolePresenters } from "./call.ts"

export const descriptions: ConsoleNamespaceDescriptions = {
  whoami: `Show the person and the team of the Console API key: ${consoleTokenVariable}, else the key of \`vitehub login\`.`,
  account: "Manage your account in the ViteHub Console. Each command matches a tool of the Console MCP. Needs `vitehub login`.",
}

export const presenters: ConsolePresenters = {
  "account.whoami": async (call) => {
    const { key, projectIds, roles, team, user } = await callConsole(call, "account.whoami")
    const source = call.credential.source === "env" ? consoleTokenVariable : consoleCredentialsFile(call.context.env)
    const expiresAt = key?.expiresAt ?? call.credential.saved?.expiresAt
    const scope = projectIds ? `${projectIds.length} project${projectIds.length === 1 ? "" : "s"}` : "every project of the team"
    const person = `${user.name ?? user.email ?? user.id}${user.name && user.email ? ` (${user.email})` : ""}`
    return write(
      call,
      { ...(expiresAt === undefined ? {} : { expiresAt: new Date(expiresAt).toISOString() }), projectIds, roles, source, team, user },
      `${person} in team ${team.name} (${roles.join(", ")}) on ${call.client.origin}\nKey from ${source}, for ${scope}${expiresAt === undefined ? "" : `, expires on ${dateFormat.format(new Date(expiresAt))}`}.\n`,
    )
  },
}

import { checkProblem } from "../console-apps.ts"
import { setupExitCodes, table } from "../envelope.ts"
import { callConsole, write } from "./call.ts"

import type { ConsoleApp } from "../console-apps.ts"
import type { ConsoleNamespaceDescriptions, ConsolePresenters } from "./call.ts"

export const descriptions: ConsoleNamespaceDescriptions = {
  apps: "List, link, check, rename, move, and unlink the apps of your team in the ViteHub Console. Each command matches a tool of the Console MCP. Needs `vitehub login`.",
}

function appName(app: ConsoleApp): string {
  return app.label ? `${app.label} (${app.url})` : app.url
}

export const presenters: ConsolePresenters = {
  "apps.check": async (call) => {
    const check = await callConsole(call, "apps.check")
    write(call, check, check.linked ? `The app answers signed requests of ${call.client.origin}.\n` : `The app does not accept the Console yet: ${checkProblem(check)}\n`)
    return check.linked ? setupExitCodes.done : setupExitCodes.error
  },
  "apps.link": async (call) => {
    const result = await callConsole(call, "apps.link")
    const { app, created, next, script, variable } = result
    const lines = [`${created ? "Linked" : "Already linked"} ${script === undefined ? "" : "the site "}${appName(app)} as ${app.id}.`, script ?? variable, next]
    return write(call, result, `${lines.filter(line => line !== undefined).join("\n")}\n`)
  },
  "apps.list": async (call) => {
    const { apps, team } = await callConsole(call, "apps.list")
    const rows = apps.map(app => [app.id, app.label ?? "", app.url, app.keyVariable ? "app" : "site"])
    return write(call, { apps, team }, apps.length
      ? `${table([["id", "label", "url", "kind"], ...rows])}\n`
      : `Team ${team.name} has no apps. Run \`vitehub apps link <url>\`, or \`vitehub deploy\` in the app folder.\n`)
  },
  "apps.move": async (call) => {
    const result = await callConsole(call, "apps.move")
    return write(call, result, `Moved ${appName(result.app)} from ${result.from.name} to ${result.to.name}.${result.revokedKeys ? ` Revoked ${result.revokedKeys} API key${result.revokedKeys === 1 ? "" : "s"} that only named it.` : ""}\n`)
  },
  "apps.rename": async (call) => {
    const { app } = await callConsole(call, "apps.rename")
    return write(call, { app }, `Renamed ${app.id} to ${appName(app)}.\n`)
  },
  "apps.unlink": async (call) => {
    const result = await callConsole(call, "apps.unlink")
    return write(call, result, `Unlinked ${appName(result.app)}.${result.next ? ` ${result.next}` : ""}\n`)
  },
}

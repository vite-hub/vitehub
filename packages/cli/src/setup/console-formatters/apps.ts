import { checkProblem } from "../console-apps.ts"
import { table } from "../envelope.ts"

import type { ConsoleApp } from "../console-apps.ts"
import type { ConsoleFormatters, ConsoleNamespaceDescriptions } from "./formatter.ts"

export const descriptions: ConsoleNamespaceDescriptions = {
  apps: "Manage the apps of your team in the ViteHub Console. You can list, link, check, rename, move, and archive them. Each command matches a tool of the Console MCP. Needs `vitehub login`.",
}

function appName(app: ConsoleApp): string {
  return app.label ? `${app.label} (${app.url})` : app.url
}

export const formatters: ConsoleFormatters = {
  "apps.archive": result => `Moved ${appName(result.app)} to Trash. Run \`vitehub trash restore app ${result.archived}\` to restore it.`,
  "apps.check": (check, { origin }) => check.linked ? `The app answers signed requests of ${origin}.` : `The app does not accept the Console yet: ${checkProblem(check)}`,
  "apps.link": ({ app, created, next, script, variable }) => {
    const lines = [`${created ? "Linked" : "Already linked"} ${script === undefined ? "" : "the site "}${appName(app)} as ${app.id}.`, script ?? variable, next]
    return lines.filter(line => line !== undefined).join("\n")
  },
  "apps.list": ({ apps, team }) => apps.length
    ? table([["id", "label", "url", "kind"], ...apps.map(app => [app.id, app.label ?? "", app.url, app.keyVariable ? "app" : "site"])])
    : `Team ${team.name} has no apps. Run \`vitehub apps link <url>\`, or \`vitehub deploy\` in the app folder.`,
  "apps.move": result => `Moved ${appName(result.app)} from ${result.from.name} to ${result.to.name}.${result.revokedKeys ? ` Revoked ${result.revokedKeys} API key${result.revokedKeys === 1 ? "" : "s"} that only named it.` : ""}`,
  "apps.rename": ({ app }) => `Renamed ${app.id} to ${appName(app)}.`,
}

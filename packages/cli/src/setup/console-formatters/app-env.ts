import { table } from "../envelope.ts"

import type { ConsoleFormatters, ConsoleNamespaceDescriptions } from "./formatter.ts"

export const descriptions: ConsoleNamespaceDescriptions = {
  "app-env": "Manage the env values that the ViteHub Console keeps for an app. You can list, set, reveal, and delete them. `vitehub app-env reveal` prints secret values, so only the CLI and the Console have it, not the MCP. `vitehub env` diffs, pushes, and pulls the env of a project. Needs `vitehub login`.",
}

export const formatters: ConsoleFormatters = {
  "app-env.delete": result => `Deleted ${result.deleted} from ${result.stage}.`,
  "app-env.list": result => result.variables.length
    ? table([["name", "updated"], ...result.variables.map(variable => [variable.name, variable.updatedAt])])
    : `The stage ${result.stage} has no env variables.`,
  "app-env.reveal": ({ stage, values }) => {
    const lines = Object.entries(values).map(([name, value]) => `${name}=${JSON.stringify(value)}`)
    return lines.length ? lines.join("\n") : `The stage ${stage} has no such env variables.`
  },
  "app-env.set": result => `Set ${result.variable.name} in ${result.stage}.`,
}

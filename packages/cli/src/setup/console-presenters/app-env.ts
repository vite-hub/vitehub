import { table } from "../envelope.ts"
import { callConsole, write } from "./call.ts"

import type { ConsoleNamespaceDescriptions, ConsolePresenters } from "./call.ts"

export const descriptions: ConsoleNamespaceDescriptions = {
  "app-env": "List, set, reveal, and delete the env values that the ViteHub Console keeps for an app. `vitehub app-env reveal` prints secret values, so only the CLI and the Console have it, not the MCP. `vitehub env` diffs, pushes, and pulls the env of a project. Needs `vitehub login`.",
}

export const presenters: ConsolePresenters = {
  "app-env.delete": async (call) => {
    const result = await callConsole(call, "app-env.delete")
    return write(call, result, `Deleted ${result.deleted} from ${result.stage}.\n`)
  },
  "app-env.list": async (call) => {
    const result = await callConsole(call, "app-env.list")
    return write(call, result, result.variables.length
      ? `${table([["name", "updated"], ...result.variables.map(variable => [variable.name, variable.updatedAt])])}\n`
      : `The stage ${result.stage} has no env variables.\n`)
  },
  "app-env.reveal": async (call) => {
    const result = await callConsole(call, "app-env.reveal")
    const lines = Object.entries(result.values).map(([name, value]) => `${name}=${JSON.stringify(value)}`)
    return write(call, result, lines.length ? `${lines.join("\n")}\n` : `The stage ${result.stage} has no such env variables.\n`)
  },
  "app-env.set": async (call) => {
    const result = await callConsole(call, "app-env.set")
    return write(call, result, `Set ${result.variable.name} in ${result.stage}.\n`)
  },
}

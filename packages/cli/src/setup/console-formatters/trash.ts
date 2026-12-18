import { table } from "../envelope.ts"

import type { ConsoleFormatters, ConsoleNamespaceDescriptions } from "./formatter.ts"

export const descriptions: ConsoleNamespaceDescriptions = {
  trash: "List and restore the apps and teams in the Trash of the ViteHub Console. Each command matches a tool of the Console MCP. Only a person who is signed in to the Console deletes an item forever. Needs `vitehub login`.",
}

export const formatters: ConsoleFormatters = {
  "trash.list": ({ items }) => items.length
    ? table([["kind", "id", "name", "team", "archived by", "archived at"], ...items.map(item => [item.kind, item.id, item.name, item.team.name, item.archivedBy.name ?? item.archivedBy.id, new Date(item.archivedAt).toISOString()])])
    : "Trash is empty.",
  "trash.restore": ({ restored }) => `Restored the ${restored.kind} ${restored.name} from Trash.`,
}

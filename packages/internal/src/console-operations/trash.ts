/**
 * The Trash operations of the Console account: list what is in Trash, restore an item, and delete an item forever.
 * `apps.archive` and `teams.archive` put an app or a team in Trash. Nothing leaves Trash on its own.
 *
 * Invariant: `trash.purge` is the only operation that deletes an app or a team, and it has no MCP tool and no CLI
 * command. The Console also refuses it for an API key, so only a person who is signed in to the Console deletes forever.
 */
import * as v from "valibot"

import { confirmInput, defineConsoleOperation, teamInput } from "./define.ts"

/** An app or a team in Trash. */
export interface ConsoleTrashItem {
  kind: "app" | "team"
  /** The id that `trash.restore` and `trash.purge` take. */
  id: string
  name: string
  /** The URL of an app. `null` for a team. */
  url: string | null
  /** The team of an app, or the team itself. */
  team: { id: string, name: string }
  archivedAt: number
  /** The person who moved it to Trash. `name` is `null` when the person has no account now. */
  archivedBy: { id: string, name: string | null }
  /** Whether the caller may delete it forever in the Console: an owner or admin for an app, an owner for a team. */
  purgeable: boolean
}

const trashKind = v.pipe(v.picklist(["app", "team"]), v.description("\"app\" for an app, \"team\" for a team"))
const trashId = v.pipe(v.string(), v.minLength(1), v.description("The id of the app or the team, from list_trash"))

export const trashList = defineConsoleOperation<{ items: ConsoleTrashItem[] }>()({
  name: "trash.list",
  kind: "read",
  description: "List what is in Trash: the apps of your team that an owner or admin moved there, and the teams in Trash that you are an owner or admin of. Only owners and admins of the team see its apps in Trash. A person who has no team gets only the teams. Each item has its kind and the id that restore_from_trash takes, who moved it to Trash, and when. Nothing leaves Trash on its own.",
  input: v.object({ team: teamInput }),
  mcp: { tool: "list_trash", title: "List Trash" },
  idempotent: true,
})

export const trashRestore = defineConsoleOperation<{ restored: ConsoleTrashItem }>()({
  name: "trash.restore",
  kind: "write",
  description: "Take an app or a team out of Trash. Only owners and admins of the team may. An app comes back with its key and hosted comments, and a team with its members, invitations, and API keys. For an app, pass team to choose its team. For a team, id is the team in Trash, and team has no effect. An MCP grant restores a team only with the teams:write scope, as for archive_team.",
  input: v.object({ team: teamInput, kind: trashKind, id: trashId }),
  mcp: { tool: "restore_from_trash", title: "Restore from Trash" },
  idempotent: true,
  cli: { positional: ["kind", "id"] },
  report: output => `Restored the ${output.restored.kind} ${output.restored.name} from Trash.`,
})

const consoleOnly = "Deleting forever cannot be undone, so only a person who is signed in to the Console does it, on the Trash page. An API key that calls the operation gets CONSOLE_TRASH_PURGE_FORBIDDEN."

export const trashPurge = defineConsoleOperation<{ purged: ConsoleTrashItem }>()({
  name: "trash.purge",
  kind: "destructive",
  description: "Delete an app or a team in Trash forever. Only a person who is signed in to the Console may: an owner or admin for an app, an owner for a team. An app loses its key and its hosted comment threads and replies. A team loses its members, invitations, team-bound API keys, and the apps in its Trash. It cannot be undone.",
  input: v.object({ team: teamInput, kind: trashKind, id: trashId, confirm: v.optional(confirmInput) }),
  exclude: { cli: consoleOnly, mcp: consoleOnly },
  idempotent: true,
  report: output => `Deleted the ${output.purged.kind} ${output.purged.name} forever.`,
})

export const trashOperations = [trashList, trashRestore, trashPurge] as const

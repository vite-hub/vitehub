import * as v from "valibot"

import { confirmInput, defineConsoleOperation, teamInput } from "./define.ts"

/** An app or a site that a team linked to the Console. */
export interface ConsoleApp {
  id: string
  teamId: string
  url: string
  label: string | null
  createdBy: string
  createdAt: number
  /** `null` for a site that is registered for Hosted Comments. */
  publicKey: string | null
  /** The app variable of the link, such as `VITEHUB_CONSOLE_KEY_CONSOLE_1A2B3C4D`. `null` for a site. */
  keyVariable: string | null
}

const appId = v.pipe(v.string(), v.description("The app id from list_apps"))

export const appsList = defineConsoleOperation<{ apps: ConsoleApp[], team: { id: string, name: string, role: string } }>()({
  name: "apps.list",
  kind: "read",
  description: "List the apps that your team linked to the ViteHub Console, with the id that the other app tools take. Pass team (see list_teams) to choose the team, else the tools act on the team that you opened last in the Console. A site for Hosted Comments has keyVariable null. Use list_operations to see its operations, read_operation for comments.threads and comments.get, run_operation for comments.reply and comments.resolve, and run_destructive_operation with confirm: true for comments.reopen.",
  input: v.object({ team: teamInput }),
  mcp: { tool: "list_apps", title: "List apps" },
  idempotent: true,
})

export const appsLink = defineConsoleOperation<{ app: ConsoleApp, created: boolean, next: string, script?: string, variable?: string }>()({
  name: "apps.link",
  kind: "write",
  description: "Link a deployed ViteHub app to your team. Only owners and admins of the team may link. If the team linked the same URL as an app and the Console can open its signing key, the answer returns the same link and key. If that link is in Trash, the call fails with 409 and CONSOLE_PROJECT_IN_TRASH: restore it with restore_from_trash. The answer has the variable line with the public key of the link: add it to the app's environment, set console: true in its vitehub config, deploy, then call check_app. With kind: \"site\", it registers a site for Hosted Comments or returns the existing site link, and the answer has the script tag to add to the site's pages.",
  input: v.object({
    team: teamInput,
    url: v.pipe(v.string(), v.description("The https:// URL of the app, with its base path if it has one, such as https://app.example.com")),
    label: v.optional(v.pipe(v.string(), v.description("A name for the app in the Console"))),
    kind: v.optional(v.pipe(v.literal("site"), v.description("\"site\" registers a site that is not a ViteHub app, for Hosted Comments. A site has no key."))),
  }),
  mcp: { tool: "link_app", title: "Link an app" },
  additive: true,
  idempotent: true,
  cli: { positional: ["url"] },
  report: output => output.created ? `Linked the app ${output.app.label}.` : `The app ${output.app.label} was already linked.`,
})

export const appsCheck = defineConsoleOperation<{ answer: unknown, linked: boolean, status: number, consoleEnvValues?: boolean }>()({
  name: "apps.check",
  kind: "read",
  description: "Call project.get on a linked app with a signed request. linked is true once the app has the variable of the link. Before that, the answer has status 401 and the code CONSOLE_KEY_UNKNOWN, or 500 and CONSOLE_KEY_NOT_CONFIGURED when the app has no Console key.",
  input: v.object({ id: appId, team: teamInput }),
  mcp: { tool: "check_app", title: "Check an app" },
  idempotent: true,
  openWorld: true,
  cli: { positional: ["id"] },
})

export const appsArchive = defineConsoleOperation<{ archived: string, app: ConsoleApp, next: string }>()({
  name: "apps.archive",
  kind: "write",
  description: "Move an app of your team to Trash. Only owners and admins may. The app leaves the lists, and the Console sends it no call. It keeps its key, its hosted comments, and its URL in the team, so restore_from_trash brings it back as it was. Only a person who is signed in to the Console deletes it forever.",
  input: v.object({ team: teamInput, id: appId }),
  mcp: { tool: "archive_app", title: "Move an app to Trash" },
  idempotent: true,
  cli: { positional: ["id"] },
  report: output => `Moved the app ${output.app.label} to Trash.`,
})

export const appsRename = defineConsoleOperation<{ app: ConsoleApp }>()({
  name: "apps.rename",
  kind: "write",
  description: "Rename an app or a site of your team in the ViteHub Console. Only owners and admins of the team may rename. An empty label removes the custom name. The Console shows the name reported by the app when available, or the URL's host otherwise.",
  input: v.object({
    team: teamInput,
    id: appId,
    label: v.pipe(v.string(), v.maxLength(200), v.description("The new name of the app in the Console. An empty string removes it.")),
  }),
  mcp: { tool: "rename_app", title: "Rename an app" },
  idempotent: true,
  cli: { positional: ["id", "label"] },
  report: output => `Renamed the app to ${output.app.label}.`,
})

export const appsMove = defineConsoleOperation<{ app: ConsoleApp, from: { id: string, name: string }, to: { id: string, name: string }, revokedKeys: number, next: string }>()({
  name: "apps.move",
  kind: "destructive",
  description: "Move an app from your team to another team of yours, which changes who can reach it. You must be an owner or admin of both teams. The move fails with 409 when the target team already linked the same URL, also when that link is in its Trash. The app keeps its id, key, signing key, and hosted comments. API keys of the old team that name the app lose it, and a key that named only this app is revoked. Members of the old team who are not in the target team lose their Console connection to the app. Pass confirm: true after the user agrees.",
  input: v.object({
    team: teamInput,
    id: appId,
    to: v.pipe(v.string(), v.minLength(1), v.description("The id or slug of the team that receives the app, from list_teams")),
    confirm: v.optional(confirmInput),
  }),
  oauthScope: "teams:write",
  mcp: { tool: "move_app", title: "Move an app to another team" },
  idempotent: true,
  cli: { positional: ["id"] },
  report: output => `Moved the app ${output.app.label} from ${output.from.name} to ${output.to.name}, and revoked ${output.revokedKeys} API keys.`,
})

export const appsOperations = [appsList, appsLink, appsCheck, appsArchive, appsRename, appsMove] as const

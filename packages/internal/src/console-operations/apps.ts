import * as v from "valibot"

import { defineConsoleOperation, teamInput } from "./define.ts"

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
  mcp: { name: "list_apps", title: "List apps", idempotent: true },
  cli: { namespace: "apps", command: "list" },
})

export const appsLink = defineConsoleOperation<{ app: ConsoleApp, created: boolean, next: string, script?: string, variable?: string }>()({
  name: "apps.link",
  kind: "write",
  description: "Link a deployed ViteHub app to your team. Only owners and admins of the team may link. If the team linked the same URL as an app and the Console can open its signing key, the answer returns the same link and key. The answer has the variable line with the public key of the link: add it to the app's environment, set console: true in its vitehub config, deploy, then call check_app. With kind: \"site\", it registers a site for Hosted Comments or returns the existing site link, and the answer has the script tag to add to the site's pages.",
  input: v.object({
    team: teamInput,
    url: v.pipe(v.string(), v.description("The https:// URL of the app, with its base path if it has one, such as https://app.example.com")),
    label: v.optional(v.pipe(v.string(), v.description("A name for the app in the Console"))),
    kind: v.optional(v.pipe(v.literal("site"), v.description("\"site\" registers a site that is not a ViteHub app, for Hosted Comments. A site has no key."))),
  }),
  mcp: { name: "link_app", title: "Link an app", idempotent: true },
  cli: { namespace: "apps", command: "link", positional: ["url"] },
})

export const appsCheck = defineConsoleOperation<{ answer: unknown, linked: boolean, status: number }>()({
  name: "apps.check",
  kind: "read",
  description: "Call project.get on a linked app with a signed request. linked is true once the app has the variable of the link. Before that, the answer has status 401 and the code CONSOLE_KEY_UNKNOWN, or 500 and CONSOLE_KEY_NOT_CONFIGURED when the app has no Console key.",
  input: v.object({ id: appId, team: teamInput }),
  mcp: { name: "check_app", title: "Check an app", idempotent: true, openWorld: true },
  cli: { namespace: "apps", command: "check", positional: ["id"] },
})

export const appsUnlink = defineConsoleOperation<{ unlinked: string, app: ConsoleApp, next: string }>()({
  name: "apps.unlink",
  kind: "destructive",
  description: "Unlink an app from your team. Only owners and admins may unlink. This deletes the link's private key and permanently deletes its hosted comment threads and replies. Then remove the link's variable from the app.",
  input: v.object({
    team: teamInput,
    id: appId,
    deleteHostedComments: v.optional(v.pipe(v.boolean(), v.description("Set true after the user confirms permanent deletion of hosted threads and replies."))),
  }),
  confirm: "deleteHostedComments",
  mcp: { name: "unlink_app", title: "Unlink an app", idempotent: true },
  cli: { namespace: "apps", command: "unlink", positional: ["id"] },
})

export const appsOperations = [appsList, appsLink, appsCheck, appsUnlink] as const

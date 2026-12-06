import * as access from "./access.ts"
import * as account from "./account.ts"
import * as appEnv from "./app-env.ts"
import * as apps from "./apps.ts"
import * as keys from "./keys.ts"
import * as members from "./members.ts"
import * as teams from "./teams.ts"

import type { ConsoleNamespaceDescriptions, ConsolePresenters } from "./call.ts"

export { callConsole, write } from "./call.ts"
export type { ConsoleCall } from "./call.ts"

/** The presenters of every group. A group file of this folder adds its own, and this module needs no edit. */
export const consolePresenters: ConsolePresenters = {
  ...account.presenters,
  ...apps.presenters,
  ...teams.presenters,
  ...members.presenters,
  ...keys.presenters,
  ...appEnv.presenters,
  ...access.presenters,
}

/** The help text of each CLI namespace of every group. */
export const consoleNamespaceDescriptions: ConsoleNamespaceDescriptions = {
  ...account.descriptions,
  ...apps.descriptions,
  ...teams.descriptions,
  ...members.descriptions,
  ...keys.descriptions,
  ...appEnv.descriptions,
  ...access.descriptions,
}

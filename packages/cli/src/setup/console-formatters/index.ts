import * as access from "./access.ts"
import * as account from "./account.ts"
import * as appEnv from "./app-env.ts"
import * as apps from "./apps.ts"
import * as keys from "./keys.ts"
import * as members from "./members.ts"
import * as teams from "./teams.ts"
import * as trash from "./trash.ts"

import type { ConsoleFormatters, ConsoleNamespaceDescriptions } from "./formatter.ts"

export type { AnsweringConsole } from "./formatter.ts"

/** The formatters of every group. A group file of this folder adds its own, and this module needs no edit. */
export const consoleFormatters: ConsoleFormatters = {
  ...account.formatters,
  ...apps.formatters,
  ...teams.formatters,
  ...trash.formatters,
  ...members.formatters,
  ...keys.formatters,
  ...appEnv.formatters,
  ...access.formatters,
}

/** The help text of each CLI namespace of every group. */
export const consoleNamespaceDescriptions: ConsoleNamespaceDescriptions = {
  ...account.descriptions,
  ...apps.descriptions,
  ...teams.descriptions,
  ...trash.descriptions,
  ...members.descriptions,
  ...keys.descriptions,
  ...appEnv.descriptions,
  ...access.descriptions,
}

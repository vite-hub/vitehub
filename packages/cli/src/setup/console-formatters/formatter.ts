import type { ConsoleOperationName, ConsoleOperationOutput } from "@vite-hub/internal/console-operations"
import type { ResolvedCredential } from "../console-auth.ts"

/** The Console that answered a call. */
export interface AnsweringConsole {
  credential: ResolvedCredential
  env: NodeJS.ProcessEnv
  origin: string
  /** Whether the call named its team with --team or VITEHUB_CONSOLE_TEAM. */
  teamChosen: boolean
}

/** The text of an answer in a terminal. A command without one prints the output as JSON. */
export type ConsoleFormatters = { [Name in ConsoleOperationName]?: (output: ConsoleOperationOutput<Name>, console: AnsweringConsole) => string }

/** The help text of each CLI namespace of a group, by namespace name. */
export type ConsoleNamespaceDescriptions = Record<string, string>

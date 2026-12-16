import { cliErrorDiagnostics } from "../../error-diagnostics.ts"
import { setupExitCodes, writeSetupJson } from "../envelope.ts"

import type { ViteHubCliContext } from "@vite-hub/internal/cli"
import type { ConsoleOperationName, ConsoleOperationOutput } from "@vite-hub/internal/console-operations"
import type { ConsoleClient } from "../console-apps.ts"
import type { ResolvedCredential } from "../console-auth.ts"

/** One call of a Console operation: what a presenter reads to run it and to print the answer. */
export interface ConsoleCall {
  client: ConsoleClient
  context: ViteHubCliContext
  credential: ResolvedCredential
  input: Record<string, unknown>
  json: boolean
}

/** Prints the answer of an operation. `vitehub <namespace> <command>` of an operation without a presenter prints its value. */
export type ConsolePresenter = (call: ConsoleCall) => Promise<number>

/** The presenters of one group, by operation name. A group file of this folder exports one `presenters` and one `descriptions`. */
export type ConsolePresenters = { [Name in ConsoleOperationName]?: ConsolePresenter }

/** The help text of each CLI namespace of a group, by namespace name. */
export type ConsoleNamespaceDescriptions = Record<string, string>

export async function callConsole<Name extends ConsoleOperationName>(call: ConsoleCall, name: Name): Promise<ConsoleOperationOutput<Name>> {
  const { body, status } = await call.client.request(`/api/operations/${name}`, { body: call.input, method: "POST" })
  if (body.ok !== true) {
    throw cliErrorDiagnostics.CLI_CONSOLE_REQUEST_FAILED({
      code: String(status),
      console: call.client.origin,
      fix: "Check that the Console and its proxy return the answer of the operation, not a sign-in page.",
      message: `The Console did not answer ${name} with ok: true.`,
    })
  }
  // SAFETY: A Console answer with `ok: true` holds the output of the operation in `output`.
  return body.output as ConsoleOperationOutput<Name>
}

export function write(call: ConsoleCall, result: Record<string, unknown>, text: string): number {
  if (call.json) writeSetupJson(call.context, { console: call.client.origin, ...result })
  else call.context.stdout.write(text)
  return setupExitCodes.done
}

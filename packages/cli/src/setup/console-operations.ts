/**
 * The `vitehub` commands of the Console account operations, such as `vitehub whoami`, `vitehub apps`, and `vitehub teams`. They come from the Console account operations
 * (`@vite-hub/internal/console-operations`), the same list that the Console API and the account MCP read. The generic
 * operation commands read the flags and the help from each entry. This module only adds the transport: a call goes to
 * `POST <console>/api/operations/<name>` with the API key of `vitehub login`, and a presenter prints the answer.
 *
 * Invariants: a command never prints the API key. `--json` prints `schemaVersion` first, then `console`. A call that
 * needs confirmation sends the confirm key of its operation as `true` only after `--yes`, the prompt, or the flag of
 * that key. `vitehub apps check` exits with 1 when the app is not linked.
 */
import { consoleOperationConfirmKey, consoleOperations, findConsoleOperation } from "@vite-hub/internal/console-operations"
import { operationInputJsonSchema } from "@vite-hub/internal/operations"

import { cliErrorDiagnostics } from "../error-diagnostics.ts"
import { createOperationNamespaces } from "../operations.ts"
import { consoleClient } from "./console-apps.ts"
import { consoleTeamVariable, selectConsole } from "./console-auth.ts"
import { callConsole, consoleNamespaceDescriptions, consolePresenters, write } from "./console-presenters/index.ts"
import { setupExitCodes, writeSetupError } from "./envelope.ts"

import type { ViteHubCliCommand, ViteHubCliCommandNamespace, ViteHubCliContext } from "@vite-hub/internal/cli"
import type { AnyOperation } from "@vite-hub/internal/operations"
import type { OperationTransport } from "../operations.ts"

function consoleOperationOf(operation: AnyOperation) {
  // SAFETY: This transport serves only the commands made from `consoleOperations`.
  return findConsoleOperation(operation.name) as NonNullable<ReturnType<typeof findConsoleOperation>>
}

/** `--team` and `VITEHUB_CONSOLE_TEAM` fill the `team` input of an operation that has one, unless the call names a team. */
function withTeam(operation: AnyOperation, input: Record<string, unknown>, env: NodeJS.ProcessEnv): Record<string, unknown> {
  const team = env[consoleTeamVariable]?.trim()
  if (!team || input.team !== undefined) return input
  const { properties } = operationInputJsonSchema(operation)
  return typeof properties === "object" && properties !== null && "team" in properties ? { ...input, team } : input
}

const consoleTransport: OperationTransport = {
  async connect(operation, call, context) {
    try {
      const found = consoleOperationOf(operation)
      const confirmKey = consoleOperationConfirmKey(found)
      const { origin, credential } = await selectConsole(context, call.flags.console)
      if (!credential) throw cliErrorDiagnostics.CLI_CONSOLE_SIGNED_OUT({ console: origin })
      return {
        async run(confirmed) {
          try {
            const client = consoleClient(context, credential, AbortSignal.timeout(call.timeout ?? 30_000))
            const teamInput = withTeam(operation, call.input, context.env)
            const input = confirmed && confirmKey ? { ...teamInput, [confirmKey]: true } : teamInput
            const shown = { client, context, credential, input, json: call.json }
            const present = consolePresenters[found.name]
            if (present) return await present(shown)
            const value = await callConsole(shown, found.name)
            return write(shown, { value }, `${JSON.stringify(value, null, 2)}\n`)
          }
          catch (error) {
            return writeSetupError(context, call.json, error)
          }
        },
        target: origin,
      }
    }
    catch (error) {
      return writeSetupError(context, call.json, error)
    }
  },
  confirmKey: operation => consoleOperationConfirmKey(consoleOperationOf(operation)),
  fail(error, call, context) {
    const message = error instanceof Error ? error.message : String(error)
    return writeSetupError(context, call.json, call.usage === undefined ? error : cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] ${message} Usage: ${call.usage}` }))
  },
  flags: [{
    help: ["  --console <url> The Console, such as https://console.vitehub.dev. Without it: VITEHUB_CONSOLE_URL, console.url in the app config, the only saved login, else console.vitehub.dev."],
    name: "console",
    value: "<url>",
  }],
}

function firstSentence(text: string | undefined): string {
  return /^.*?[.!?](?=\s|$)/u.exec(text ?? "")?.[0] ?? text ?? ""
}

function namespaceCommand(namespace: ViteHubCliCommandNamespace, description: string): ViteHubCliCommand {
  const base = `vitehub ${namespace.name}`
  const [only] = namespace.features
  const single = namespace.defaultFeature === namespace.name && namespace.features.length === 1 ? only : undefined
  const usage = single?.usage ?? `${base} <${namespace.features.map(feature => feature.name).join("|")}> [args...]`
  return {
    description,
    name: namespace.name,
    async run(args, context) {
      if (single) return await single.run(args, context) ?? setupExitCodes.done
      const [name, ...rest] = args
      if (name === undefined || name === "-h" || name === "--help") {
        context.stdout.write(`Usage: ${usage}\n\n${description}\n\n${namespace.features.map(feature => `  ${feature.usage}\n    ${firstSentence(feature.description)}`).join("\n")}\n`)
        return setupExitCodes.done
      }
      const feature = namespace.features.find(candidate => candidate.name === name)
      if (!feature) return writeSetupError(context, args.includes("--json"), cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] Unknown command \`${base} ${name}\`. Usage: ${usage}` }))
      return await feature.run(rest, context) ?? setupExitCodes.done
    },
    usage,
  }
}

const namespaces = createOperationNamespaces(consoleOperations, consoleTransport)

/**
 * The `vitehub` commands of the Console operations, one for each CLI namespace of `consoleOperations`: `whoami`, `apps`,
 * `teams`, and the namespaces of the groups that add operations. A new namespace needs no edit here.
 */
export const consoleCommands: readonly ViteHubCliCommand[] = namespaces.map(namespace => namespaceCommand(
  namespace,
  consoleNamespaceDescriptions[namespace.name] ?? `Run the ${namespace.name} operations of the ViteHub Console. Needs \`vitehub login\`.`,
))

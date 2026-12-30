/**
 * The `vitehub` commands of the Console account operations, such as `vitehub whoami`, `vitehub apps`, and `vitehub teams`.
 * They come from the Console account operations (`@vite-hub/internal/console-operations`), the same list that the Console
 * API and the account MCP read, and run over the same registry as the app operations. A call goes to
 * `POST <console>/api/operations/<name>` with the API key of `vitehub login`.
 *
 * Invariants: a command never prints the API key. The Console wants the confirm key of a destructive operation as `true`
 * in the input. Here that key is not an input: no flag sets it, the check refuses it in `--input`, and the transport adds
 * it only for a call that a person approved. `vitehub apps check` exits with 1 when the app is not linked.
 */
import { consoleOperationConfirmKey, consoleOperations } from "@vite-hub/internal/console-operations"
import { operationCliPath, operationInputJsonSchema } from "@vite-hub/internal/operations"
import { createCli } from "whocalls/cli"

import { cliErrorDiagnostics } from "../error-diagnostics.ts"
import { failureOf, operationIo, operationRegistry, refused } from "../operation-registry.ts"
import { readPackageVersion } from "../package-version.ts"
import { consoleClient } from "./console-apps.ts"
import { consoleTeamVariable, selectConsole } from "./console-auth.ts"
import { consoleFormatters, consoleNamespaceDescriptions } from "./console-formatters/index.ts"
import { setupExitCodes } from "./envelope.ts"

import type { ViteHubCliCommand, ViteHubCliContext } from "@vite-hub/internal/cli"
import type { AnyOperation } from "@vite-hub/internal/operations"
import type { Failure, Result } from "whocalls"
import type { OperationCall } from "../operation-registry.ts"
import type { ResolvedCredential } from "./console-auth.ts"
import type { AnsweringConsole } from "./console-formatters/index.ts"

type ConsoleTarget = { credential: ResolvedCredential, origin: string } | { failure: Failure }

const confirmKeys = new Map<string, string | undefined>(consoleOperations.map(operation => [operation.name, consoleOperationConfirmKey(operation)]))

function withoutConfirmKey(operation: AnyOperation, key: string): AnyOperation {
  const { jsonSchema, validate, ...standard } = operation.input["~standard"]
  const withoutKey = (schema: Record<string, unknown>) => {
    const { [key]: _confirm, ...properties } = Object(schema.properties)
    return { ...schema, properties, ...(Array.isArray(schema.required) ? { required: schema.required.filter(name => name !== key) } : {}) }
  }
  return {
    ...operation,
    description: operation.description.replace(new RegExp(` [^.]*\\b${key}: true[^.]*\\.`, "u"), ""),
    input: {
      "~standard": {
        ...standard,
        jsonSchema: { ...jsonSchema, input: options => withoutKey(jsonSchema.input(options)) },
        validate: input => Object.hasOwn(Object(input), key)
          ? { issues: [{ message: "This key is not an input of the command. Answer the prompt, or pass --yes in a script", path: [key] }] }
          : validate({ ...Object(input), [key]: true }),
      },
    },
  }
}

async function resolveTarget(context: ViteHubCliContext, console: string | undefined): Promise<ConsoleTarget> {
  try {
    const { credential, origin } = await selectConsole(context, console)
    return credential ? { credential, origin } : { failure: failureOf(cliErrorDiagnostics.CLI_CONSOLE_SIGNED_OUT({ console: origin })) }
  }
  catch (error) {
    return { failure: failureOf(error) }
  }
}

function withTeam(operation: AnyOperation, input: Record<string, unknown>, env: NodeJS.ProcessEnv): Record<string, unknown> {
  const team = env[consoleTeamVariable]?.trim()
  if (!team || input.team !== undefined) return input
  const { properties } = operationInputJsonSchema(operation)
  return typeof properties === "object" && properties !== null && "team" in properties ? { ...input, team } : input
}

function createConsoleCli(context: ViteHubCliContext, version: string) {
  let answering: AnsweringConsole | undefined
  const formatted = consoleOperations.map((operation: AnyOperation): AnyOperation => {
    // SAFETY: `consoleFormatters` has the formatter of each operation under its name, typed by the output of that operation.
    const format = consoleFormatters[operation.name as keyof typeof consoleFormatters] as ((output: unknown, console: AnsweringConsole) => string) | undefined
    const key = confirmKeys.get(operation.name)
    return {
      ...(key ? withoutConfirmKey(operation, key) : operation),
      cli: {
        ...operation.cli,
        ...(format ? { format: (output: unknown) => format(output, answering!) } : {}),
        ...(operation.name === "apps.check" ? { exitCode: (output: unknown) => Reflect.get(Object(output), "linked") === true ? setupExitCodes.done : setupExitCodes.error } : {}),
      },
    }
  })

  async function callConsole({ app, confirmed, input, operation, signal }: OperationCall<ConsoleTarget>): Promise<Result> {
    if ("failure" in app) return refused(operation.name, app.failure)
    const { credential, origin } = app
    const teamInput = withTeam(operation, input, context.env)
    const key = confirmKeys.get(operation.name)
    answering = { credential, env: context.env, origin, teamChosen: teamInput.team !== undefined }
    try {
      const { body, status } = await consoleClient(context, credential, signal).request(`/api/operations/${operation.name}`, {
        body: confirmed && key ? { ...teamInput, [key]: true } : teamInput,
        method: "POST",
      })
      if (body.ok === true && "value" in body) throw Object.assign(cliErrorDiagnostics.CLI_CONSOLE_OUTDATED({ console: origin, name: operation.name }), { changed: "unknown" })
      if (body.ok === true) return { changed: operation.kind === "read" ? "no" : "yes", durationMs: 0, ...body, ok: true, operation: operation.name, output: body.output }
      throw cliErrorDiagnostics.CLI_CONSOLE_REQUEST_FAILED({
        code: String(status),
        console: origin,
        fix: "Check that the Console and its proxy return the answer of the operation, not a sign-in page.",
        message: `The Console did not answer ${operation.name} with ok: true.`,
      })
    }
    catch (error) {
      return refused(operation.name, failureOf(error), operation.kind !== "read" && Reflect.get(Object(error), "changed") === "unknown" ? "unknown" : "no")
    }
  }

  return createCli(operationRegistry<ConsoleTarget>(formatted, version, callConsole), {
    approvalMessage: ({ app, operation }) => `${operation.description} This changes data at ${"origin" in app ? app.origin : "the Console"}. Continue?`,
    context: async ({ console }) => ({ app: await resolveTarget(context, console) }),
    cwd: context.cwd,
    flags: {
      console: {
        description: "The Console, such as https://console.vitehub.dev. Without it: VITEHUB_CONSOLE_URL, console.url in the app config, the only saved login, else console.vitehub.dev.",
        placeholder: "url",
        type: "string",
      },
    },
    groups: consoleNamespaceDescriptions,
    io: operationIo(context),
  })
}

const served = consoleOperations.filter((operation: AnyOperation) => operation.exclude?.cli === undefined)

/** Runs one Console account operation command namespace by name. */
export async function runConsoleCommand(name: string, args: string[], context: ViteHubCliContext): Promise<number> {
  return await createConsoleCli(context, await readPackageVersion()).run([name, ...args])
}

/**
 * The `vitehub` commands of the Console operations, one for each CLI namespace of `consoleOperations`: `whoami`, `apps`,
 * `teams`, and the namespaces of the groups that add operations. A new namespace needs no edit here.
 */
export const consoleCommands: readonly ViteHubCliCommand[] = [...new Set(served.map(operation => operationCliPath(operation).namespace))].map(name => ({
  description: consoleNamespaceDescriptions[name] ?? `Run the ${name} operations of the ViteHub Console. Needs \`vitehub login\`.`,
  group: "console",
  name,
  run: async (args, context) => await runConsoleCommand(name, args, context),
  usage: `vitehub ${name} <command> [flags]`,
}))

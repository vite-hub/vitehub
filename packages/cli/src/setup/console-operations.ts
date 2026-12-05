/**
 * The `vitehub whoami`, `vitehub apps`, and `vitehub teams` commands. They come from the Console account operations
 * (`@vite-hub/internal/console-operations`), the same list that the Console API and the account MCP read. The generic
 * operation commands read the flags and the help from each entry. This module only adds the transport: a call goes to
 * `POST <console>/api/operations/<name>` with the API key of `vitehub login`, and a presenter prints the answer.
 *
 * Invariants: a command never prints the API key. `--json` prints `schemaVersion` first, then `console`. A call that
 * needs confirmation sends the confirm key of its operation as `true` only after `--yes`, the prompt, or the flag of
 * that key. `vitehub apps check` exits with 1 when the app is not linked.
 */
import { consoleOperationConfirmKey, consoleOperations, findConsoleOperation } from "@vite-hub/internal/console-operations"

import { cliErrorDiagnostics } from "../error-diagnostics.ts"
import { createOperationNamespaces } from "../operations.ts"
import { checkProblem, consoleClient } from "./console-apps.ts"
import { consoleCredentialsFile, consoleTokenVariable, dateFormat, selectConsole } from "./console-auth.ts"
import { setupExitCodes, table, writeSetupError, writeSetupJson } from "./envelope.ts"

import type { ViteHubCliCommand, ViteHubCliCommandNamespace, ViteHubCliContext } from "@vite-hub/internal/cli"
import type { ConsoleOperationName, ConsoleOperationOutput } from "@vite-hub/internal/console-operations"
import type { AnyOperation } from "@vite-hub/internal/operations"
import type { OperationTransport } from "../operations.ts"
import type { ConsoleApp, ConsoleClient } from "./console-apps.ts"
import type { ResolvedCredential } from "./console-auth.ts"

interface ConsoleCall {
  client: ConsoleClient
  context: ViteHubCliContext
  credential: ResolvedCredential
  input: Record<string, unknown>
  json: boolean
}

async function callConsole<Name extends ConsoleOperationName>(call: ConsoleCall, name: Name): Promise<ConsoleOperationOutput<Name>> {
  const { body, status } = await call.client.request(`/api/operations/${name}`, { body: call.input, method: "POST" })
  if (body.ok !== true) {
    throw cliErrorDiagnostics.CLI_CONSOLE_REQUEST_FAILED({
      code: String(status),
      console: call.client.origin,
      fix: "Check that the Console and its proxy return the answer of the operation, not a sign-in page.",
      message: `The Console did not answer ${name} with ok: true.`,
    })
  }
  // SAFETY: A Console answer with `ok: true` holds the output of the operation in `value`.
  return body.value as ConsoleOperationOutput<Name>
}

function write(call: ConsoleCall, result: object, text: string): number {
  if (call.json) writeSetupJson(call.context, { console: call.client.origin, ...result })
  else call.context.stdout.write(text)
  return setupExitCodes.done
}

function appName(app: ConsoleApp): string {
  return app.label ? `${app.label} (${app.url})` : app.url
}

const presenters: { [Name in ConsoleOperationName]?: (call: ConsoleCall) => Promise<number> } = {
  "account.whoami": async (call) => {
    const { key, projectIds, roles, team, user } = await callConsole(call, "account.whoami")
    const source = call.credential.source === "env" ? consoleTokenVariable : consoleCredentialsFile(call.context.env)
    const expiresAt = key?.expiresAt ?? call.credential.saved?.expiresAt
    const scope = projectIds ? `${projectIds.length} project${projectIds.length === 1 ? "" : "s"}` : "every project of the team"
    const person = `${user.name ?? user.email ?? user.id}${user.name && user.email ? ` (${user.email})` : ""}`
    return write(
      call,
      { ...(expiresAt === undefined ? {} : { expiresAt: new Date(expiresAt).toISOString() }), projectIds, roles, source, team, user },
      `${person} in team ${team.name} (${roles.join(", ")}) on ${call.client.origin}\nKey from ${source}, for ${scope}${expiresAt === undefined ? "" : `, expires on ${dateFormat.format(new Date(expiresAt))}`}.\n`,
    )
  },
  "apps.check": async (call) => {
    const check = await callConsole(call, "apps.check")
    write(call, check, check.linked ? `The app answers signed requests of ${call.client.origin}.\n` : `The app does not accept the Console yet: ${checkProblem(check)}\n`)
    return check.linked ? setupExitCodes.done : setupExitCodes.error
  },
  "apps.link": async (call) => {
    const result = await callConsole(call, "apps.link")
    const { app, created, next, script, variable } = result
    const lines = [`${created ? "Linked" : "Already linked"} ${script === undefined ? "" : "the site "}${appName(app)} as ${app.id}.`, script ?? variable, next]
    return write(call, result, `${lines.filter(line => line !== undefined).join("\n")}\n`)
  },
  "apps.list": async (call) => {
    const { apps, team } = await callConsole(call, "apps.list")
    const rows = apps.map(app => [app.id, app.label ?? "", app.url, app.keyVariable ? "app" : "site"])
    return write(call, { apps, team }, apps.length
      ? `${table([["id", "label", "url", "kind"], ...rows])}\n`
      : `Team ${team.name} has no apps. Run \`vitehub apps link <url>\`, or \`vitehub deploy\` in the app folder.\n`)
  },
  "apps.unlink": async (call) => {
    const result = await callConsole(call, "apps.unlink")
    return write(call, result, `Unlinked ${appName(result.app)}.${result.next ? ` ${result.next}` : ""}\n`)
  },
  "teams.list": async (call) => {
    const { teams } = await callConsole(call, "teams.list")
    return write(call, { teams }, teams.length
      ? `${table([["id", "name", "slug", "roles", "key"], ...teams.map(team => [team.id, team.name, team.slug, team.roles.join(","), team.default ? "yes" : ""])])}\n`
      : "You are not a member of a team. Open the Console to make one.\n")
  },
}

function consoleOperationOf(operation: AnyOperation) {
  // SAFETY: This transport serves only the commands made from `consoleOperations`.
  return findConsoleOperation(operation.name) as NonNullable<ReturnType<typeof findConsoleOperation>>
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
            const input = confirmed && confirmKey ? { ...call.input, [confirmKey]: true } : call.input
            const shown = { client, context, credential, input, json: call.json }
            const present = presenters[found.name]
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

function commandOf(name: string, description: string): ViteHubCliCommand {
  return namespaceCommand(namespaces.find(namespace => namespace.name === name)!, description)
}

export const whoamiCommand: ViteHubCliCommand = commandOf("whoami", `Show the person and the team of the Console API key: ${consoleTokenVariable}, else the key of \`vitehub login\`.`)

/** `vitehub apps`: the CLI side of the `list_apps`, `link_app`, `check_app`, and `unlink_app` tools of the Console MCP. */
export const appsCommand: ViteHubCliCommand = commandOf("apps", "List, link, check, and unlink the apps of your team in the ViteHub Console. Each command matches a tool of the Console MCP. Needs `vitehub login`.")

/** `vitehub teams`: the CLI side of the `list_teams` tool of the Console MCP. */
export const teamsCommand: ViteHubCliCommand = commandOf("teams", "List the teams that you are a member of in the ViteHub Console. Matches the `list_teams` tool of the Console MCP. Needs `vitehub login`.")

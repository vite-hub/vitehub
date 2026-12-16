/**
 * The `vitehub` commands of the app operations: whocalls `createCli` over a registry whose `call` sends each call to the
 * app. The operations load in this process, so their flags, help, `cli.format`, and `cli.exitCode` come from their own
 * definitions, and the input is checked here before a request leaves.
 *
 * Invariants: access, approval, and the handler run in the app. A call carries the confirmation header `confirmed` only
 * when the person answered the prompt or a script passed --yes, never because of its input. A refusal of the app keeps
 * its code and status. `--url` selects a deployed app; without it, the call goes to the dev server of the project.
 */
import { resolveViteHubProjectRoot } from "@vite-hub/internal/build/vite"
import { appUrlError, findViteHubDevServerUrl } from "@vite-hub/internal/cli"
import { callOperation, operationCall, operationCliPath } from "@vite-hub/internal/operations"
import { createCli } from "whocalls/cli"

import { cliErrorDiagnostics } from "./error-diagnostics.ts"
import { throughConsole } from "./operations.ts"

import type { ViteHubCliCommandNamespace, ViteHubCliContext } from "@vite-hub/internal/cli"
import type { AnyOperation } from "@vite-hub/internal/operations"
import type { Failure, Registry, Result } from "whocalls"
import type { Cli, CliOptions } from "whocalls/cli"

type AppTarget = { target: string, roots?: string[], url?: string } | { failure: Failure }

function refused(operation: string, failure: Failure): Result {
  return { changed: "no", durationMs: 0, failure, ok: false, operation }
}

function failureOf(error: unknown): Failure {
  const code: unknown = Reflect.get(Object(error), "code")
  const fix: unknown = Reflect.get(Object(error), "fix")
  return { code: typeof code === "string" && code ? code : "CLI_R0005", ...(typeof fix === "string" && fix ? { fix } : {}), why: error instanceof Error ? error.message : String(error) }
}

function resolveTarget(url: string | undefined, context: Pick<ViteHubCliContext, "env" | "rootDir">): AppTarget {
  if (url) {
    const message = appUrlError(url)
    return message ? { failure: failureOf(cliErrorDiagnostics.CLI_R0003({ message })) } : { target: url, url }
  }
  try {
    const roots = [...new Set([context.rootDir, resolveViteHubProjectRoot(context.rootDir)])]
    const found = findViteHubDevServerUrl(roots, context.env)
    if (found) return { roots, target: found }
    return { failure: failureOf(cliErrorDiagnostics.CLI_R0005({ message: `No dev server is running for ${roots.at(-1)}.` })) }
  }
  catch (error) {
    return { failure: failureOf(error) }
  }
}

function invalidInput(operation: AnyOperation, issues: ReadonlyArray<{ message: string, path?: ReadonlyArray<PropertyKey | { key: PropertyKey }> }>): Failure {
  const listed = issues.map(({ message, path = [] }) => ({ message, path: path.map(segment => String(typeof segment === "object" ? segment.key : segment)).join(".") }))
  return {
    code: "WHOCALLS_INVALID_INPUT",
    issues: listed,
    why: `${operation.name} rejected its input: ${listed.map(issue => issue.path ? `${issue.path}: ${issue.message}` : issue.message).join("; ")}.`,
  }
}

function appRegistry(operations: readonly AnyOperation[], context: ViteHubCliContext, version: string): Registry<AppTarget> {
  const byName = new Map(operations.map(operation => [operation.name, operation]))
  const served = operations.filter(operation => operation.exclude?.cli === undefined)
  return {
    // SAFETY: The CLI reads only the definition of each operation; `call` below sends it to the app, which runs it.
    operations: operations as unknown as Registry<AppTarget>["operations"],
    options: { callers: ["cli"], name: "vitehub", version },
    get: name => byName.get(name) as Registry<AppTarget>["operations"][number] | undefined,
    list: async () => served as unknown as Registry<AppTarget>["operations"][number][],
    denied: async () => [],
    async call(name: string, input: unknown, ctx: Parameters<Registry<AppTarget>["list"]>[0]): Promise<Result> {
      const operation = byName.get(name)
      if (!operation || operation.exclude?.cli !== undefined) return refused(name, { code: "WHOCALLS_UNKNOWN_OPERATION", why: `The app has no CLI operation named "${name}".` })
      const checked = await operation.input["~standard"].validate(input)
      if (checked.issues) return refused(name, invalidInput(operation, checked.issues))
      if (ctx.readOnly && operation.kind !== "read" && !operationCall(operation, checked.value).readOnly) {
        return refused(name, { code: "WHOCALLS_READ_ONLY", fix: "Run it without --read-only.", why: `${name} is a ${operation.kind} operation and this call is read-only.` })
      }
      if ("failure" in ctx.app) return refused(name, ctx.app.failure)
      const { roots, target, url } = ctx.app
      const deadline = ctx.timeoutMs ?? (operation.longRunning ? undefined : 30_000)
      const signals = [ctx.signal, deadline === undefined ? undefined : AbortSignal.timeout(deadline)].filter(signal => signal !== undefined)
      const signal = signals.length ? AbortSignal.any(signals) : new AbortController().signal
      const proxy = url ? await throughConsole(url, context, deadline === undefined ? AbortSignal.timeout(30_000) : signal) : undefined
      return await callOperation({
        ...(proxy ? { authorization: proxy.authorization, ...(proxy.team ? { team: proxy.team } : {}) } : {}),
        confirmed: ctx.confirmedByPerson === true,
        env: context.env,
        ...(context.fetch ? { fetch: context.fetch } : {}),
        ...(roots ? { roots } : {}),
        signal,
        url: proxy?.target ?? target,
      }, name, input)
    },
  } as Registry<AppTarget>
}

/** The CLI of the app operations. `io` holds the streams of the command, so a pipe gets the whocalls `Result` as JSON. */
export function createOperationCli(operations: readonly AnyOperation[], context: ViteHubCliContext, options: { io: NonNullable<CliOptions<AppTarget>["io"]>, version: string }): Cli {
  return createCli(appRegistry(operations, context, options.version), {
    approvalMessage: ({ app, operation }) => `${operation.description} This changes data at ${"target" in app ? app.target : "the app"}. Continue?`,
    context: ({ url }) => ({ app: resolveTarget(url, context) }),
    cwd: context.cwd,
    flags: {
      url: {
        description: "The app URL, such as https://app.example.com. Without it the command calls the running dev server. After `vitehub login`, a call to an app of the Console goes through the Console.",
        placeholder: "origin",
        type: "string",
      },
    },
    io: options.io,
  })
}

export { operationCliPath }

/** A root help entry for each CLI namespace of the operations that no hand-written namespace has. */
export function operationNamespaces(operations: readonly AnyOperation[], written: readonly ViteHubCliCommandNamespace[]): ViteHubCliCommandNamespace[] {
  const names = new Set(operations.filter(operation => operation.exclude?.cli === undefined).map(operation => operationCliPath(operation).namespace))
  return [...names].filter(name => !written.some(namespace => namespace.name === name)).map(name => ({ description: `Run the ${name} operations of the app.`, features: [], name }))
}

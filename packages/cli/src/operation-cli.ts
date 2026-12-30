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
import { callOperation, operationCliPath } from "@vite-hub/internal/operations"
import { createCli } from "whocalls/cli"

import { throughConsole } from "./console-route.ts"
import { cliErrorDiagnostics } from "./error-diagnostics.ts"
import { failureOf, operationIo, operationRegistry, refused } from "./operation-registry.ts"

import type { ViteHubCliCommandNamespace, ViteHubCliConsoleRoute, ViteHubCliContext, ViteHubCliFeature } from "@vite-hub/internal/cli"
import type { AnyOperation } from "@vite-hub/internal/operations"
import type { Failure, Result } from "whocalls"
import type { Cli } from "whocalls/cli"
import type { OperationCall } from "./operation-registry.ts"

type AppTarget = { target: string, roots?: string[], url?: string } | { failure: Failure }
type ConsoleRouteCache = Map<string, Promise<ViteHubCliConsoleRoute | undefined>>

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

function cachedThroughConsole(cache: ConsoleRouteCache, url: string, context: ViteHubCliContext, signal: AbortSignal): Promise<ViteHubCliConsoleRoute | undefined> {
  const existing = cache.get(url)
  if (existing) return existing
  const pending = throughConsole(url, context, signal).then((route) => {
    if (signal.aborted && cache.get(url) === pending) cache.delete(url)
    return route
  })
  cache.set(url, pending)
  return pending
}

async function callApp({ app, confirmed, input, operation, signal }: OperationCall<AppTarget>, context: ViteHubCliContext, consoleRoutes: ConsoleRouteCache): Promise<Result> {
  if ("failure" in app) return refused(operation.name, app.failure)
  const { roots, target, url } = app
  const proxy = url ? await cachedThroughConsole(consoleRoutes, url, context, signal ?? AbortSignal.timeout(30_000)) : undefined
  return await callOperation({
    ...(proxy ? { authorization: proxy.authorization, ...(proxy.team ? { team: proxy.team } : {}) } : {}),
    confirmed,
    env: context.env,
    ...(context.fetch ? { fetch: context.fetch } : {}),
    ...(roots ? { roots } : {}),
    signal: signal ?? new AbortController().signal,
    url: proxy?.target ?? target,
  }, operation.name, input)
}

/** The CLI of the app operations. */
export function createOperationCli(operations: readonly AnyOperation[], context: ViteHubCliContext, version: string): Cli {
  const consoleRoutes: ConsoleRouteCache = new Map()
  return createCli(operationRegistry<AppTarget>(operations, version, call => callApp(call, context, consoleRoutes)), {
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
    io: operationIo(context),
  })
}

export { operationCliPath }

/** Adds the commands of the operations to the namespaces that packages wrote by hand. A hand-written command wins. */
export function withOperationNamespaces(written: readonly ViteHubCliCommandNamespace[], operations: readonly AnyOperation[], run: ViteHubCliFeature["run"]): ViteHubCliCommandNamespace[] {
  const merged = written.map(namespace => ({ ...namespace, features: [...namespace.features] }))
  for (const operation of operations) {
    if (operation.exclude?.cli !== undefined) continue
    const { command, namespace: name } = operationCliPath(operation)
    let namespace = merged.find(item => item.name === name)
    if (!namespace) merged.push(namespace = { description: `Run the ${name} operations of the app.`, features: [], name })
    const owned = written.find(item => item.name === name)?.features.some(feature => feature.name === command.split(" ")[0])
    if (!owned) namespace.features.push({ description: operation.description, name: command, run })
    if (operation.cli?.default) namespace.defaultFeature ??= command
  }
  return merged
}

/**
 * The whocalls registry that the `vitehub` operation commands run over, for the operations of an app and of the Console.
 * It owns the lookup, the check of the input, read-only mode, and the deadline of a call. `send` takes a call that
 * passed them to the process that runs the operation.
 *
 * Invariants: no handler runs in this process. `send` gets the input as the command line gave it, and `confirmed` only
 * when the person answered the prompt or a script passed --yes, never because of the input. A command writes to the
 * streams of its context, so a pipe gets the whocalls `Result` as JSON.
 */
import { operationCall } from "@vite-hub/internal/operations"

import type { ViteHubCliContext } from "@vite-hub/internal/cli"
import type { AnyOperation } from "@vite-hub/internal/operations"
import type { Failure, Registry, Result } from "whocalls"
import type { CliOptions } from "whocalls/cli"

/** One checked call. `signal` is missing when the call has no deadline. */
export interface OperationCall<App> {
  app: App
  confirmed: boolean
  input: Record<string, unknown>
  operation: AnyOperation
  signal?: AbortSignal
}

export function refused(operation: string, failure: Failure, changed: "no" | "unknown" = "no"): Result {
  return { changed, durationMs: 0, failure, ok: false, operation }
}

export function failureOf(error: unknown): Failure {
  const code: unknown = Reflect.get(Object(error), "code")
  const fix: unknown = Reflect.get(Object(error), "fix")
  return { code: typeof code === "string" && code ? code : "CLI_R0005", ...(typeof fix === "string" && fix ? { fix } : {}), why: error instanceof Error ? error.message : String(error) }
}

function invalidInput(operation: AnyOperation, issues: ReadonlyArray<{ message: string, path?: ReadonlyArray<PropertyKey | { key: PropertyKey }> }>): Failure {
  const listed = issues.map(({ message, path = [] }) => ({ message, path: path.map(segment => String(typeof segment === "object" ? segment.key : segment)).join(".") }))
  return {
    code: "WHOCALLS_INVALID_INPUT",
    issues: listed,
    why: `${operation.name} rejected its input: ${listed.map(issue => issue.path ? `${issue.path}: ${issue.message}` : issue.message).join("; ")}.`,
  }
}

export function operationRegistry<App>(operations: readonly AnyOperation[], version: string, send: (call: OperationCall<App>) => Promise<Result>): Registry<App> {
  const byName = new Map(operations.map(operation => [operation.name, operation]))
  const served = operations.filter(operation => operation.exclude?.cli === undefined)
  return {
    // SAFETY: The CLI reads only the definition of each operation; `call` below gives it to `send`, which runs no handler.
    operations: operations as unknown as Registry<App>["operations"],
    options: { callers: ["cli"], name: "vitehub", version },
    get: name => byName.get(name) as Registry<App>["operations"][number] | undefined,
    list: async () => served as unknown as Registry<App>["operations"][number][],
    denied: async () => [],
    async call(name: string, input: Record<string, unknown>, ctx: Parameters<Registry<App>["list"]>[0]): Promise<Result> {
      const operation = byName.get(name)
      if (!operation || operation.exclude?.cli !== undefined) return refused(name, { code: "WHOCALLS_UNKNOWN_OPERATION", why: `There is no CLI operation named "${name}".` })
      const checked = await operation.input["~standard"].validate(input)
      if (checked.issues) return refused(name, invalidInput(operation, checked.issues))
      if (ctx.readOnly && operation.kind !== "read" && !operationCall(operation, checked.value).readOnly) {
        return refused(name, { code: "WHOCALLS_READ_ONLY", fix: "Run it without --read-only.", why: `${name} is a ${operation.kind} operation and this call is read-only.` })
      }
      const deadline = ctx.timeoutMs ?? (operation.longRunning ? undefined : 30_000)
      return await send({
        app: ctx.app,
        confirmed: ctx.confirmedByPerson === true,
        input,
        operation,
        ...(deadline === undefined ? {} : { signal: AbortSignal.timeout(deadline) }),
      })
    },
  } as Registry<App>
}

export function operationIo({ env, stderr, stdout }: Pick<ViteHubCliContext, "env" | "stderr" | "stdout">): NonNullable<CliOptions<unknown>["io"]> {
  return { env, stderr: { write: chunk => stderr.write(chunk) }, stdout }
}

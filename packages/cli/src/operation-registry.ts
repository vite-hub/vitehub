/**
 * The whocalls registry that the `vitehub` operation commands run over, for the operations of an app and of the Console.
 * It owns the lookup, the check of the input, read-only mode, and the deadline of a call. `send` takes a call that
 * passed them to the process that runs the operation.
 *
 * Invariants: no handler runs in this process. `send` gets the input as the command line gave it, with `cursor` added
 * when it calls an operation with `resume` again, and the deadline applies to each call. `confirmed` is set only
 * when the person answered the prompt or a script passed --yes, never because of the input. A command writes to the
 * streams of its context, so a pipe gets the whocalls `Result` as JSON.
 */
import { isRecord } from "@vite-hub/internal/object"
import { operationCall } from "@vite-hub/internal/operations"
import { standardIssuePath, standardIssueText } from "@vite-hub/internal/standard-schema"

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
  const listed = issues.map(issue => ({ message: issue.message, path: standardIssuePath(issue).join(".") }))
  return {
    code: "WHOCALLS_INVALID_INPUT",
    issues: listed,
    why: `${operation.name} rejected its input: ${issues.map(standardIssueText).join("; ")}.`,
  }
}

function resumeCursor(output: unknown): unknown {
  return isRecord(output) ? output.next : undefined
}

export function operationRegistry<App>(operations: readonly AnyOperation[], version: string, send: (call: OperationCall<App>) => Promise<Result>): Registry<App> {
  const byName = new Map(operations.map(operation => [operation.name, operation]))
  const registry = {
    operations,
    options: { callers: ["cli"], name: "vitehub", version },
    get: (name: string) => byName.get(name),
    list: async () => operations.filter(operation => operation.exclude?.cli === undefined),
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
      const callWith = async (callInput: Record<string, unknown>) => await send({
        app: ctx.app,
        confirmed: ctx.confirmedByPerson === true,
        input: callInput,
        operation,
        ...(deadline === undefined ? {} : { signal: AbortSignal.timeout(deadline) }),
      })
      let result = await callWith(input)
      while (operation.resume && result.ok && resumeCursor(result.output) !== undefined) {
        result = await callWith({ ...input, cursor: resumeCursor(result.output) })
      }
      return result
    },
  }
  // SAFETY: The CLI reads only the definition of each operation. `call` gives it to `send`, which runs no handler.
  return registry as Registry<App>
}

export function operationIo({ env, stderr, stdout }: Pick<ViteHubCliContext, "env" | "stderr" | "stdout">): NonNullable<CliOptions<unknown>["io"]> {
  return { env, stderr: { write: chunk => stderr.write(chunk) }, stdout }
}

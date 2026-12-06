import { isRecord, isRecordOrFunction } from "@vite-hub/internal/object"

import type { StandardSchemaV1, WorkflowDefinition, WorkflowRunEvent, WorkflowStep } from "./types.ts"
import { workflowErrorDiagnostics } from "./error-diagnostics.ts"

const workflowDefinitionKeys: ReadonlySet<string> = new Set(["concurrency", "internalAgentInvocationRecovery", "internalAgentWorkflow", "run", "schema"])

const removedKeys: ReadonlyMap<string, string> = new Map([
  ["handler", "`handler` was renamed to `run(event, step)`. Read the payload from `event.payload`, and wrap each side effect in `step.do(name, fn)`."],
  ["native", "`native` was removed. ViteHub runs `run(event, step)` on Workflow DevKit, so one function works on every host."],
  ["rootStep", "`rootStep` was removed. Wrap each side effect in `step.do(name, fn)`."],
])

type SchemaOutput<TSchema> = TSchema extends StandardSchemaV1<unknown, infer TOutput> ? TOutput : never

/**
 * Defines a Workflow. The file path in `server/workflows/` is its name. `run(event, step)` gets the run in `event` and
 * the durable primitives in `step`. Give `schema` (any Standard Schema, such as Zod or Valibot) to check the payload
 * when a run starts, or pass the payload type as the type argument.
 *
 * ```ts
 * export default defineWorkflow({
 *   schema: z.object({ email: z.string().email() }),
 *   async run(event, step) {
 *     const user = await step.do("create user", async () => await createUser(event.payload.email))
 *     await step.sleep("cool down", "1 day")
 *     return user.id
 *   },
 * })
 * ```
 */
export function defineWorkflow<TSchema extends StandardSchemaV1, TResult>(definition: {
  concurrency?: number
  run: (event: WorkflowRunEvent<SchemaOutput<TSchema>>, step: WorkflowStep) => TResult | Promise<TResult>
  schema: TSchema
}): WorkflowDefinition<SchemaOutput<TSchema>, TResult> & { schema: TSchema }
export function defineWorkflow<TPayload = undefined, TResult = unknown>(definition: {
  concurrency?: number
  run: (event: WorkflowRunEvent<TPayload>, step: WorkflowStep) => TResult | Promise<TResult>
  schema?: undefined
}): WorkflowDefinition<TPayload, TResult>
export function defineWorkflow(definition: unknown, ...removed: unknown[]): WorkflowDefinition {
  if (typeof definition === "string" || typeof definition === "function" || removed.length) {
    throw workflowErrorDiagnostics.WORKFLOW_C0015({ message: "`defineWorkflow(name, handler, options)` was removed. The file path is the Workflow name. Pass one object: `defineWorkflow({ run })`." })
  }
  if (!isRecord(definition)) {
    throw workflowErrorDiagnostics.WORKFLOW_C0015({ message: "`defineWorkflow()` expects one object with `run`." })
  }
  for (const key of Object.keys(definition)) {
    const removed = removedKeys.get(key)
    if (removed) throw workflowErrorDiagnostics.WORKFLOW_C0015({ message: `\`defineWorkflow()\`: ${removed}` })
    if (!workflowDefinitionKeys.has(key)) throw workflowErrorDiagnostics.WORKFLOW_C0015({ message: `\`defineWorkflow()\` does not support the ${JSON.stringify(key)} option.` })
  }
  if (typeof definition.run !== "function") {
    throw workflowErrorDiagnostics.WORKFLOW_C0014({ message: "`defineWorkflow()` requires a `run(event, step)` function." })
  }
  const schema: unknown = definition.schema
  if (schema !== undefined && !(isRecordOrFunction(schema) && isRecord(schema["~standard"]) && typeof schema["~standard"].validate === "function")) {
    throw workflowErrorDiagnostics.WORKFLOW_C0015({ message: "`defineWorkflow()` `schema` must be a Standard Schema, such as a Zod, Valibot or ArkType schema." })
  }
  const concurrency: unknown = definition.concurrency
  if (concurrency !== undefined && (typeof concurrency !== "number" || !Number.isSafeInteger(concurrency) || concurrency < 1)) {
    throw workflowErrorDiagnostics.WORKFLOW_CONCURRENCY_INVALID({ value: typeof concurrency === "string" ? JSON.stringify(concurrency) : String(concurrency) })
  }
  // SAFETY: The checks above accept only the keys of WorkflowDefinition, with a `run` function.
  return definition as unknown as WorkflowDefinition
}

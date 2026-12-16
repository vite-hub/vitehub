import { defineOperation } from "@vite-hub/internal/operations"
import * as v from "valibot"

import type { AnyOperation, OperationDefinition, OperationInit } from "@vite-hub/internal/operations"
import type { TaskListResult, TaskRunResult } from "./runtime.ts"

const runtime = () => import("./runtime.ts")

function defineTaskOperation<const Name extends string, Input, Output>(definition: Omit<OperationInit<Input, Output>, "section" | "user"> & { name: Name }): OperationDefinition<Input, Output, Name> {
  return defineOperation({ ...definition, mcp: { catalog: true }, section: "tasks", user: false })
}

const list = defineTaskOperation({
  description: "List the Nitro tasks that the app registers, such as the files in server/tasks/.",
  input: v.strictObject({}),
  kind: "read",
  name: "task.list",
  run: async () => (await runtime()).listTasks(),
})

const run = defineTaskOperation({
  cli: { positional: ["name", "payload"] },
  description: "Run one Nitro task, such as a seed or a backfill, with the bindings of the app. `payload` is a JSON object.",
  input: v.strictObject({
    name: v.pipe(v.string(), v.minLength(1)),
    payload: v.optional(v.record(v.string(), v.unknown())),
  }),
  invoke: true,
  kind: "destructive",
  name: "task.run",
  run: async ({ name, payload }) => (await runtime()).runNamedTask(name, payload),
  report: (_output, { name }) => `Ran the task ${name}.`,
})

/** The `task.*` operations: list and run. The Console, `vitehub task`, and agents run them. */
export const taskOperations: readonly AnyOperation[] = [list, run]

export type { TaskListResult, TaskRunResult }

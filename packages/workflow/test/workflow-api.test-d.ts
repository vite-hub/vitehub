import { expectTypeOf, it } from "vitest"

import type { Result } from "@vite-hub/runtime"
import type { StandardSchemaV1, WorkflowBatchResult, WorkflowClient, WorkflowDefinition, WorkflowEvent, WorkflowResultErrorCode, WorkflowRun, WorkflowStartOptions, WorkflowStep } from "../src/index.ts"
import { defineWorkflow } from "../src/index.ts"

declare const emailSchema: StandardSchemaV1<{ email: string }, { email: string, domain: string }>

it("infers the payload of run() from the schema output", () => {
  const definition = defineWorkflow({
    schema: emailSchema,
    run(event, step) {
      expectTypeOf(event.payload).toEqualTypeOf<{ email: string, domain: string }>()
      expectTypeOf(event.id).toBeString()
      expectTypeOf(event.name).toBeString()
      expectTypeOf(event.timestamp).toEqualTypeOf<Date>()
      expectTypeOf(step).toEqualTypeOf<WorkflowStep>()
      return event.payload.domain
    },
  })

  expectTypeOf(definition).toExtend<WorkflowDefinition<{ email: string, domain: string }, string>>()
  expectTypeOf(definition.schema).toExtend<typeof emailSchema>()
})

it("infers the payload of run() from the type argument", () => {
  const definition = defineWorkflow<{ orderId: string }>({
    run: event => event.payload.orderId,
  })
  const empty = defineWorkflow({ run: event => event.payload })

  expectTypeOf(definition).toExtend<WorkflowDefinition<{ orderId: string }>>()
  expectTypeOf(empty).toExtend<WorkflowDefinition<undefined>>()
  // @ts-expect-error The payload has no `email`.
  defineWorkflow<{ orderId: string }>({ run: event => event.payload.email })
  // @ts-expect-error `handler` was renamed to `run`.
  defineWorkflow({ handler: async () => "done" })
})

it("types the step methods", () => {
  defineWorkflow({
    async run(_event, step) {
      expectTypeOf(await step.do("create", () => 1)).toEqualTypeOf<number>()
      expectTypeOf(await step.do("create", { retries: { backoff: "linear", delay: "5 seconds", limit: 2 }, timeout: "1 minute" }, async ({ attempt, signal }) => {
        expectTypeOf(attempt).toBeNumber()
        expectTypeOf(signal).toEqualTypeOf<AbortSignal>()
        return "ok"
      })).toEqualTypeOf<string>()
      expectTypeOf(await step.waitForEvent<{ approved: boolean }>("approval", { timeout: "1 day", type: "approval" })).toEqualTypeOf<WorkflowEvent<{ approved: boolean }> | null>()
      expectTypeOf(step.sleep("wait", "1 day")).toEqualTypeOf<Promise<void>>()
      expectTypeOf(step.sleepUntil("wait", new Date())).toEqualTypeOf<Promise<void>>()
      // @ts-expect-error The backoff is constant, linear or exponential.
      await step.do("create", { retries: { backoff: "random" } }, () => 1)
    },
  })
})

it("requires a payload in start() only when the Workflow requires one", () => {
  expectTypeOf<Parameters<WorkflowClient<{ message: string }>["start"]>>().toEqualTypeOf<[payload: { message: string }, options?: WorkflowStartOptions]>()
  expectTypeOf<Parameters<WorkflowClient<{ message: string } | undefined>["defer"]>>().toEqualTypeOf<[payload?: { message: string }, options?: WorkflowStartOptions]>()
  expectTypeOf<Parameters<WorkflowClient<undefined>["start"]>>().toEqualTypeOf<[payload?: undefined, options?: WorkflowStartOptions]>()
})

it("returns [error, data] from each client method", () => {
  type Client = WorkflowClient<{ message: string }, string>
  type Run = WorkflowRun<{ message: string }, string>
  expectTypeOf<ReturnType<Client["start"]>>().toEqualTypeOf<Promise<Result<Run, WorkflowResultErrorCode>>>()
  expectTypeOf<ReturnType<Client["get"]>>().toEqualTypeOf<Promise<Result<Run, WorkflowResultErrorCode>>>()
  expectTypeOf<ReturnType<Client["cancel"]>>().toEqualTypeOf<Promise<Result<Run, WorkflowResultErrorCode>>>()
  expectTypeOf<ReturnType<Client["pause"]>>().toEqualTypeOf<Promise<Result<Run, WorkflowResultErrorCode>>>()
  expectTypeOf<ReturnType<Client["resume"]>>().toEqualTypeOf<Promise<Result<Run, WorkflowResultErrorCode>>>()
  expectTypeOf<ReturnType<Client["restart"]>>().toEqualTypeOf<Promise<Result<Run, WorkflowResultErrorCode>>>()
  expectTypeOf<ReturnType<Client["sendEvent"]>>().toEqualTypeOf<Promise<Result<{ id: string }, WorkflowResultErrorCode>>>()
  expectTypeOf<ReturnType<Client["startBatch"]>>().toEqualTypeOf<Promise<Result<WorkflowBatchResult<Run>, WorkflowResultErrorCode>>>()
  expectTypeOf<ReturnType<Client["defer"]>>().toEqualTypeOf<void>()
})

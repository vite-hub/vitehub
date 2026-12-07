import { defineWorkflow, useWorkflow } from "@vite-hub/workflow"

import type { StandardSchemaV1 } from "@vite-hub/workflow"

declare const signupSchema: StandardSchemaV1<{ email: string }, { email: string, domain: string }>

const signup = defineWorkflow({ schema: signupSchema, run: event => ({ domain: event.payload.domain }) })
const report = defineWorkflow<{ month: number }>({ run: event => event.payload.month })
const cleanup = defineWorkflow({ run: () => "done" })

declare module "@vite-hub/workflow" {
  interface WorkflowRegistry {
    cleanup: typeof cleanup
    report: typeof report
    signup: typeof signup
  }
}

export async function useRegistry(): Promise<void> {
  void useWorkflow("signup").start({ email: "ana@example.com" })
  void useWorkflow("report").start({ month: 12 }, { delay: "1 hour", id: "report-12" })
  void useWorkflow("cleanup").start()

  const [, run] = await useWorkflow("signup").get("run-1")
  const domain: string | undefined = run?.result?.domain
  const done: string | undefined = (await useWorkflow("cleanup").get("run-2"))[1]?.result
  void domain
  void done

  // @ts-expect-error The name is not a Workflow of the app.
  void useWorkflow("missing")
  // @ts-expect-error `start()` takes the schema input, which has no `domain`.
  void useWorkflow("signup").start({ domain: "example.com" })
  // @ts-expect-error The payload of `report` is required.
  void useWorkflow("report").start()
}

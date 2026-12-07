import { defineWorkflow } from "../../src/definition.ts"
import { NonRetryableError } from "../../src/errors.ts"
import { countStep, probe } from "./probe.ts"

function schemaOf<TOutput>(parse: (value: unknown) => TOutput) {
  return {
    "~standard": {
      version: 1 as const,
      vendor: "conformance",
      types: undefined as unknown as { input: unknown, output: TOutput },
      validate(value: unknown): { value: TOutput } | { issues: { message: string }[] } {
        try {
          return { value: parse(value) }
        }
        catch (error) {
          return { issues: [{ message: error instanceof Error ? error.message : "Invalid payload." }] }
        }
      },
    },
  }
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null) throw new Error("Expected an object.")
  return Object.fromEntries(Object.entries(value))
}

const anyPayload = schemaOf(record)
const emailPayload = schemaOf((value) => {
  const input = record(value)
  if (typeof input.email !== "string" || !input.email.includes("@")) throw new Error("email must be an address")
  if (typeof input.at !== "string") throw new Error("at must be a string")
  const at = new Date(input.at)
  if (Number.isNaN(at.getTime())) throw new Error("at must be a date")
  return { email: input.email, at }
})
const untilPayload = schemaOf((value) => {
  const input = record(value)
  if (typeof input.at !== "number") throw new Error("at must be a number")
  return { at: input.at }
})

export function definitions() {
  return {
    memo: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        probe.runStarts.memo = (probe.runStarts.memo ?? 0) + 1
        const a = await step.do("a", async () => {
          countStep("a")
          return "A"
        })
        await step.sleep("pause", "1 second")
        const b = await step.do("b", async () => {
          countStep("b")
          return "B"
        })
        return { a, b }
      },
    }),
    loop: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        const seen: number[] = []
        for (let index = 0; index < 3; index++) {
          seen.push(await step.do("item", async () => {
            countStep("item")
            return index
          }))
        }
        return { seen }
      },
    }),
    collide: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        const first = await step.do("send", async () => {
          countStep("send")
          return 1
        })
        const second = await step.do("send", async () => {
          countStep("send")
          return 2
        })
        const third = await step.do("send#2", async () => {
          countStep("send#2")
          return 3
        })
        return [first, second, third]
      },
    }),
    retryConstant: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        return await step.do("flaky", { retries: { limit: 2, delay: "1 second", backoff: "constant" } }, async ({ attempt }) => {
          countStep("flaky", attempt)
          if (attempt < 3) throw new Error(`try ${attempt}`)
          return attempt
        })
      },
    }),
    retryExponential: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        return await step.do("flaky", { retries: { limit: 2, delay: "1 second", backoff: "exponential" } }, async ({ attempt }) => {
          countStep("flaky", attempt)
          if (attempt < 3) throw new Error(`try ${attempt}`)
          return attempt
        })
      },
    }),
    retryLinear: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        return await step.do("flaky", { retries: { limit: 2, delay: "1 second", backoff: "linear" } }, async ({ attempt }) => {
          countStep("flaky", attempt)
          if (attempt < 3) throw new Error(`try ${attempt}`)
          return attempt
        })
      },
    }),
    retryExhausted: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.do("always", { retries: { limit: 1, delay: "1 second", backoff: "constant" } }, async ({ attempt }) => {
          countStep("always", attempt)
          throw new Error("still broken")
        })
      },
    }),
    timeout: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.do("slow", { retries: { limit: 0, delay: "1 second" }, timeout: "1 second" }, async ({ signal }) => {
          countStep("slow")
          await new Promise<void>((resolve) => {
            if (signal.aborted) return resolve()
            signal.addEventListener("abort", () => resolve(), { once: true })
          })
          if (signal.aborted) probe.aborted.push("slow")
          throw new Error("aborted by timeout")
        })
      },
    }),
    timeoutShort: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.do("slow", { retries: { limit: 0, delay: "1s" }, timeout: "1s" }, async ({ signal }) => {
          await new Promise<void>((resolve) => {
            if (signal.aborted) return resolve()
            signal.addEventListener("abort", () => resolve(), { once: true })
          })
          if (signal.aborted) probe.aborted.push("slow")
          throw new Error("aborted by timeout")
        })
      },
    }),
    timeoutMilliseconds: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.do("slow", { retries: { limit: 0, delay: 1000 }, timeout: 1000 }, async ({ signal }) => {
          await new Promise<void>((resolve) => {
            if (signal.aborted) return resolve()
            signal.addEventListener("abort", () => resolve(), { once: true })
          })
          if (signal.aborted) probe.aborted.push("slow")
          throw new Error("aborted by timeout")
        })
      },
    }),
    durations: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.sleep("short", "1s")
        await step.sleep("milliseconds", 500)
        const short = await step.waitForEvent("short wait", { type: "never", timeout: "1s" })
        const milliseconds = await step.waitForEvent("milliseconds wait", { type: "never", timeout: 500 })
        const attempts = await step.do("retried", { retries: { limit: 2, delay: 100, backoff: "constant" } }, async ({ attempt }) => {
          countStep("retried", attempt)
          if (attempt < 2) throw new Error(`try ${attempt}`)
          return attempt
        })
        return { attempts, waits: [short, milliseconds] }
      },
    }),
    dated: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        const value = await step.do("date", async () => ({ at: new Date("2027-01-01T00:00:00.000Z") }))
        return { at: value.at, type: typeof value.at }
      },
    }),
    nonRetryable: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.do("fatal", { retries: { limit: 3, delay: "1 second", backoff: "constant" } }, async ({ attempt }) => {
          countStep("fatal", attempt)
          throw new NonRetryableError("do not retry me")
        })
      },
    }),
    sleeper: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.sleep("nap", "1 second")
        return "awake"
      },
    }),
    sleepUntiler: defineWorkflow({
      schema: untilPayload,
      async run(event, step) {
        await step.sleepUntil("until", new Date(event.payload.at))
        return "awake"
      },
    }),
    waiter: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        const approval = await step.waitForEvent<{ by: string }>("approval", { type: "approved", timeout: "10 seconds" })
        return { by: approval?.payload.by ?? null }
      },
    }),
    waiterTimeout: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        const approval = await step.waitForEvent<{ by: string }>("approval", { type: "approved", timeout: "1 second" })
        return { by: approval?.payload.by ?? null, timedOut: approval === null }
      },
    }),
    untypedWaiter: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        const approval = await step.waitForEvent<{ by: string }>("approval", { timeout: "10 seconds" })
        return { by: approval?.payload.by ?? null, timedOut: approval === null }
      },
    }),
    untypedWaiterTimeout: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        const approval = await step.waitForEvent<{ by: string }>("approval", { timeout: "3 seconds" })
        return { by: approval?.payload.by ?? null, timedOut: approval === null }
      },
    }),
    parallelWaiter: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        const [first, second] = await Promise.all([
          step.waitForEvent<{ by: string }>("first wait", { type: "first", timeout: "20 seconds" }),
          step.waitForEvent<{ by: string }>("second wait", { type: "second", timeout: "20 seconds" }),
        ])
        return { first: first?.payload.by ?? null, second: second?.payload.by ?? null }
      },
    }),
    earlyWaiter: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.sleep("before", "1 second")
        const approval = await step.waitForEvent<{ by: string }>("approval", { type: "approved", timeout: "3 seconds" })
        return { by: approval?.payload.by ?? null }
      },
    }),
    longSleeper: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.sleep("long", "1 hour")
        return "late"
      },
    }),
    pausable: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.do("first", async () => {
          countStep("first")
        })
        await step.sleep("gap", "3 seconds")
        await step.do("second", async () => {
          countStep("second")
        })
        return "done"
      },
    }),
    counted: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        probe.runStarts.counted = (probe.runStarts.counted ?? 0) + 1
        await step.do("count", async () => {
          countStep("count")
        })
        return "counted"
      },
    }),
    typed: defineWorkflow({
      schema: emailPayload,
      async run(event, step) {
        const { at } = event.payload
        return await step.do("read", async () => ({ isDate: at instanceof Date, iso: at.toISOString() }))
      },
    }),
    failing: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.do("boom", { retries: { limit: 0, delay: "1 second" } }, async () => {
          throw new NonRetryableError("exploded")
        })
      },
    }),
  }
}

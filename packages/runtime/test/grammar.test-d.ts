import { describe, expectTypeOf, it } from "vitest"

import { defineDriverCapabilities, unsupportedOperation } from "@vite-hub/runtime/capabilities"
import { parseDelay, parseDuration } from "@vite-hub/runtime/duration"

import type { OperationUnsupportedData } from "@vite-hub/runtime/capabilities"
import type { CommandResult, ExecutionSession, FileSystem } from "@vite-hub/runtime/execution"
import type { Page, Retries } from "@vite-hub/runtime/grammar"
import type { Result, ResultError } from "@vite-hub/runtime"

describe("capability types", () => {
  it("needs a reason for each false flag", () => {
    defineDriverCapabilities("vercel", { list: true, pause: false }, { pause: "No pause on Vercel." })
    defineDriverCapabilities("inline", { list: true, pause: true })
    // @ts-expect-error A false flag needs a reason.
    defineDriverCapabilities("vercel", { list: true, pause: false })
    // @ts-expect-error A false flag needs a reason.
    defineDriverCapabilities("vercel", { list: true, pause: false }, {})
    // @ts-expect-error A reason names a flag.
    defineDriverCapabilities("vercel", { pause: false }, { pause: "No pause.", resume: "No resume." })
  })

  it("needs a reason for a flag that can be false", () => {
    const pause: boolean = Math.random() > 0.5
    // @ts-expect-error A boolean flag can be false, so it needs a reason.
    defineDriverCapabilities("custom", { pause })
    defineDriverCapabilities("custom", { pause }, { pause: "The custom driver has no pause." })
  })

  it("keeps the literal flags", () => {
    const capabilities = defineDriverCapabilities("vercel", { delay: { max: "7d" }, pause: false }, { pause: "No pause." })
    expectTypeOf(capabilities.pause).toEqualTypeOf<false>()
    expectTypeOf(capabilities.delay.max).toEqualTypeOf<"7d">()
  })

  it("types the unsupported code by primitive and the operation by flag", () => {
    const capabilities = defineDriverCapabilities("vercel", { pause: false }, { pause: "No pause." })
    const error = unsupportedOperation("QUEUE", capabilities, "pause")
    expectTypeOf(error).toEqualTypeOf<ResultError<"QUEUE_OPERATION_UNSUPPORTED", OperationUnsupportedData>>()
    // @ts-expect-error The operation is a flag of the capabilities.
    unsupportedOperation("QUEUE", capabilities, "resume")
    // @ts-expect-error The primitive is written in capitals.
    unsupportedOperation("queue", capabilities, "pause")
  })
})

describe("grammar types", () => {
  it("accepts only duration strings and dates", () => {
    parseDuration("30s")
    parseDuration(".5s")
    parseDuration("1e3ms")
    parseDuration("+1s")
    parseDuration("2 hours")
    // @ts-expect-error A string without a duration unit is not a duration.
    parseDuration("soon")
    // @ts-expect-error A unitless numeric string is not a duration.
    parseDuration("10")
    // @ts-expect-error An unknown unit is not a duration.
    parseDuration("1 month")
    parseDelay("5m")
    parseDelay(new Date())
    // @ts-expect-error A bare number is not a duration.
    parseDelay(5_000)
    const retries: Retries = { backoff: "linear", delay: "30s", limit: 3, maxDelay: "5m" }
    // @ts-expect-error A bare number is not a duration.
    const numeric: Retries = { delay: 30 }
    expectTypeOf(retries).not.toBeAny()
    expectTypeOf(numeric).not.toBeAny()
  })

  it("ends a page with a null cursor", () => {
    expectTypeOf<Page<string>>().toEqualTypeOf<{ items: string[], cursor: string | null }>()
  })

  it("types the file grammar and the command result", () => {
    expectTypeOf<keyof FileSystem>().toEqualTypeOf<"readFile" | "writeFile" | "appendFile" | "stat" | "exists" | "list" | "mkdir" | "rm" | "rename" | "copyFile">()
    expectTypeOf<CommandResult>().toEqualTypeOf<{ exitCode: number, stderr: string, stdout: string }>()
    const session = {} as ExecutionSession<"SANDBOX_NOT_FOUND">
    expectTypeOf(session.readFile("a.txt")).resolves.toEqualTypeOf<Result<string, "SANDBOX_NOT_FOUND">>()
    expectTypeOf(session.readFile("a.png", { encoding: "binary" })).resolves.toEqualTypeOf<Result<Uint8Array, "SANDBOX_NOT_FOUND">>()
    expectTypeOf(session.close).returns.toEqualTypeOf<Promise<void>>()
  })
})

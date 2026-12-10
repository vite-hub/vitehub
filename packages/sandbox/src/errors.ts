import { defineErrors } from "@vite-hub/runtime"
import type { ResultError } from "@vite-hub/runtime"

import type { InferDiagnosticCodes } from "nostics"

const causeText = (cause: unknown) => cause instanceof Error ? cause.message : String(cause)

export const sandboxErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/sandbox/diagnostics",
  codes: {
    SANDBOX_CLOSED: {
      why: "The Sandbox was closed with `close()`, so it cannot run more operations.",
      fix: "Call `useSandbox(id)` again to open a new session.",
      status: 409,
    },
    SANDBOX_COMMAND_FAILED: {
      why: ({ command, cause }: { command: string, cause: unknown }) => `The command ${JSON.stringify(command)} did not run or did not end: ${causeText(cause)}`,
      fix: "Read `error.cause`. A command that ran and failed returns an `exitCode` other than `0`, not this error. Check the `timeout`, the `signal`, and that the command exists in the Sandbox.",
      status: 502,
    },
    SANDBOX_DRIVER_MISSING: {
      why: "`useSandbox()` found no Sandbox driver. No `driver` option was passed, `vitehub({ sandbox })` sets no driver, and the host has no Sandbox.",
      fix: "Pass a driver, such as `useSandbox(id, { driver: \"vercel\" })`, or set it for the app with `vitehub({ sandbox: { driver: \"vercel\" } })`. On Cloudflare, bind the Sandbox Durable Object as `SANDBOX`.",
    },
    SANDBOX_FILE_FAILED: {
      why: ({ operation, path, cause }: { operation: string, path: string, cause: unknown }) => `\`${operation}\` failed for ${JSON.stringify(path)}: ${causeText(cause)}`,
      fix: "Read `error.cause` for the error of the driver. Check that the path is in the Sandbox and that its user can write the folder.",
      status: 502,
    },
    SANDBOX_FILE_NOT_FOUND: {
      why: ({ path }: { path: string }) => `The path ${JSON.stringify(path)} does not exist in the Sandbox.`,
      fix: "Check the path, or call `exists(path)` first. A relative path starts at the working folder of the Sandbox.",
      status: 404,
    },
    SANDBOX_OPEN_FAILED: {
      why: ({ driver, cause }: { driver: string, cause: unknown }) => `The ${driver} driver could not open the Sandbox: ${causeText(cause)}`,
      fix: "Read `error.cause` for the error of the driver. Check the credentials and the bindings of the host, then call the operation again.",
      status: 502,
    },
    SANDBOX_OPERATION_FAILED: {
      why: ({ operation, cause }: { operation: string, cause: unknown }) => `\`${operation}\` failed: ${causeText(cause)}`,
      fix: "Read `error.cause` for the error of the driver, then call the operation again.",
      status: 502,
    },
    SANDBOX_PORT_FAILED: {
      why: ({ port, cause }: { port: number, cause: unknown }) => `Port ${port} could not be exposed: ${causeText(cause)}`,
      fix: "Read `error.cause`. On Vercel, declare the port when the Sandbox is created.",
      status: 502,
    },
    SANDBOX_PROCESS_FAILED: {
      why: ({ command, cause }: { command: string, cause: unknown }) => `The process ${JSON.stringify(command)} did not start: ${causeText(cause)}`,
      fix: "Read `error.cause`. Check that the command exists in the Sandbox.",
      status: 502,
    },
  },
})

export type SandboxErrorCode = InferDiagnosticCodes<typeof sandboxErrors> | "SANDBOX_OPERATION_UNSUPPORTED"

function causeRetryable(cause: unknown, depth = 0): boolean | undefined {
  if (typeof cause !== "object" || cause === null || depth > 8) return
  const retryable: unknown = Reflect.get(cause, "retryable")
  return typeof retryable === "boolean" ? retryable : causeRetryable(Reflect.get(cause, "cause"), depth + 1)
}

export function failed<TError extends ResultError<SandboxErrorCode>>(error: TError): TError {
  const retryable = causeRetryable(error.cause)
  if (retryable !== undefined) Object.defineProperty(error, "retryable", { configurable: true, enumerable: false, value: retryable })
  return error
}

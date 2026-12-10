import { defineErrors } from "@vite-hub/runtime"

const causeText = (cause: unknown) => cause instanceof Error ? cause.message : String(cause)

export const shellErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/shell/diagnostics",
  codes: {
    SHELL_COMMAND_FAILED: {
      why: ({ command, cause }: { command: string, cause: unknown }) => `The Shell driver failed to run ${JSON.stringify(command)}: ${causeText(cause)}`,
      fix: "Read `error.cause` for the error of the driver. A command that ran and failed returns an observation with an `exitCode` other than `0`, not this error.",
      status: 502,
    },
  },
})

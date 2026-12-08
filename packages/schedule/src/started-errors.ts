import { defineErrors } from "@vite-hub/runtime"

import type { ErrorCatalog } from "@vite-hub/runtime"

type StartedScheduleErrorCodes = {
  SCHEDULE_DEFINITION_LOAD_FAILED: { fix: string, why: (data: { name: string }) => string }
  SCHEDULE_INVALID_OPTIONS: { fix: string, why: (data: { problem: string }) => string }
  SCHEDULE_NOT_FOUND: { fix: string, why: (data: { id: string }) => string }
  SCHEDULE_NOT_STARTABLE: { fix: string, why: (data: { name: string }) => string }
  SCHEDULE_PAYLOAD_INVALID: { fix: string, why: (data: { name: string, problem: string }) => string }
  SCHEDULE_RUNTIME_INSTALL_FAILED: { fix: string, why: string }
  SCHEDULE_STORE_FAILED: { fix: string, why: string }
  SCHEDULE_STORE_MISSING: { fix: string, why: string }
}

export const startedScheduleErrors: ErrorCatalog<StartedScheduleErrorCodes> = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/schedule/diagnostics",
  codes: {
    SCHEDULE_DEFINITION_LOAD_FAILED: {
      why: ({ name }: { name: string }) => `The Schedule Definition "${name}" did not load. \`error.cause\` has the error of its module.`,
      fix: "Fix the error in `server/schedules/<name>.ts`, such as a failed import or a throw at the top level, then try again.",
    },
    SCHEDULE_INVALID_OPTIONS: {
      why: ({ problem }: { problem: string }) => `\`start()\` options are invalid: ${problem}`,
      fix: "Pass `{ at }` for one run, or `{ cron, timeZone }` for a repeating Schedule, and a JSON `payload`.",
    },
    SCHEDULE_NOT_FOUND: {
      why: ({ id }: { id: string }) => `No started Schedule has the id "${id}". It ran its last time, was cancelled, or never existed.`,
      fix: "List the started Schedules with `useSchedule(name).list()` or `vitehub schedule list`.",
    },
    SCHEDULE_NOT_STARTABLE: {
      why: ({ name }: { name: string }) => `No Schedule Definition without \`cron\` is named "${name}", so \`useSchedule(name).start()\` cannot start it.`,
      fix: "Add `server/schedules/<name>.ts` with `export default defineSchedule({ run })` and no `cron`. A Definition with its own `cron` runs only on that cron.",
    },
    SCHEDULE_PAYLOAD_INVALID: {
      why: ({ name, problem }: { name: string, problem: string }) => `The payload does not match the \`schema\` of the Schedule "${name}": ${problem}`,
      fix: "Pass a `payload` that the `schema` of `defineSchedule()` accepts.",
    },
    SCHEDULE_RUNTIME_INSTALL_FAILED: {
      why: "The Process Runtime did not install. The server cannot deliver started Schedules.",
      fix: "Read `error.cause` or the server startup log, fix the install error, then restart the server.",
    },
    SCHEDULE_STORE_FAILED: {
      why: "The Workflow that runs started Schedules failed. `error.cause` has the Workflow error.",
      fix: "Read `error.cause`, check that the Workflow driver of this server is reachable, then try again.",
    },
    SCHEDULE_STORE_MISSING: {
      why: "This server cannot run started Schedules. They run on the `vitehub/schedule-timers` Workflow, and this build has no such Workflow.",
      fix: "Add a Schedule Definition without `cron` in `server/schedules/`, enable `workflow` in `vitehub()`, and build with Nitro.",
    },
  },
})

export type StartedScheduleErrorCode = keyof StartedScheduleErrorCodes

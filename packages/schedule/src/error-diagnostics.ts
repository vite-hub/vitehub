import { withFix } from "@vite-hub/internal/diagnostics"
import { defineDiagnostics } from "nostics"

export const scheduleErrorDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/schedule/diagnostics",
  codes: {
    SCHEDULE_OPERATION_FAILED: {
      why: "Schedule operation failed.",
      fix: "Read `error.cause` for the error of the Schedule store or `run`. Check that the store is reachable, then retry.",
    },
    SCHEDULE_RUN_NOT_FOUND: {
      why: "Schedule Run was not found.",
      fix: "List the runs of the Schedule with `vitehub schedule runs list <name>` and pass one of their ids.",
    },

    // Published numbered errors.
    SCHEDULE_C0001: withFix("Pass `cron` to `defineSchedule()` as a non-empty string without spaces around it, such as `defineSchedule({ cron: \"0 9 * * *\", run })`. Remove `cron` for a Schedule that only `useSchedule(name).start()` starts."),
    SCHEDULE_C0002: withFix("Write `cron` as five fields with one space between them (minute, hour, day of month, month, day of week), such as `\"0 9 * * 1-5\"`."),
    SCHEDULE_C0003: withFix("Pass one object with a `run` function to `defineSchedule()`, such as `defineSchedule({ cron: \"0 9 * * *\", run })`."),
    SCHEDULE_C0004: withFix("Use only the `cron`, `manual`, `retries`, `run`, `schema`, `timeZone`, and `timeout` options in `defineSchedule()`, written in the object itself. Remove the other options."),
    SCHEDULE_C0005: withFix("Set `run` in `defineSchedule()` to a function, such as `run: async () => { ... }`."),
    SCHEDULE_C0006: withFix("Set `manual` in `defineSchedule()` to `true` or `false`. Set `timeZone` only together with `cron`, and use an IANA time zone, such as `\"Europe/Madrid\"`."),
    SCHEDULE_R0003: withFix("Write `cron` of `defineSchedule()` as a five-field cron string, such as `\"0 9 * * 1\"`, and `timeZone` as a string literal with an IANA name, such as `\"Europe/Madrid\"`."),
    SCHEDULE_R0004: withFix("Write `cron` of `defineSchedule()` as a string literal, such as `cron: \"0 9 * * *\"`."),
    SCHEDULE_R0005: withFix("Rename one of the two Schedule files that the message names, so that their Vercel function paths are different."),
    SCHEDULE_R0006: withFix("Rename one of the two Schedule files that the message names, so that their Netlify function files are different."),
    SCHEDULE_R0022: withFix("Set `timeZone` of the Schedule to an IANA time zone that the host supports, such as `\"Europe/Madrid\"`, or remove it to use UTC."),
    SCHEDULE_R0023: withFix("Write `cron` of the Schedule as five fields: minute, hour, day of the month, month, and day of the week."),
    SCHEDULE_R0024: withFix("Set Schedule `runtime.leaseTtl` and `runtime.interval` to durations longer than zero, such as `\"1m\"`, with `interval` at most `\"1m\"`, and `runtime.catchUp` to a duration of `\"0s\"` or more. Or omit them to use the defaults."),
    SCHEDULE_R0025: withFix("Set Schedule `runtime.concurrency` to a whole number of 1 or more, or omit it to run one Schedule at a time."),
    SCHEDULE_R0026: withFix("Do not call the Process Schedule Runtime after `close()`. Install a new runtime with `installProcessScheduleRuntime()` if the process must run Schedules again."),
    SCHEDULE_R0027: withFix("Send the Cloudflare scheduled event with a cron string. With `wrangler dev --test-scheduled`, call `/__scheduled?cron=*+*+*+*+*`."),
    SCHEDULE_R0028: withFix("Send the Cloudflare scheduled event with `scheduledTime` as a Unix time in milliseconds, or without `scheduledTime` to use the current time."),
    SCHEDULE_R0030: withFix("Pass a new `id` to `createAttempt()` of the Schedule Run store."),
    SCHEDULE_R0031: withFix("Pass a new `id` to `createRun()` of the Schedule Run store, or read the existing Run with `getRun(id)`."),
    SCHEDULE_R0032: withFix("Pass a new `id` to `createAttempt()` of the Schedule Run store."),
    SCHEDULE_R0033: withFix("Pass a new `id` to `createRun()` of the Schedule Run store, or read the existing Run with `getRun(id)`."),
    SCHEDULE_R0034: withFix("Deploy the output of the current build, and keep the file under `server/schedules/` of each Schedule that the host still triggers."),
    SCHEDULE_R0035: withFix("Read `error.cause` for the value that the Schedule `run` threw, and fix `run` in `server/schedules/<name>.ts`. Throw an `Error` so that the run keeps its stack."),
    SCHEDULE_B0001: withFix("Set `runtime: { driver: \"process\" }` in `hubSchedule()` or in `vitehub({ schedule })`, or remove `runtime` to let the host wake Schedules."),
    SCHEDULE_B0002: withFix("Set `runtime.prefix` in `hubSchedule()` or in `vitehub({ schedule })` to a string, such as `\"my-app:schedule\"`, or remove it to use `vitehub:schedule`."),
    SCHEDULE_B0003: withFix("Set `runtime.interval` in `hubSchedule()` or in `vitehub({ schedule })` to a duration longer than zero and at most `\"1m\"`, such as `\"30s\"`, or remove it to use `\"1m\"`."),
    SCHEDULE_B0004: withFix("Set `runtime.concurrency` in `hubSchedule()` or in `vitehub({ schedule })` to an integer of 1 or more, or remove it to use 1."),
    SCHEDULE_B0005: withFix("Write the Schedule file that the message names as `export default defineSchedule({ cron: \"...\", run })`, with literal option values and no spread or computed keys. If the file has a syntax error, correct it first."),
    SCHEDULE_B0006: withFix("Rename or remove one of the two Schedule definitions that the message lists. Each Schedule name must have one file in `server/schedules/` or one plugin contribution."),
    SCHEDULE_B0007: withFix("Correct the `vitehub.schedules` entry of the plugin that the message names. Give it a `name` and `definition: { module, export: \"default\" }`, where `module` is the absolute path or `file:` URL of a file that exists."),
    SCHEDULE_B0008: withFix("Set `cron` in `hubSchedule()` or in `vitehub({ schedule })` to a map of Schedule names to cron strings, such as `{ cleanup: \"0 0 * * *\" }`, and use only the names of existing Schedules."),
    SCHEDULE_B0009: withFix("Set Schedule `runtime.leaseTtl` to a duration longer than zero, such as `\"1m\"`, or omit it to use the `\"1m\"` default."),
    SCHEDULE_CRON_UNSUPPORTED: {
      why: ({ cron, reason, where }: { cron: string, reason: string, where: string }) => `${where} uses cron "${cron}", which the Schedule runtime cannot read: ${reason}`,
      fix: "Write `cron` with numbers, `*`, `,`, `-`, and `/`, such as `\"0 9 * * 1-5\"`. `L` and `?` are not supported. To run on the last day of a month, run on days 28-31 and return early in `run` when tomorrow is not the 1st.",
    },
    SCHEDULE_DEFINITION_EXPORT_INVALID: {
      why: ({ name }: { name: string }) => `Schedule "${name}" has no default export of defineSchedule() with a cron and a run function.`,
      fix: "Default-export `defineSchedule({ cron, run })` from the Schedule file that the message names, in `server/schedules/`.",
    },
    SCHEDULE_PROCESS_CLAIMS_IN_MEMORY: {
      why: "The Process Runtime claims each Schedule occurrence in memory, because the app has no Database. With several server processes, each one runs every occurrence.",
      fix: "Run one server only, or add a Postgres Database so that more than one server runs each occurrence once.",
    },
    SCHEDULE_RETENTION_TOO_SHORT: {
      why: ({ catchUp, retention }: { catchUp: string, retention: string }) => `Schedule \`retention\` is ${retention}, which is zero or shorter than the ${catchUp} that catch-up and restart recovery read back.`,
      fix: "Set `retention` in `hubSchedule()` or in `vitehub({ schedule })` to a duration longer than zero and not shorter than `runtime.catchUp`, or remove it to use the greater of 30 days and `runtime.catchUp`.",
    },
    SCHEDULE_RUNNER_INVALID: {
      why: ({ file }: { file: string }) => `The \`runner\` of the Schedule in ${file} is not a literal runner name.`,
      fix: "Write `runner` as a string literal with lowercase letters and digits, and single dashes between them, such as `runner: \"home\"`. The build reads it from source.",
    },
    SCHEDULE_RUNNER_NEEDS_CRON: {
      why: ({ file }: { file: string }) => `The Schedule in ${file} has \`runner\` and no \`cron\`. A runner has no Workflow, so nothing can start this Schedule.`,
      fix: "Add `cron` to the Schedule, or remove `runner`.",
    },
    SCHEDULE_RUNS_IN_WORKER_MEMORY: {
      why: "Static cron runs do not appear in `vitehub schedule runs` or the Console. The Worker keeps records for manual runs and runs of Schedules started with `useSchedule(name).start()` only in the isolate that wrote them, even with KV. The records are lost when that isolate stops.",
      fix: "Use Nitro-owned cron wakes with a Default Database, for example a D1 binding in `server/databases/default.ts`, to record runs. Otherwise, write what a run must keep, such as its result, to a Database or KV from its `run`.",
    },
    SCHEDULE_WORKFLOW_MISSING: {
      why: ({ names }: { names: string }) => `The Schedule Definitions ${names} have no \`cron\`, so only \`useSchedule(name).start()\` runs them. Started Schedules run on the \`vitehub/schedule-timers\` Workflow, and this build has no Workflow plugin.`,
      fix: "Install `@vite-hub/workflow` and enable `workflow` in `vitehub()`, or add the `hubWorkflow()` plugin. Or give each of these Definitions a `cron`.",
    },
  },
})

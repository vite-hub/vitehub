import { defineDiagnostics } from "nostics"

const dynamicError = {
  why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
}

export const scheduleErrorDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/schedule/diagnostics",
  codes: {
    SCHEDULE_DEFINITION_NOT_FOUND: {
      why: "The app has no Static Schedule Definition with this name, or the Console cannot run Schedules because `console.invoke` is off.",
      fix: "Pass the file name of a Schedule with `cron` in `server/schedules/`, such as `daily-report`. For a deployed app, set `console: { invoke: true }` (it is on in development).",
    },
    SCHEDULE_OPERATION_FAILED: {
      why: "Schedule operation failed.",
      fix: "Read `error.cause` for the error of the Schedule store or handler. Check that the store is reachable, then retry.",
    },
    SCHEDULE_RUN_NOT_FOUND: {
      why: "Schedule Run was not found.",
      fix: "List the runs of the Schedule with `vitehub schedule runs list <name>` and pass one of their ids.",
    },

    // Published numbered errors.
    SCHEDULE_C0001: {
      ...dynamicError,
      fix: "Pass `cron` to `defineSchedule()` as a non-empty string without spaces around it, such as `defineSchedule({ cron: \"0 9 * * *\", handler })`. Remove `cron` for a Schedule that only `startSchedule()` starts.",
    },
    SCHEDULE_C0002: {
      ...dynamicError,
      fix: "Write `cron` as five fields with one space between them (minute, hour, day of month, month, day of week), such as `\"0 9 * * 1-5\"`.",
    },
    SCHEDULE_C0003: {
      ...dynamicError,
      fix: "Pass one object with a `handler` to `defineSchedule()`, such as `defineSchedule({ cron: \"0 9 * * *\", handler })`.",
    },
    SCHEDULE_C0004: {
      ...dynamicError,
      fix: "Use only the `cron`, `handler`, `manual`, and `timeZone` options in `defineSchedule()`, written in the object itself. Remove the other options.",
    },
    SCHEDULE_C0005: {
      ...dynamicError,
      fix: "Set `handler` in `defineSchedule()` to a function, such as `handler: async () => { ... }`.",
    },
    SCHEDULE_C0006: {
      ...dynamicError,
      fix: "Set `manual` in `defineSchedule()` to `true` or `false`. Set `timeZone` only together with `cron`, and use an IANA time zone, such as `\"Europe/Madrid\"`.",
    },
    SCHEDULE_C0007: {
      ...dynamicError,
      fix: "Write `defineSchedule({ cron, handler })`.",
    },
    SCHEDULE_R0003: {
      ...dynamicError,
      fix: "Write `cron` of `defineSchedule()` as a five-field cron string, such as `\"0 9 * * 1\"`, and `timeZone` as a string literal with an IANA name, such as `\"Europe/Madrid\"`.",
    },
    SCHEDULE_R0004: {
      ...dynamicError,
      fix: "Write `cron` of `defineSchedule()` as a string literal, such as `cron: \"0 9 * * *\"`.",
    },
    SCHEDULE_R0005: {
      ...dynamicError,
      fix: "Rename one of the two Schedule files that the message names, so that their Vercel function paths are different.",
    },
    SCHEDULE_R0006: {
      ...dynamicError,
      fix: "Rename one of the two Schedule files that the message names, so that their Netlify function files are different.",
    },
    SCHEDULE_R0022: {
      ...dynamicError,
      fix: "Set `timeZone` of the Schedule to an IANA time zone that the host supports, such as `\"Europe/Madrid\"`, or remove it to use UTC.",
    },
    SCHEDULE_R0023: {
      ...dynamicError,
      fix: "Write `cron` of the Schedule as five fields: minute, hour, day of the month, month, and day of the week.",
    },
    SCHEDULE_R0024: {
      ...dynamicError,
      fix: "Set Schedule `runtime.leaseTtlMs` and `runtime.intervalMs` to numbers greater than zero, with `intervalMs` at most 60000, and `runtime.catchUpMs` to 0 or more. Or omit them to use the defaults.",
    },
    SCHEDULE_R0025: {
      ...dynamicError,
      fix: "Set Schedule `runtime.concurrency` to a whole number of 1 or more, or omit it to run one Schedule at a time.",
    },
    SCHEDULE_R0026: {
      ...dynamicError,
      fix: "Do not call the Process Schedule Runtime after `close()`. Install a new runtime with `installProcessScheduleRuntime()` if the process must run Schedules again.",
    },
    SCHEDULE_R0027: {
      ...dynamicError,
      fix: "Send the Cloudflare scheduled event with a cron string. With `wrangler dev --test-scheduled`, call `/__scheduled?cron=*+*+*+*+*`.",
    },
    SCHEDULE_R0028: {
      ...dynamicError,
      fix: "Send the Cloudflare scheduled event with `scheduledTime` as a Unix time in milliseconds, or without `scheduledTime` to use the current time.",
    },
    SCHEDULE_R0030: {
      ...dynamicError,
      fix: "Pass a new `id` to `createAttempt()` of the Schedule Run store.",
    },
    SCHEDULE_R0031: {
      ...dynamicError,
      fix: "Pass a new `id` to `createRun()` of the Schedule Run store, or read the existing Run with `getRun(id)`.",
    },
    SCHEDULE_R0032: {
      ...dynamicError,
      fix: "Pass a new `id` to `createAttempt()` of the Schedule Run store.",
    },
    SCHEDULE_R0033: {
      ...dynamicError,
      fix: "Pass a new `id` to `createRun()` of the Schedule Run store, or read the existing Run with `getRun(id)`.",
    },
    SCHEDULE_R0034: {
      ...dynamicError,
      fix: "Deploy the output of the current build, and keep the file under `server/schedules/` of each Schedule that the host still triggers.",
    },
    SCHEDULE_R0035: {
      ...dynamicError,
      fix: "Read `error.cause` for the value that the Schedule handler threw, and fix the handler in `server/schedules/<name>.ts`. Throw an `Error` so that the run keeps its stack.",
    },
    SCHEDULE_B0001: {
      ...dynamicError,
      fix: "Set `runtime: { driver: \"process\" }` in `hubSchedule()` or in `vitehub({ schedule })`, or remove `runtime` to let the host wake Schedules.",
    },
    SCHEDULE_B0002: {
      ...dynamicError,
      fix: "Set `runtime.prefix` in `hubSchedule()` or in `vitehub({ schedule })` to a string, such as `\"my-app:schedule\"`, or remove it to use `vitehub:schedule`.",
    },
    SCHEDULE_B0003: {
      ...dynamicError,
      fix: "Set `runtime.intervalMs` in `hubSchedule()` or in `vitehub({ schedule })` to a number greater than 0 and not more than `60000`, or remove it to use `60000`.",
    },
    SCHEDULE_B0004: {
      ...dynamicError,
      fix: "Set `runtime.concurrency` in `hubSchedule()` or in `vitehub({ schedule })` to an integer of 1 or more, or remove it to use 1.",
    },
    SCHEDULE_B0005: {
      ...dynamicError,
      fix: "Write the Schedule file that the message names as `export default defineSchedule({ cron: \"...\", handler })`, with literal option values and no spread or computed keys. If the file has a syntax error, correct it first.",
    },
    SCHEDULE_B0006: {
      ...dynamicError,
      fix: "Rename or remove one of the two Schedule definitions that the message lists. Each Schedule name must have one file in `server/schedules/` or one plugin contribution.",
    },
    SCHEDULE_B0007: {
      ...dynamicError,
      fix: "Correct the `vitehub.schedules` entry of the plugin that the message names. Give it a `name` and `definition: { module, export: \"default\" }`, where `module` is the absolute path or `file:` URL of a file that exists.",
    },
    SCHEDULE_B0008: {
      ...dynamicError,
      fix: "Set `cron` in `hubSchedule()` or in `vitehub({ schedule })` to a map of Schedule names to cron strings, such as `{ cleanup: \"0 0 * * *\" }`, and use only the names of existing Schedules. With the Process Runtime, remove `cron`, or set `providerOutput` to `\"nitro\"` or `\"standalone\"`.",
    },
    SCHEDULE_B0009: {
      ...dynamicError,
      fix: "Set Schedule `runtime.leaseTtlMs` to a finite number greater than zero, or omit it to use the 60000 ms default.",
    },
    SCHEDULE_CRON_UNSUPPORTED: {
      why: ({ cron, reason, where }: { cron: string, reason: string, where: string }) => `${where} uses cron "${cron}", which the Schedule runtime cannot read: ${reason}`,
      fix: "Write `cron` with numbers, `*`, `,`, `-`, and `/`, such as `\"0 9 * * 1-5\"`. `L` and `?` are not supported. To run on the last day of a month, run on days 28-31 and return early in the handler when tomorrow is not the 1st.",
    },
    SCHEDULE_DEFINITION_EXPORT_INVALID: {
      why: ({ name }: { name: string }) => `Schedule "${name}" has no default export of defineSchedule() with a cron and a handler.`,
      fix: "Default-export `defineSchedule({ cron, handler })` from the Schedule file that the message names, in `server/schedules/`.",
    },
    SCHEDULE_PROCESS_CLAIMS_IN_MEMORY: {
      why: "The Process Runtime claims each Schedule occurrence in memory, because the app has no Database. With several server processes, each one runs every occurrence.",
      fix: "Run one server only, or add a Postgres Database so that more than one server runs each occurrence once.",
    },
    SCHEDULE_RETENTION_TOO_SHORT: {
      why: ({ catchUpMs, retention }: { catchUpMs: number, retention: string }) => `Schedule \`retention\` is ${retention}, which is zero or shorter than the ${catchUpMs} ms that catch-up and restart recovery read back.`,
      fix: "Set `retention` in `hubSchedule()` or in `vitehub({ schedule })` to a duration longer than zero and not shorter than `runtime.catchUpMs`, or remove it to use the greater of 30 days and `runtime.catchUpMs`.",
    },
    SCHEDULE_RUNS_IN_WORKER_MEMORY: {
      why: "Static cron runs do not appear in `vitehub schedule runs` or the Console. The Worker keeps records for manual runs and runs of Schedules started with `startSchedule()` only in the isolate that wrote them, even with KV. The records are lost when that isolate stops.",
      fix: "Use Nitro-owned cron wakes with a Default Database, for example a D1 binding in `server/databases/default.ts`, to record runs. Otherwise, write what a run must keep, such as its result, to a Database or KV from its handler.",
    },
    SCHEDULE_RUNTIME_CATCH_UP_INVALID: {
      why: "Schedule Process Runtime catchUpMs must be a non-negative number.",
      fix: "Set `runtime.catchUpMs` in `hubSchedule()` or in `vitehub({ schedule })` to a number of 0 or more, or remove it to use one hour (`3600000`).",
    },
  },
})

import { defineErrors } from "@vite-hub/runtime"

export const analyticsErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/analytics/diagnostics",
  codes: {
    ANALYTICS_DRIVER_UNKNOWN: {
      why: ({ driver }: { driver: string }) => `\`analytics.driver\` is ${JSON.stringify(driver)}.`,
      fix: "Use `database`, `kv`, `cloudflare`, `plausible`, `posthog`, `umami`, or the path of a driver module that starts with `./` or `../`.",
    },
    ANALYTICS_ENV_MISSING: {
      why: ({ driver, name }: { driver: string, name: string }) => `The ${driver} driver needs the server variable \`${name}\`.`,
      fix: "Set it in `.env` for `vite dev`, and as a secret on the host. The configure page of Analytics lists the variables of each driver.",
    },
    ANALYTICS_EVENT_INVALID: {
      why: ({ issue }: { issue: string }) => `The event is not valid: ${issue}`,
      fix: "Pass a name of 1 to 100 characters and at most 30 properties. A property is a string of at most 1,000 characters, a finite number, a boolean, or `null`.",
      status: 400,
    },
    ANALYTICS_NOT_INSTALLED: {
      why: "Analytics is off in this app, or the server has not started yet.",
      fix: "Set `analytics: true` in `vitehub()`, and call `analytics` from a server route or a Nitro plugin, not at import time.",
    },
    ANALYTICS_OPERATION_FAILED: {
      why: ({ action, driver, reason }: { action: string, driver: string, reason?: string }) => `The ${driver} driver could not ${action}${reason ? `: ${reason}` : "."}`,
      fix: "Read `error.cause`. Check that the Database or KV store answers, or that the keys of the hosted platform are set and have the scopes that the hosts page lists.",
      status: 502,
    },
    ANALYTICS_OPERATION_UNSUPPORTED: {
      why: ({ driver, operation }: { driver: string, operation: string }) => `The ${driver} driver cannot ${operation}.`,
      fix: "Read the numbers in the platform itself, or use a driver that has them. The hosts page of Analytics lists what each driver reads.",
      status: 501,
    },
    ANALYTICS_QUERY_INVALID: {
      why: ({ issue }: { issue: string }) => `The query is not valid: ${issue}`,
      fix: "Change the option that the message names. The server API page lists the fields and metrics.",
      status: 400,
    },
    ANALYTICS_RANGE_TOO_LARGE: {
      why: ({ limit, unit }: { limit: number, unit: string }) => `The time range holds more than ${limit} ${unit}, so the count would be incomplete.`,
      fix: "Read a shorter range, or use the `database` driver, which has no such limit.",
      status: 400,
    },
    ANALYTICS_TABLES_MISSING: {
      why: "The Database has no `vitehub_analytics_events` table.",
      fix: "Run `vitehub database generate` to add the Analytics tables to your migrations, then `vitehub database migrate` to apply them. Restart the dev server.",
      status: 500,
    },
  },
})

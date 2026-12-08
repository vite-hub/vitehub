import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"
import { detectHost } from "@vite-hub/runtime/internal/detect-host"

import { getProcessScheduleDefinitions } from "../runtime/state.ts"

/** The host that wakes the Schedules of this server. `process` is the Process Runtime on Node. */
export type ScheduleDriver = "cloudflare" | "deno" | "netlify" | "process" | "vercel"

/**
 * What the host of the Schedules can do. `useSchedule(name).capabilities` returns it. A call whose flag is `false`
 * returns `SCHEDULE_OPERATION_UNSUPPORTED` with the reason.
 */
export type ScheduleCapabilities = Readonly<{
  /** A wake after a restart or a missed tick runs the occurrences that no wake ran. */
  catchUp: boolean
  /** The host keeps a record of each run, which `vitehub schedule runs` and the Console read. */
  history: boolean
  /** `start()`, `get()`, `list()` and `cancel()` work with started Schedules. */
  start: boolean
}>

/** The Process Runtime on Node: it wakes each minute, keeps runs and started Schedules in KV, and catches up. */
export const processScheduleCapabilities: ScheduleCapabilities = defineDriverCapabilities("process", { catchUp: true, history: true, start: true })

/** Cloudflare Cron Triggers, through the Nitro build. */
export const cloudflareScheduleCapabilities: ScheduleCapabilities = defineDriverCapabilities("cloudflare", { catchUp: false, history: true, start: true }, {
  catchUp: "Each Cron Trigger checks its own minute only, so a minute that does not fire does not run later.",
})

/** Vercel Cron Jobs, through the Nitro build. */
export const vercelScheduleCapabilities: ScheduleCapabilities = defineDriverCapabilities("vercel", { catchUp: false, history: true, start: true }, {
  catchUp: "Vercel Cron calls the route for the current time only, so a call that does not happen does not run later.",
})

/** Netlify Scheduled Functions. */
export const netlifyScheduleCapabilities: ScheduleCapabilities = defineDriverCapabilities("netlify", { catchUp: false, history: false, start: true }, {
  catchUp: "Netlify calls a scheduled function for the current time only, so a call that does not happen does not run later.",
  history: "Netlify scheduled functions record no runs.",
})

/** `Deno.cron`, which `.output/schedule/deno-cron.mjs` registers. */
export const denoScheduleCapabilities: ScheduleCapabilities = defineDriverCapabilities("deno", { catchUp: false, history: false, start: false }, {
  catchUp: "Deno.cron calls the handler for the current time only, so a tick that does not happen does not run later.",
  history: "The Deno.cron output runs without Nitro plugins, so it records no runs.",
  start: "The Deno.cron output runs without Nitro plugins, so it has no store for started Schedules.",
})

const capabilities: Readonly<Record<ScheduleDriver, ScheduleCapabilities>> = {
  cloudflare: cloudflareScheduleCapabilities,
  deno: denoScheduleCapabilities,
  netlify: netlifyScheduleCapabilities,
  process: processScheduleCapabilities,
  vercel: vercelScheduleCapabilities,
}

/** The capabilities of the host of this server. A server with the Process Runtime, or on Node, uses `process`. */
export function scheduleCapabilities(): ScheduleCapabilities {
  if (getProcessScheduleDefinitions()) return processScheduleCapabilities
  const host = detectHost()
  return host && host !== "node" ? capabilities[host] : processScheduleCapabilities
}

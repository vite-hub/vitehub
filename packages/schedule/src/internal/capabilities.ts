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
  /**
   * `get()` and `list()` return `at`, `cron`, `timeZone` and `payload` of a started Schedule. When it is `false`, they
   * return only `id`, `name` and `createdAt`, because the Workflow driver does not return the payload of an instance.
   */
  details: boolean
  /** A wake after a restart or a missed tick runs the occurrences that no wake ran. */
  catchUp: boolean
  /** The host keeps a record of each run, which `vitehub schedule runs` and the Console read. */
  history: boolean
  /** `list()` reads the started Schedules. */
  list: boolean
  /** `start()`, `get()` and `cancel()` work with started Schedules. They run on the `vitehub/schedule-timers` Workflow. */
  start: boolean
}>

/** The Process Runtime on Node: it wakes each minute, keeps runs in KV, and catches up. */
export const processScheduleCapabilities: ScheduleCapabilities = defineDriverCapabilities("process", { catchUp: true, details: true, history: true, list: true, start: true })

/** Cloudflare Cron Triggers, through the Nitro build. */
export const cloudflareScheduleCapabilities: ScheduleCapabilities = defineDriverCapabilities("cloudflare", { catchUp: false, details: false, history: true, list: false, start: true }, {
  catchUp: "Each Cron Trigger checks its own minute only, so a minute that does not fire does not run later.",
  details: "The Cloudflare Workflow binding does not return the payload of an instance, so `get()` returns only `id`, `name` and `createdAt`.",
  list: "The Cloudflare Workflow binding cannot list instances.",
})

/** Vercel Cron Jobs, through the Nitro build. */
export const vercelScheduleCapabilities: ScheduleCapabilities = defineDriverCapabilities("vercel", { catchUp: false, details: false, history: true, list: true, start: true }, {
  details: "The Vercel Workflow DevKit does not return the input of a run, so `get()` and `list()` return only `id`, `name` and `createdAt`.",
  catchUp: "Vercel Cron calls the route for the current time only, so a call that does not happen does not run later.",
})

/** Netlify Scheduled Functions. */
export const netlifyScheduleCapabilities: ScheduleCapabilities = defineDriverCapabilities("netlify", { catchUp: false, details: false, history: false, list: false, start: false }, {
  details: "Netlify has no Workflow driver, and started Schedules run on Workflow.",
  catchUp: "Netlify calls a scheduled function for the current time only, so a call that does not happen does not run later.",
  history: "Netlify scheduled functions record no runs.",
  list: "Netlify has no Workflow driver, and started Schedules run on Workflow.",
  start: "Netlify has no Workflow driver, and started Schedules run on Workflow.",
})

/** `Deno.cron`, which `.output/schedule/deno-cron.mjs` registers. */
export const denoScheduleCapabilities: ScheduleCapabilities = defineDriverCapabilities("deno", { catchUp: false, details: false, history: false, list: false, start: false }, {
  details: "The Deno.cron output runs without Nitro plugins, so it has no Workflow for started Schedules.",
  catchUp: "Deno.cron calls the handler for the current time only, so a tick that does not happen does not run later.",
  history: "The Deno.cron output runs without Nitro plugins, so it records no runs.",
  list: "The Deno.cron output runs without Nitro plugins, so it has no Workflow for started Schedules.",
  start: "The Deno.cron output runs without Nitro plugins, so it has no Workflow for started Schedules.",
})

const noLambdaScheduler = "ViteHub has no Schedule driver for AWS Lambda."
const lambdaCapabilities = defineDriverCapabilities("aws-lambda", { catchUp: false, details: false, history: false, list: false, start: false }, {
  catchUp: noLambdaScheduler,
  details: noLambdaScheduler,
  history: noLambdaScheduler,
  list: noLambdaScheduler,
  start: noLambdaScheduler,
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
  if (host === "aws-lambda") return lambdaCapabilities
  return host && host !== "node" ? capabilities[host] : processScheduleCapabilities
}

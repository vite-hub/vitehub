import { enableViteHubTestMode } from "@vite-hub/runtime/internal/test-mode-setup"

import type { DeliverChannelOptions, SignInTestUser, TestBrowserInput, TestBrowserOutput, TestEmailMessage, TestScheduleDefinition, TestScheduleRunRecord, TestSignIn } from "./internal/test-types.ts"

export type { DeliverChannelOptions, SignInTestUser, TestBrowserInput, TestBrowserOutput, TestSignIn }

export interface ViteHubTestOptions {
  /** The app folder that has `server/`. Database reads its migrations from there. Defaults to the current folder. */
  root?: string
}

/** One Queue job that the app sent during the current test. */
export interface ViteHubTestJob {
  id: string
  options: Record<string, unknown>
  payload: unknown
  queue: string
}

/** One Workflow run that the app started during the current test. */
export interface ViteHubTestWorkflowRun {
  deferred: boolean
  id: string
  payload: unknown
  status: "queued" | "cancelled"
  workflow: string
}

/** One `useBrowser(name).run()` call that the app made during the current test. */
export interface ViteHubTestBrowserRun {
  browser: string
  input: unknown
}

interface BrowserTestBackend {
  runs: ViteHubTestBrowserRun[]
  scripts: Map<string, (input: unknown) => unknown>
}

export interface RunScheduleTestOptions {
  /** The Schedule name in the run record. Defaults to `schedule`. */
  name?: string
  /** The time the handler receives as `scheduledAt`, as if the cron fired then. Defaults to now. */
  scheduledAt?: Date
}

export interface ViteHubTest {
  /** Messages that `email.send()` accepted during the current test. No provider runs. */
  readonly emails: readonly TestEmailMessage[]
  /** Jobs that `useQueue(name).send()`, `sendBatch()`, and `defer()` sent during the current test. No handler runs. */
  readonly jobs: readonly ViteHubTestJob[]
  /** Runs that `useWorkflow(name).start()`, `startBatch()` and `defer()` started during the current test. No `run` function runs. */
  readonly workflows: readonly ViteHubTestWorkflowRun[]
  /** Calls of `useBrowser(name).run()` during the current test, in call order. No Chromium starts. */
  readonly browserRuns: readonly ViteHubTestBrowserRun[]
  /**
   * Sends one webhook delivery to a Channel of an Agent, as the provider would, and waits for the work that it starts.
   * Pass the header that the Channel checks, such as `x-telegram-bot-api-secret-token`, in `options.headers`.
   */
  deliverChannel: (agent: { resolve: (...args: never[]) => unknown }, channel: string, body: unknown, options?: DeliverChannelOptions) => Promise<Response>
  /**
   * Runs a Schedule Definition once, as its cron would, and waits for the work that it starts with `waitUntil()`.
   * Returns the run record. A handler error rejects the promise.
   */
  runSchedule: (definition: TestScheduleDefinition, options?: RunScheduleTestOptions) => Promise<TestScheduleRunRecord>
  /**
   * Signs in a user of the app's Auth Definition and returns headers with its session cookie, so `requireAuth()` accepts
   * the request. Auth creates the user when no user has this email. Needs Auth with a database, or Auth's default
   * memory database.
   */
  signIn: (user?: SignInTestUser) => Promise<TestSignIn>
  /** Empties every in-memory backend and clears the `setEnv()` values. Call it in `beforeEach`. */
  reset: () => Promise<void>
  /**
   * Sets what `useBrowser(name).run(input)` returns until the next reset. `run` stands in for the Definition's `run`: it
   * receives the input, and its value is the result. A throw gives `BROWSER_RUN_FAILED` with the error in `cause`.
   * Without it, a run returns `BROWSER_UNAVAILABLE`, because tests start no Chromium. It runs even when the registry has no
   * Definition of this name, such as under `node --test` without `vite-hub/test/register`.
   */
  setBrowser: <const TName extends string>(name: TName, run: (input: TestBrowserInput<TName>) => TestBrowserOutput<TName> | Promise<TestBrowserOutput<TName>>) => void
  /** Sets Server Env values until the next reset. `undefined` removes a value. They win over `process.env`. */
  setEnv: (values: Record<string, string | undefined>) => void
}

/**
 * Turns on test mode for this test file. KV, Blob, Database, Queue, Workflow, Email, Rate Limit, Browser, and Auth then use local backends that
 * `reset()` empties, so a test runs the app's own server code with no mocks and no provider account.
 */
export function setupViteHubTest(options: ViteHubTestOptions = {}): ViteHubTest {
  const mode = enableViteHubTestMode(options)
  let scheduleRuns = 0
  return {
    get emails() { return mode.peek<{ messages: TestEmailMessage[] }>("email")?.messages ?? [] },
    get jobs() { return mode.peek<ViteHubTestJob[]>("queue") ?? [] },
    get workflows() { return mode.peek<ViteHubTestWorkflowRun[]>("workflow") ?? [] },
    get browserRuns() { return mode.peek<BrowserTestBackend>("browser")?.runs ?? [] },
    async deliverChannel(agent, channel, body, options) {
      const { deliverChannel } = await import("@vite-hub/agent/test")
      // SAFETY: Accept the Agent's structural entry without importing its optional declarations into the facade.
      return await deliverChannel(agent as Parameters<typeof deliverChannel>[0], channel, body, options)
    },
    async runSchedule(definition, options = {}) {
      const { createMemoryScheduleRunStore, executeSchedule } = await import("@vite-hub/schedule/internal/runtime")
      const name = options.name ?? "schedule"
      const runIdSuffix = `test${++scheduleRuns}`
      return await executeSchedule({
        definition,
        runIdSuffix,
        runStore: mode.backend("schedule", createMemoryScheduleRunStore),
        scheduleId: name,
        source: "manual",
        ...(options.scheduledAt ? { scheduledAt: options.scheduledAt } : {}),
        target: name,
      })
    },
    async signIn(user) {
      const { signIn } = await import("@vite-hub/auth/test")
      return await signIn(user)
    },
    reset: () => mode.reset(),
    setBrowser(name, run) {
      // SAFETY: Browser calls the stand-in only for this name, with the input that the app passed to `run()`.
      const script = run as (input: unknown) => unknown
      mode.backend("browser", (): BrowserTestBackend => ({ runs: [], scripts: new Map() })).scripts.set(name, script)
    },
    setEnv(values) {
      for (const [name, value] of Object.entries(values)) {
        if (value === undefined) delete mode.env[name]
        else mode.env[name] = value
      }
    },
  }
}

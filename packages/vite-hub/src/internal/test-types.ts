import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { Duration, SerializedResponse } from "@vite-hub/runtime"

declare global {
  interface ViteHubBrowserDefinitionModules {}
}

type BrowserDefinitionOf<TName extends string> = TName extends keyof ViteHubBrowserDefinitionModules
  ? ViteHubBrowserDefinitionModules[TName] extends { default?: infer TDefinition } ? NonNullable<TDefinition> : never
  : never

/** The input of the Browser Definition with this name, or `unknown` when the app has no generated types for it. */
export type TestBrowserInput<TName extends string> = BrowserDefinitionOf<TName> extends { run: (input: infer TInput, ...args: never[]) => unknown } ? TInput : unknown

/** The value that `run` of the Browser Definition with this name returns, or `unknown` when the app has no generated types for it. */
export type TestBrowserOutput<TName extends string> = BrowserDefinitionOf<TName> extends { run: (...args: never[]) => infer TResult } ? Awaited<TResult> : unknown

export interface DeliverChannelOptions {
  /** The Agent name in the webhook URL and in each run. Defaults to `agent`. */
  agentName?: string
  /** Request headers, such as the signature or secret header that the Channel checks. */
  headers?: ConstructorParameters<typeof Headers>[0]
}

type EmailAddress = string | { email: string, name?: string }
type EmailAddressList = EmailAddress | readonly EmailAddress[]

type EmailBody =
  | { text: string, html?: string }
  | { html: string, text?: string }

export type TestEmailMessage = EmailBody & {
  from: EmailAddress
  to: EmailAddressList
  cc?: EmailAddressList
  bcc?: EmailAddressList
  replyTo?: EmailAddressList
  subject: string
  headers?: Record<string, string>
  attachments?: readonly {
    filename: string
    content: string | Uint8Array
    contentType?: string
    disposition?: "attachment" | "inline"
    cid?: string
  }[]
  tags?: readonly { name: string, value: string }[]
  idempotencyKey?: string
  delay?: Duration
  unsubscribe?: { url?: string, mailto?: string, oneClick?: boolean }
  metadata?: Record<string, string>
}

export interface TestScheduleContext {
  attempt: number
  id: string
  payload: unknown
  scheduledAt: Date
  signal: AbortSignal
  waitUntil(promise: PromiseLike<unknown>): void
}

export interface TestScheduleDefinition {
  cron?: string
  run(context: TestScheduleContext): unknown
  schema?: StandardSchemaV1<unknown, unknown>
  timeZone?: string
  options?: { manual?: boolean }
}

export interface TestScheduleRunRecord {
  attemptCount: number
  completedAt?: Date
  createdAt: Date
  error?: { message: string, name?: string, stack?: string }
  id: string
  scheduleId: string
  response?: SerializedResponse
  scheduledAt: Date
  startedAt?: Date
  status: "queued" | "running" | "completed" | "failed"
  target: string
  updatedAt: Date
}

/** The user to sign in. Auth creates it when no user has this email. Other fields, such as `role`, go to the new user. */
export interface SignInTestUser {
  email?: string
  name?: string
  [field: string]: unknown
}

/** A signed-in session of the app's Auth Definition. */
export interface TestSignIn {
  /** The `cookie` header of the session. */
  cookie: string
  /** Headers with the session cookie. Pass them to a `Request` so that `requireAuth()` accepts it. */
  headers: Headers
  session: { id: string, token: string, userId: string, expiresAt: Date, [field: string]: unknown }
  user: { id: string, email: string, name: string, [field: string]: unknown }
}

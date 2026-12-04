import { internalErrorDiagnostics } from "./error-diagnostics.ts"
import { readHostCredentialsFromEnv } from "./host-credentials.ts"
import { classifyProviderFailure, cloudflareProductOfPath, readProviderErrorCodes } from "./provider-failure.ts"
import type { Diagnostic } from "nostics"

import type { ProviderFailureKind, ProviderFailureSource } from "./provider-failure.ts"

export type { ProviderFailureKind } from "./provider-failure.ts"
export type ProvisionProvider = "cloudflare" | "vercel"

export interface ProvisionLogger {
  log: (message: string) => void
  warn: (message: string) => void
}

export interface ProvisionContext {
  env: Record<string, string | undefined>
  fetch: typeof globalThis.fetch
  logger: ProvisionLogger
  markPlanUnchecked?: () => void
}

// Non-secret identifiers produced by an applied action, merged into Provision State.
export interface ProvisionState {
  cloudflare?: Record<string, Record<string, string>>
  vercel?: Record<string, Record<string, string>>
}

export interface ProvisionResult {
  // Non-secret identifiers keyed by provider category, e.g. { d1: { primary: "<uuid>" } }.
  ids?: ProvisionState
}

export interface ProvisionAction {
  kind: string
  name: string
  exists: boolean
  pending?: boolean
  /** Describes the change that `apply()` makes to an existing resource, for example `read replication: disabled -> auto`. */
  update?: string
  apply: () => Promise<ProvisionResult>
}

/** One Provision State category that a step records, with the keys that current Definitions use. */
export interface ProvisionStateCategory {
  category: string
  declared: readonly string[]
  /** Provider resource identity for shared-resource checks. Return undefined when the recorded id lacks enough information. Defaults to the recorded id. */
  resourceIdentity?: (entry: { id: string, key: string }) => string | undefined
  /** Identity expected by current config for a declared key. Omit when it cannot be established without provider access. */
  declaredResourceIdentity?: (key: string) => string | undefined
  /** Tells a developer how to delete the resource of a recorded entry that no Definition declares. ViteHub never runs it. */
  deleteHint: (entry: { id: string, key: string }) => string
}

/**
 * Whether a value from Provision State can appear in a copyable shell command as is.
 * The file is editable, so a hint shows a command only for plain names and ids.
 */
export function isShellSafeProvisionValue(value: string): boolean {
  return /^[A-Za-z0-9][\w.-]*$/.test(value)
}

export interface ProvisionStep {
  id: string
  provider: ProvisionProvider
  plan: (context: ProvisionContext) => Promise<ProvisionAction[]>
  hasResources?: (context: Pick<ProvisionContext, "env">) => boolean
  /** Describes the Provision State this step records. Runs without network access, also without credentials. */
  recordedState?: (context: Pick<ProvisionContext, "env">) => ProvisionStateCategory[]
}

export interface PlannedProvisionAction {
  action: ProvisionAction
  step: string
}

export interface ProvisionPlan {
  actions: PlannedProvisionAction[]
  checked: boolean
  warnings: string[]
}

/** Plans one provider in step order and collects warnings and explicit unchecked state. */
export async function planProvisionSteps(
  provider: ProvisionProvider,
  steps: readonly ProvisionStep[],
  context: Omit<ProvisionContext, "markPlanUnchecked">,
): Promise<ProvisionPlan> {
  const warnings: string[] = []
  let checked = true
  const planContext: ProvisionContext = {
    ...context,
    logger: {
      log: message => context.logger.log(message),
      warn(message) {
        warnings.push(message)
        context.logger.warn(message)
      },
    },
    markPlanUnchecked: () => { checked = false },
  }
  const actions: PlannedProvisionAction[] = []
  for (const step of steps) {
    if (step.provider !== provider) continue
    for (const action of await step.plan(planContext)) actions.push({ action, step: step.id })
  }
  return { actions, checked, warnings }
}

export interface CloudflareProvisionConfig {
  accountId: string
  token: string
}

/**
 * The warning of a Cloudflare Provision Step that skips without credentials. `vitehub provision` and `vitehub deploy`
 * read a `wrangler login` of the Wrangler installed in the project, so the warning names it.
 */
export function cloudflareProvisionSkipWarning(skipping: string): string {
  return `${skipping}, missing CLOUDFLARE_ACCOUNT_ID/CLOUDFLARE_API_TOKEN. Install Wrangler in the project and run \`npx wrangler login\`, or set both variables. With more than one Cloudflare account, also set CLOUDFLARE_ACCOUNT_ID.`
}

export function resolveCloudflareProvisionConfig(env: Record<string, string | undefined>): CloudflareProvisionConfig | undefined {
  const credentials = readHostCredentialsFromEnv("cloudflare", env)
  if (!credentials?.accountId) return
  return { accountId: credentials.accountId, token: credentials.token }
}

export interface VercelProvisionConfig {
  teamId?: string
  token: string
}

export function resolveVercelProvisionConfig(env: Record<string, string | undefined>): VercelProvisionConfig | undefined {
  const credentials = readHostCredentialsFromEnv("vercel", env)
  if (!credentials) return
  return { token: credentials.token, teamId: credentials.teamId }
}

export interface CloudflareEnvelope<T> {
  result?: T
  result_info?: {
    count?: number
    page?: number
    per_page?: number
    total_count?: number
    total_pages?: number
    cursor?: string
  }
  success?: boolean
  errors?: Array<{ code?: number, message?: string }>
}

interface ProvisionRequestOptions {
  method?: string
  body?: unknown
  headers?: Record<string, string>
  query?: Record<string, string>
}

interface ParsedProvisionRequestOptions<T> extends ProvisionRequestOptions {
  parse: (value: unknown) => T
}

function ownParser<T>(options: ProvisionRequestOptions | ParsedProvisionRequestOptions<T>): ((value: unknown) => T) | undefined {
  if (!Object.hasOwn(options, "parse")) return
  // SAFETY: The options contract permits parse only as a response parser, and the own-property check excludes inherited parsers.
  return (options as ParsedProvisionRequestOptions<T>).parse
}

export interface ProvisionRequest {
  (path: string, options?: ProvisionRequestOptions): Promise<unknown>
  <T>(path: string, options: ParsedProvisionRequestOptions<T>): Promise<T>
}

/** `INTERNAL_R0013`: a provider API call of provisioning failed. Match on `kind`, not on the status or the message. */
export type ProvisionRequestError = Diagnostic & { readonly codes: readonly (number | string)[], readonly kind: ProviderFailureKind, readonly status: number }

function provisionRequestError(method: string, path: string, status: number, codes: readonly (number | string)[], kind: ProviderFailureKind): ProvisionRequestError {
  const suffix = codes.length ? ` Provider code${codes.length === 1 ? "" : "s"}: ${codes.join(", ")}.` : ""
  return Object.assign(internalErrorDiagnostics.INTERNAL_R0013({ message: `Provision request failed: ${method} ${path} (${status}).${suffix}` }), { codes, kind, status })
}

/** Whether `error` is a failed provider API call of provisioning. */
export function isProvisionRequestError(error: unknown): error is ProvisionRequestError {
  return error instanceof Error && Reflect.get(error, "code") === "INTERNAL_R0013"
}

// Minimal JSON REST client for provisioning. Uses the provided fetch; no SDK dependency.
function createJsonClient(source: (path: string) => ProviderFailureSource, baseURL: string, headers: Record<string, string>, fetchImpl: typeof globalThis.fetch, baseQuery?: Record<string, string>): ProvisionRequest {
  return async function request<T>(path: string, options: ProvisionRequestOptions | ParsedProvisionRequestOptions<T> = {}): Promise<unknown> {
    const url = new URL(`${baseURL}${path}`)
    const query = Object.hasOwn(options, "query") ? options.query : undefined
    for (const [key, value] of Object.entries({ ...baseQuery, ...query })) {
      url.searchParams.set(key, value)
    }
    const method = Object.hasOwn(options, "method") ? options.method : undefined
    const body = Object.hasOwn(options, "body") ? options.body : undefined
    const requestHeaders = Object.hasOwn(options, "headers") ? options.headers : undefined
    const init: RequestInit = { method: method ?? "GET", headers: { ...requestHeaders, ...headers } }
    if (body !== undefined) {
      init.headers = { ...init.headers, "content-type": "application/json" }
      init.body = JSON.stringify(body)
    }
    const response = await fetchImpl(url, init)
    if (!response.ok) {
      const codes = readProviderErrorCodes(await response.json().catch(() => undefined))
      const kind = classifyProviderFailure(source(path), { codes, status: response.status }) ?? "unavailable"
      throw provisionRequestError(method ?? "GET", path, response.status, codes, kind)
    }
    const value: unknown = await response.json()
    const parse = ownParser(options)
    return parse ? parse(value) : value
  }
}

export interface CloudflareProvisionRequest {
  (path: string, options?: ProvisionRequestOptions): Promise<CloudflareEnvelope<unknown>>
  <T>(path: string, options: ParsedProvisionRequestOptions<T>): Promise<CloudflareEnvelope<T>>
}

// Keep provisioning HTTP local so the CLI does not grow a public CI abstraction.
export function createCloudflareProvisionClient(config: CloudflareProvisionConfig, fetchImpl: typeof globalThis.fetch = globalThis.fetch): CloudflareProvisionRequest {
  return createCloudflareClient(`https://api.cloudflare.com/client/v4/accounts/${config.accountId}`, config.token, fetchImpl)
}

/** A Cloudflare REST client for requests outside one account, such as `GET /accounts`. */
export function createCloudflareApiClient(token: string, fetchImpl: typeof globalThis.fetch = globalThis.fetch): CloudflareProvisionRequest {
  return createCloudflareClient("https://api.cloudflare.com/client/v4", token, fetchImpl)
}

function createCloudflareClient(baseURL: string, token: string, fetchImpl: typeof globalThis.fetch): CloudflareProvisionRequest {
  const client = createJsonClient(path => ({ host: "cloudflare", product: cloudflareProductOfPath(path) }), baseURL, { authorization: `Bearer ${token}` }, fetchImpl)
  return async <T>(path: string, options: ProvisionRequestOptions | ParsedProvisionRequestOptions<T> = {}) => {
    // SAFETY: Without a parser, Cloudflare result data retains the request's unknown response contract.
    const parse = ownParser(options) ?? ((value: unknown) => value as T)
    return await client(path, {
      ...options,
      parse(value) {
        if (!value || Object(value) !== value) throw internalErrorDiagnostics.INTERNAL_R0010({ message: "Cloudflare provisioning returned an invalid response." })
        // SAFETY: The object check establishes the optional Cloudflare envelope representation.
        const envelope = value as CloudflareEnvelope<unknown>
        return { ...envelope, result: envelope.result === undefined ? undefined : parse(envelope.result) }
      },
    })
  }
}

export interface CloudflarePagedListOptions<T> {
  parse: (value: unknown) => T[]
  /** Sent as `per_page`. Omit it when the endpoint does not accept a page size. */
  perPage?: number
  query?: Record<string, string>
}

/**
 * Reads every page of a Cloudflare list that pages with `page` and `result_info`.
 * R2 bucket lists page with a cursor instead and do not use this helper.
 */
export async function listCloudflarePages<T>(request: CloudflareProvisionRequest, path: string, options: CloudflarePagedListOptions<T>): Promise<T[]> {
  const items: T[] = []
  for (let page = 1; ; page++) {
    const query: Record<string, string> = { ...options.query, page: String(page) }
    if (options.perPage !== undefined) query.per_page = String(options.perPage)
    const listed = await request(path, { parse: options.parse, query })
    const pageItems = listed.result ?? []
    items.push(...pageItems)
    const info = listed.result_info
    if (info?.page !== undefined && info.page !== page) {
      throw internalErrorDiagnostics.INTERNAL_R0010({ message: `Cloudflare provisioning returned page ${info.page} of ${path} for page ${page}.` })
    }
    if (!pageItems.length) return items
    if (info?.total_pages !== undefined) {
      if (page >= info.total_pages) return items
    }
    else if (info?.total_count !== undefined) {
      if (page * (info.per_page ?? options.perPage ?? pageItems.length) >= info.total_count) return items
    }
    else if (options.perPage === undefined || pageItems.length < options.perPage) return items
  }
}

// Minimal Vercel REST client for provisioning. teamId is applied to every request as a query param.
export function createVercelProvisionClient(config: VercelProvisionConfig, fetchImpl: typeof globalThis.fetch = globalThis.fetch): ProvisionRequest {
  return createJsonClient(
    () => ({ host: "vercel" }),
    "https://api.vercel.com",
    { authorization: `Bearer ${config.token}` },
    fetchImpl,
    config.teamId ? { teamId: config.teamId } : undefined,
  )
}

/** A Netlify REST client for `https://api.netlify.com/api/v1`. */
export function createNetlifyApiClient(token: string, fetchImpl: typeof globalThis.fetch = globalThis.fetch): ProvisionRequest {
  return createJsonClient(() => ({ host: "netlify" }), "https://api.netlify.com/api/v1", { authorization: `Bearer ${token}` }, fetchImpl)
}

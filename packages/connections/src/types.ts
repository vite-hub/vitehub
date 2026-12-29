import type { Duration, Result } from "@vite-hub/runtime"
import * as v from "valibot"

import type { ConnectionsErrorCode } from "./errors.ts"
import type { EnvAccessContext } from "@vite-hub/env/bridge"
import type { EnvStoreDatabase } from "@vite-hub/env/database"

/** Maximum name length that fits the Env Bridge `connection/<name>` key. */
export const CONNECTION_NAME_MAX_LENGTH = 501
export const TOOL_APPROVAL_TTL_MS: number = 15 * 60_000

/** A Connection name: 1 to 501 characters, without leading or trailing whitespace. */
export const connectionNameSchema: v.GenericSchema<string> = v.pipe(v.string(), v.minLength(1), v.maxLength(CONNECTION_NAME_MAX_LENGTH), v.check(value => value === value.trim(), "Connection names cannot start or end with whitespace."))

/** Type shape of one provider API method. Generated catalogs describe each method with it. */
export interface ConnectionMethodSignature {
  /** Catalog HTTP method. Only GET reads execute during dry run. */
  method: string
  body: unknown
  params: object
  response: unknown
}

export type ConnectionReadMethod = "GET" | "HEAD" | "OPTIONS"

export function isConnectionReadMethod(method: string): method is ConnectionReadMethod {
  return method === "GET" || method === "HEAD" || method === "OPTIONS"
}

/** Runtime description of one provider API. */
export interface ConnectionApiCatalog {
  /** Base URL that method paths are relative to. */
  readonly rootUrl: string
  /** Method id to `[HTTP method, path template, body]`. The body is `true` for JSON, `"binary"` for raw bytes, or `false` for none. */
  readonly methods: Readonly<Record<string, readonly [string, string, boolean | "binary"]>>
  /** Write methods that an access rule must name exactly. A trailing `.*` matches a subtree. */
  readonly highRisk?: readonly string[]
}

/** A value, or a function that reads it when the provider needs it, for example from Server Env. */
export type ConnectionValue = string | (() => string | undefined | Promise<string | undefined>)

/** OAuth token endpoint response. */
export interface ConnectionTokenResponse {
  access_token: string
  earliest_refresh_at?: number
  expires_in?: number
  id_token?: string
  refresh_token?: string
  scope?: string
  token_type?: string
}

export interface ConnectionAccount {
  email?: string
  /** The account handle, for providers that have one, such as Bluesky. */
  handle?: string
  id: string
}

/**
 * How ViteHub sends requests to a provider. It applies to `fetch` and API method calls of the
 * Connection, on the server. Omit it to send each request once, without pacing or a timeout.
 */
export interface ConnectionRequestPolicy {
  /**
   * Connections with the same bucket share one request schedule and one 429 pause, for example
   * two keys for the same provider account. Default: the Connection name.
   */
  bucket?: string
  /** Space request starts evenly. `{ limit: 5, per: "1s" }` starts one request every 200 ms. */
  rate?: { interval: Duration } | { limit: number, per: Duration }
  /** Retry failed requests. Omit to send each request once. */
  retry?: {
    /** Attempts in total, including the first. Default: `3`. */
    attempts?: number
    /** Methods retried after a network error or a 5xx response. Default: `["GET", "HEAD", "OPTIONS"]`. */
    methods?: readonly string[]
    /** First backoff after a network error or a 5xx response. It doubles per attempt. Default: `"250ms"`. */
    delay?: Duration
    /**
     * A 429 is retried for every method after `Retry-After`, and pauses every request in the
     * bucket until then. `minDelay` sets the shortest pause, for providers that require one.
     */
    on429?: { minDelay?: Duration }
  }
  /** Abort each attempt after this time, also while the caller reads the body. */
  timeout?: Duration
}

interface ConnectionProviderOptions<TApis extends object> {
  readonly issuer?: string
  readonly id: string
  readonly revocationEndpoint?: string
  readonly clientSecret?: ConnectionValue
  readonly identityScopes?: readonly string[]
  readonly authorizationParams?: Readonly<Record<string, string>>
  readonly apis?: { readonly [TApi in keyof TApis]: ConnectionApiCatalog }
  readonly requests?: ConnectionRequestPolicy
  account?: (token: ConnectionTokenResponse) => ConnectionAccount | undefined
  readonly "~apis"?: TApis
}

interface ConnectionProviderClient {
  readonly authorizationEndpoint: string
  readonly tokenEndpoint: string
  readonly clientId: ConnectionValue
  readonly mcp?: string
  readonly clientName?: never
}

interface ConnectionProviderDiscovery {
  readonly authorizationEndpoint?: string
  readonly tokenEndpoint?: string
  readonly clientId?: ConnectionValue
  readonly mcp: string
  readonly clientName?: string
}

/** An OAuth 2.0 provider with authorization code, PKCE, and refresh token support. */
export type ConnectionProvider<TApis extends object = object> = ConnectionProviderOptions<TApis> & (ConnectionProviderClient | ConnectionProviderDiscovery)

type MethodId<TMethods> = keyof TMethods & string
type Prefixes<TId extends string> = TId extends `${infer THead}.${infer TRest}`
  ? `${THead}.*` | `${THead}.${Prefixes<TRest>}`
  : never

/** A method id, a subtree such as `users.messages.*`, or `*`. */
export type ConnectionMethodPattern<TMethods> = "*" | MethodId<TMethods> | Prefixes<MethodId<TMethods>>

/** Methods to expose for each provider API. */
export type ConnectionApiSelection<TApis> = {
  readonly [TApi in keyof TApis]?: readonly ConnectionMethodPattern<TApis[TApi]>[]
}

/** An action id such as `gmail.users.messages.modify`, a subtree such as `gmail.users.labels.*`, or `fetch`. */
export type ConnectionActionPattern<TApis> =
  | { [TApi in keyof TApis & string]: `${TApi}.${ConnectionMethodPattern<TApis[TApi]>}` }[keyof TApis & string]
  | "fetch"

/**
 * What one actor may do with a Connection.
 *
 * GET methods are reads. Other methods are writes.
 */
export interface ConnectionAccessRule<TPattern extends string = string> {
  read?: boolean
  /** MCP tool names and permissions. For approval, supply the current tool schema fingerprint. */
  mcpTools?: Readonly<Record<string, "allow" | { approve: string }>>
  /**
   * Allowed writes. `true` allows every write that is not high risk. `"approve"` allows the same writes after
   * approval. `false`, the default, denies every write.
   */
  write?: readonly TPattern[] | boolean | "approve"
  /** Require approval for each allowed write. Defaults to `true` for `agent:` actors. */
  approve?: boolean
}

/**
 * A named access rule. `"mcp"` lets the actor use the provider's `mcp` endpoint with every method
 * and without approvals, because MCP sends every protocol message as a POST and cannot wait for an
 * approval. Every other request, including typed API methods, is denied. The provider must declare `mcp`.
 */
export type ConnectionAccessPreset = "mcp"

/** A key, a sealed Server Env secret, or nothing. */
export type ConnectionApiKeyFallback = () =>
  | string
  | { unseal: () => string }
  | undefined
  | Promise<string | { unseal: () => string } | undefined>

/** Result of an API key `verify` check. `false` rejects the key. `account` labels the Connection in inspection. */
export type ConnectionApiKeyVerification = boolean | { account?: ConnectionAccount }

export interface ConnectionApiKeyVerifyContext {
  /** The runtime fetch. Send the key only to the provider. */
  fetch: typeof fetch
  /** Aborts the check after 30 seconds. */
  signal: AbortSignal
}

/** A provider whose credential is a static API key. An admin sets the key at runtime. */
export interface ConnectionApiKeyProvider<TApis extends object = object> {
  readonly kind: "api-key"
  readonly id: string
  /** Lowercase request header that carries the key. */
  readonly header: string
  /** Text before the key in the header value, for example `Bearer`. Omit to send the bare key. */
  readonly scheme?: string
  /** Origins that `fetch` may send the key to. API catalog root URLs and the `mcp` endpoint are also allowed. */
  readonly origins: readonly string[]
  readonly apis: { readonly [TApi in keyof TApis]: ConnectionApiCatalog }
  /** The provider's MCP endpoint. The key is also sent there. */
  readonly mcp?: string
  /** Pacing, retries, and a timeout for provider requests. */
  readonly requests?: ConnectionRequestPolicy
  /** The key to use while no key was ever stored, or while the store cannot open. A revoked key does not fall back. */
  fallback?: ConnectionApiKeyFallback
  /** Check a new key before ViteHub stores it. */
  verify?: (key: string, context: ConnectionApiKeyVerifyContext) => Promise<ConnectionApiKeyVerification>
  /** Type-only method map. It has no runtime value. */
  readonly "~apis"?: TApis
}

/** A Bluesky account that signs in with an app password. `bluesky()` from `@vite-hub/connections/bluesky` creates it. */
export interface ConnectionBlueskyProvider<TApis extends object = object> {
  readonly kind: "bluesky"
  readonly id: "bluesky"
  /** The account handle that ViteHub signs in with. `set-key` rejects a session with another handle. */
  readonly handle: ConnectionValue
  /** The PDS or entryway origin. The app password and session tokens go only here. */
  readonly service: string
  readonly apis: { readonly [TApi in keyof TApis]: ConnectionApiCatalog }
  readonly requests?: ConnectionRequestPolicy
  readonly mcp?: never
  /** Type-only method map. It has no runtime value. */
  readonly "~apis"?: TApis
}

/** A cloud identity that the host signs requests with. `aws()`, `azure()`, and `googleCloud()` create it. */
export interface ConnectionFederatedProvider<TApis extends object = object> {
  readonly kind: "federated"
  readonly id: "aws" | "azure" | "google-cloud"
  /** Origins that receive signed requests. API catalog root URLs are also allowed. */
  readonly origins: readonly string[]
  readonly apis: { readonly [TApi in keyof TApis]: ConnectionApiCatalog }
  readonly requests?: ConnectionRequestPolicy
  readonly mcp?: never
  /** The identity that inspection shows: a Worker binding, a role, a service account, or an app registration. An approval belongs to it. */
  readonly identity: string
  /** Additional credential settings that must match when a write is approved. */
  readonly approvalContext?: string
  /** Where to stop the access. ViteHub holds no grant, so a revoke is refused with this text. */
  readonly revokeAt: string
  /** Read the credential for one attempt, and return the function that signs and sends it. */
  readonly connect: (request: typeof fetch) => Promise<(url: string, init: RequestInit) => Promise<Response>>
  /** Type-only method map. It has no runtime value. */
  readonly "~apis"?: TApis
}

interface ConnectionDefinitionRules<TApis extends object, TSelection extends ConnectionApiSelection<TApis>> {
  docs?: string
  api?: TSelection
  access?: Readonly<Record<string, ConnectionAccessRule<ConnectionActionPattern<TApis>> | ConnectionAccessPreset>>
}

/** A Connection that an account owner grants through OAuth 2.0. */
export interface ConnectionOAuthDefinition<
  TApis extends object = object,
  TSelection extends ConnectionApiSelection<TApis> = ConnectionApiSelection<TApis>,
> extends ConnectionDefinitionRules<TApis, TSelection> {
  provider: ConnectionProvider<TApis>
  /** Provider scopes to request. Inspection reports declared scopes that the grant lacks. */
  scopes: readonly string[]
}

/** A Connection whose credential is a static API key. API keys have no scopes. */
export interface ConnectionApiKeyDefinition<
  TApis extends object = object,
  TSelection extends ConnectionApiSelection<TApis> = ConnectionApiSelection<TApis>,
> extends ConnectionDefinitionRules<TApis, TSelection> {
  provider: ConnectionApiKeyProvider<TApis>
  scopes?: undefined
}

/** A Bluesky Connection. An admin sets the app password with `vitehub connections set-key`. */
export interface ConnectionBlueskyDefinition<
  TApis extends object = object,
  TSelection extends ConnectionApiSelection<TApis> = ConnectionApiSelection<TApis>,
> extends ConnectionDefinitionRules<TApis, TSelection> {
  provider: ConnectionBlueskyProvider<TApis>
  scopes?: undefined
}

/** A Connection that the host signs in. It has no stored credential, no grant, and no scopes to declare. */
export interface ConnectionFederatedDefinition<
  TApis extends object = object,
  TSelection extends ConnectionApiSelection<TApis> = ConnectionApiSelection<TApis>,
> extends ConnectionDefinitionRules<TApis, TSelection> {
  provider: ConnectionFederatedProvider<TApis>
  scopes?: undefined
}

/** A ChatGPT plan grant. Its credentials are used only by the Agent runtime. */
export interface ConnectionChatGPTProvider {
  readonly kind: "chatgpt"
  readonly id: "chatgpt"
  readonly appName: string
  readonly appVersion: string
  readonly api: string
  readonly apis?: never
  readonly mcp?: never
  readonly requests?: never
}

export interface ConnectionChatGPTDefinition {
  provider: ConnectionChatGPTProvider
  /** Name each Agent that can use the plan with `{ read: true }`. */
  access: Readonly<Record<string, { read?: boolean }>>
  api?: never
  scopes?: never
  /**
   * Markdown for the person who connects it: what to set up first, which account to choose, what to
   * approve. The Console shows it on the Connection, and `inspect()` returns it. Without it, a
   * `<name>.md` next to the definition file is used.
   */
  docs?: string
}

export type ConnectionDefinition<
  TApis extends object = object,
  TSelection extends ConnectionApiSelection<TApis> = ConnectionApiSelection<TApis>,
> = ConnectionOAuthDefinition<TApis, TSelection> | ConnectionApiKeyDefinition<TApis, TSelection> | ConnectionBlueskyDefinition<TApis, TSelection> | ConnectionFederatedDefinition<TApis, TSelection> | ConnectionChatGPTDefinition

/**
 * One definition for several Connections of the same kind, such as one per tenant. Each instance is a
 * Connection named `<name>:<instance>`, for example `portal:acme` from `server/connections/portal.ts`.
 */
export interface ConnectionInstancesDefinition<
  TInstance extends string = string,
  TDefinition extends ConnectionDefinition = ConnectionDefinition,
> {
  /** Instance keys: 1 to 128 letters, digits, `.`, `_`, and `-`, without duplicates. */
  readonly instances: readonly TInstance[]
  /** The Connection Definition of one instance. It runs once per process, when the instance is first used. */
  definition(instance: TInstance): TDefinition
  readonly api?: never
  readonly access?: never
}

/** Fetch options supported by Connections. Bodies are persisted for approval replay. */
export type ConnectionFetchInit = Pick<RequestInit, "headers" | "method" | "redirect" | "signal"> & { body?: string }

export type ConnectionDefinitionRegistry = Record<string, () => Promise<unknown>>

/** Loads the ViteHub Database that the default store uses. */
export type ConnectionsDatabaseLoader = () => Promise<EnvStoreDatabase>

/**
 * How long the database keeps Connection activity. Connections log the start and outcome of each
 * provider request. Each limit is a positive integer. Each prune deletes at most 500 events.
 */
export interface ConnectionActivityRetention {
  /** Delete events older than this time. Default: `"14d"`. */
  maxAge?: Duration
  /**
   * Target number of newest events to keep. Defaults to 10,000.
   * About 1 in `min(ceil(maxRecords / 100), 125)` completions checks the count.
   * The count can exceed the target between checks or while a backlog clears.
   */
  maxRecords?: number
}

export interface DiscoveredConnectionDefinition {
  handler: string
  name: string
  source: "server-connections" | "vite-suffix"
}

export interface ConnectionCallOptions {
  signal?: AbortSignal
}

type Match<TId extends string, TPattern> = TPattern extends "*"
  ? true
  : TPattern extends `${infer TPrefix}.*`
    ? TId extends `${TPrefix}.${string}` ? true : false
    : TId extends TPattern ? true : false

type SelectedMethods<TMethods, TPatterns> = {
  [TId in MethodId<TMethods> as true extends Match<TId, TPatterns> ? TId : never]: TMethods[TId]
}

type MethodInput<TSignature> = TSignature extends { body: infer TBody, params: infer TParams }
  ? TParams & ([TBody] extends [never] ? unknown : { requestBody?: TBody })
  : never

type MethodResponse<TSignature> = TSignature extends { response: infer TResponse } ? TResponse : never
type MethodDryRunResult<TSignature, TDryRun extends boolean> = TSignature extends { method: infer TMethod }
  ? TMethod extends ConnectionReadMethod ? never : true extends TDryRun ? undefined : never
  : true extends TDryRun ? undefined : never

/** A typed provider method. In dry run, a skipped write resolves to `undefined`. */
export type ConnectionMethod<TSignature, TDryRun extends boolean = false> = object extends MethodInput<TSignature>
  ? (input?: MethodInput<TSignature>, options?: ConnectionCallOptions) => Promise<Result<MethodResponse<TSignature> | MethodDryRunResult<TSignature, TDryRun>, ConnectionsErrorCode>>
  : (input: MethodInput<TSignature>, options?: ConnectionCallOptions) => Promise<Result<MethodResponse<TSignature> | MethodDryRunResult<TSignature, TDryRun>, ConnectionsErrorCode>>

type Head<TId extends string> = TId extends `${infer THead}.${string}` ? THead : TId

/** Nested client built from dotted method ids, for example `gmail.users.labels.list()`. */
export type ConnectionClientTree<TMethods, TDryRun extends boolean = false> = {
  readonly [THead in Head<MethodId<TMethods>>]: (THead extends keyof TMethods ? ConnectionMethod<TMethods[THead], TDryRun> : unknown)
    & ConnectionClientTree<{ [TId in MethodId<TMethods> as TId extends `${THead}.${infer TRest}` ? TRest : never]: TMethods[TId] }, TDryRun>
}

type SelectionPatterns<TSelection, TApi> = TSelection extends { readonly [TKey in TApi & PropertyKey]?: readonly (infer TPattern)[] } ? TPattern : never

export type ConnectionClient<TApis extends object = object, TSelection = ConnectionApiSelection<TApis>, TDryRun extends boolean = false> = {
  readonly name: string
  /**
   * Call a provider URL with the Connection token. GET is a read. Other methods are
   * writes, and an access rule must name `fetch` to allow them.
   * Returns `[error, response]`. A provider error status is in `response.status`, not in `error`.
   */
  fetch: (input: string | URL, init?: ConnectionFetchInit) => Promise<Result<Response, ConnectionsErrorCode>>
  /**
   * Returns `[error, status]`. The status is for example "connected". An unknown name, or a store without its key or
   * database, is "disconnected". Other failures, such as a database that cannot open, reject.
   */
  status: () => Promise<Result<ConnectionStatus, ConnectionsErrorCode>>
} & {
  readonly [TApi in keyof TApis & keyof TSelection]: ConnectionClientTree<SelectedMethods<TApis[TApi], SelectionPatterns<TSelection, TApi>>, TDryRun>
}

/** A write that dry run skipped. The fields match the Channel dry-run record. */
export interface ConnectionEffect {
  kind: string
  payload: {
    connection: string
    input?: unknown
    method: string
    url: string
  }
  read: false
  skipped: "dry-run"
}

export interface UseConnectionOptions {
  /** The Env access context of the calling Agent. The ViteHub Agent runtime creates it. An `agent:` actor comes only from it. */
  access?: EnvAccessContext
  /** Actor for policy and activity, for example `schedule:gmail`. Defaults to `server`. `agent:` actors need `access`. */
  actor?: string
  /** Skip provider calls for writes and report each skipped write to `onEffect`. */
  dryRun?: boolean
  /** Reject approval-gated calls without storing a replay request when the caller needs the response immediately. */
  rejectApprovals?: boolean
  invocationId?: string
  onEffect?: (effect: ConnectionEffect) => void
  traceId?: string
}

export type ConnectionStatus = "connected" | "disconnected" | "reauth_required" | "revoked"

export interface ConnectionActionInfo {
  highRisk: boolean
  id: string
  method: string
  write: boolean
}

export interface ConnectionInspection {
  account?: ConnectionAccount
  expiresAt?: Date
  chatgpt?: {
    clientId?: string
    hostId: string
    plan: "enabled" | "disabled"
  }
  actions: ConnectionActionInfo[]
  connectedAt?: Date
  /**
   * ChatGPT uses loopback OAuth; ordinary OAuth providers also support website callbacks. `"federated"` means that
   * the host signs the requests: there is nothing to connect, and `account.id` names the identity.
   */
  credential: "api-key" | "app-password" | "federated" | "oauth2" | "chatgpt"
  /** The provider's MCP endpoint, when it declares one. */
  mcp?: string
  /** Markdown for the person who connects it, from the definition's `docs` or a `<name>.md` next to it. */
  docs?: string
  /** Where the key of a connected API key Connection comes from: a key that an admin set, or the provider `fallback`. */
  keySource?: "fallback" | "stored"
  /** Why the provider `fallback` gave no key, such as `CONNECTIONS_INVALID_PROVIDER`, when it threw during inspection. The Connection is then disconnected. */
  keyError?: string
  name: string
  provider: string
  refreshedAt?: Date
  scopes: {
    declared: string[]
    granted: string[]
    missing: string[]
  }
  status: ConnectionStatus
}

export interface ConnectionCallback {
  /**
   * The manager that started the flow with `authorize()`, such as `user:<id>`. Leave it out only for a flow that the
   * Console started with `via: "console"`: the signed Console call checked the manager, so the callback completes it as
   * that manager.
   */
  actor?: string
  code?: string
  error?: string
  clientId?: string
  state: string
}

export type ConnectionApprovalStatus = "approved" | "denied" | "executed" | "failed" | "pending"

export interface ConnectionApproval {
  action: string
  actor: string
  createdAt: Date
  decidedAt?: Date
  decidedBy?: string
  error?: string
  id: string
  input: unknown
  invocationId?: string
  name: string
  status: ConnectionApprovalStatus
  traceId?: string
}

/** A bounded approval page. Pass `nextCursor` as `before` to read older approvals. */
export interface ConnectionApprovalPage {
  approvals: ConnectionApproval[]
  nextCursor?: string
}

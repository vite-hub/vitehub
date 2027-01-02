import { connectionEnvAccess } from "@vite-hub/env/internal/connections"
import { isLocalHostname, isLoopbackHostname } from "@vite-hub/internal/loopback"
import { errorCode, logFailure } from "@vite-hub/internal/runtime/request-log"
import { readBody } from "@vite-hub/runtime/body"
import { publicFetch } from "@vite-hub/runtime/fetch"
import * as v from "valibot"

import { isChatGPTProvider } from "./chatgpt.ts"
import { chatgptDynamicClientId, chatgptIssuer, chatgptResource, chatgptScopes } from "./internal/chatgpt-constants.ts"
import { assertChatGPTCallback, chatgptCallbackClient, chatgptRevocationEndpoint, chatgptTerminalRefreshErrors } from "./internal/chatgpt-flow.ts"
import { chatgptTransferSchema, registerChatGPTTransfers } from "./internal/chatgpt-transfer.ts"
import type { ChatGPTTransfer } from "./internal/chatgpt-transfer.ts"
import { registerChatGPTCredentialUse } from "./internal/agent-credential.ts"
import type { UseChatGPTCredential } from "./internal/agent-credential.ts"
import { createRequestScheduler } from "./requests.ts"
import { providerAccount } from "./account.ts"
import { createConnectionTransport, isMcpEndpoint, isMcpRead, legacyToolMatcher, mcpToolName } from "./transport.ts"
import type { StartProviderAttempt } from "./transport.ts"
import { isApiKeyProvider } from "./api-key.ts"
import { isBlueskyProvider } from "./bluesky.ts"
import { federatedGrant, federatedRefusal, isFederatedProvider } from "./federated.ts"
import { blueskySessionEnded, blueskyTokenResponse, createBlueskySession, credentialExpired, refreshBlueskySession } from "./internal/bluesky-session.ts"
import { belongsTo, canInheritGrant, connectionAddress, grantAddress, matchesPendingClient, requireAddress, sameGrant, sameServer, signInToken, signInVerifier, startedAt, startedWith } from "./internal/address.ts"
import { forgetAll } from "./internal/forget-all.ts"
import { isConnectionError, isEnvBridgeError } from "./errors.ts"
import { connectionsErrorDiagnostics } from "./error-diagnostics.ts"
import { isConnectionDefinition, isConnectionInstances } from "./definition.ts"
import { codeChallenge, randomToken } from "./internal/oauth-crypto.ts"
import { FORGOTTEN, isForgotten, wasForgotten } from "./internal/forgotten.ts"
import { hasCustomSecretsRead, lookupConnectedUse, registerRuntimeApprovalSummaries } from "./internal/store-fast-path.ts"
import { authorizationServerFor, clientRegistrations, storedServerKey } from "./internal/oauth-discovery.ts"
import type { AuthorizationServer } from "./internal/oauth-discovery.ts"
import {
  apiKeyVerificationSchema,
  approvalInputSchema,
  isConnectionModule,
  isDiscovered,
  keepsRefreshToken,
  leaseBackoffMs,
  normalizeFetchMethod,
  parseToken,
  providerMessage,
  readResponse,
  rejectsCredential,
  requireRefreshGrant,
  releaseOwnedLease,
  resolveValue,
  sealedValueSchema,
  storedTokenSchema,
  tokenKey,
  tokenResponseSchema,
  toStoredToken,
  usesKey,
  verifyMutationRevision,
} from "./internal/runtime-helpers.ts"
import type { ConnectionModule, OAuthClient, StoredToken } from "./internal/runtime-helpers.ts"
import { CONNECTION_NAME_MAX_LENGTH, isConnectionReadMethod, TOOL_APPROVAL_TTL_MS } from "./types.ts"
import { approvalTool, callerActor, callerInheritedActors, checkToolDeadline, decide, decisionActor, envActor, mcpAccess } from "./policy.ts"
import { connectionActions, prepareConnectionMethod } from "./catalog.ts"
import { checkResponse, dispatch, type DispatchContext, type ProviderRequest, type SendInit } from "./internal/provider-request.ts"
import { liveMcpHeaders } from "./internal/mcp-session.ts"

import type { EnvAccessContext, EnvActivity } from "@vite-hub/env/bridge"
import type { EnvStoreRotation } from "@vite-hub/env/database"
import type { ConnectionState, ConnectionStore } from "./store.ts"
import type {
  ConnectionAccount,
  ConnectionApproval,
  ConnectionApprovalPage,
  ConnectionApprovalStatus,
  ConnectionCallback,
  ConnectionDefinition,
  ConnectionFederatedProvider,
  ConnectionFetchInit,
  ConnectionInspection,
  ConnectionInstancesDefinition,
  ConnectionProvider,
  ConnectionStatus,
  ConnectionTokenResponse,
  UseConnectionOptions,
} from "./types.ts"

export type { ConnectionCallback } from "./types.ts"

const REFRESH_WINDOW_MS = 60_000
const REFRESH_LEASE_MS = 60_000
const REFRESH_WAIT_MS = 30_000
const AUTHORIZATION_TTL_MS = 10 * 60_000
const APPROVAL_EXECUTION_TTL_MS = 5 * 60_000
const API_KEY_PATTERN = /^[\x21-\x7e]{1,8192}$/
const FALLBACK_GRANT = "fallback"

export interface ConnectionsRuntimeOptions {
  /**
   * Connection definitions by name, or loaders that import them. A keyed definition with `instances`
   * defines one Connection per instance, named `<name>:<instance>`.
   */
  definitions: Readonly<Record<string, ConnectionDefinition | ConnectionInstancesDefinition | (() => Promise<unknown>)>>
  store: ConnectionStore | (() => ConnectionStore | Promise<ConnectionStore>)
  /**
   * Markdown by definition name, or loaders that read it, from the `<name>.md` next to each definition file.
   * A definition's own `docs` wins.
   */
  docs?: Readonly<Record<string, string | (() => Promise<string>)>>
  fetch?: typeof fetch
  now?: () => number
  /** Host adapter override. By default one durable Connections store is one host. */
  chatgptHostId?: () => Promise<string>
}

interface CallContext extends DispatchContext {
  actor: string
  approvedGrantId?: string
  definition: ConnectionDefinition
  inherited?: readonly string[]
  name: string
  options: UseConnectionOptions
}

type ApprovalInput =
  | { input: unknown, kind: "method" }
  | { body?: string, headers?: Record<string, string>, kind: "fetch", method: string, redirect?: RequestInit["redirect"], url: string }

/** An untyped client. `useConnection()` wraps it in the typed client tree. */
export interface ConnectionRuntimeClient {
  call: (action: string, input?: unknown, options?: { signal?: AbortSignal }) => Promise<unknown>
  fetch: (input: string | URL, init?: ConnectionFetchInit) => Promise<Response>
}

/**
 * The Connections runtime. Every method that decides something (`approve`, `deny`, `authorize`,
 * `complete`, `forget`, `forgetAll`, `revoke`, `setKey`) requires `actor`, such as `user:<id>`, and records it. There is no default actor.
 */
export interface ConnectionsRuntime {
  activity: (input: { before?: string, name: string }) => Promise<readonly EnvActivity[]>
  approvals: (input?: { before?: string, name?: string, status?: ConnectionApprovalStatus }) => Promise<ConnectionApprovalPage>
  /** Approve a pending write and run it under the actor that requested it. */
  approve: (input: { actor: string, id: string }) => Promise<{ approval: ConnectionApproval, result?: unknown }>
  /**
   * Start an OAuth flow with PKCE and return the provider URL. The `state` and its PKCE verifier work one time, until
   * `expiresAt`. `via: "console"` marks a flow that a signed Console call started: its callback needs no app session.
   */
  authorize: (input: { actor: string, name: string, redirectUri: string, via?: "console" }) => Promise<{ expiresAt: string, state: string, url: string }>
  client: (name: string, options: UseConnectionOptions) => ConnectionRuntimeClient
  /**
   * Exchange the authorization code and store the token. `state` is single-use. `actor` must be the
   * actor that started the flow with `authorize()`.
   */
  complete: (input: ConnectionCallback) => Promise<ConnectionInspection>
  definition: (name: string) => Promise<ConnectionDefinition>
  deny: (input: { actor: string, id: string }) => Promise<ConnectionApproval>
  /** Remove local credentials and pending requests. Only a confirmed provider revocation returns true. */
  forget: (input: { actor: string, name: string }) => Promise<{ confirmed: boolean }>
  /** Remove everything stored for this owner when their account ends. Rejects if cleanup is incomplete. */
  forgetAll: (input: { actor: string }) => Promise<Array<{ confirmed: boolean, name: string }>>
  inspect: (name: string) => Promise<ConnectionInspection>
  list: () => Promise<ConnectionInspection[]>
  /** Count pending approvals for every configured Connection without loading call inputs. */
  pendingCounts: () => Promise<Record<string, number>>
  pendingSignIn: (input: { actor: string, name: string, redirectUri: string }) => Promise<{ expiresAt: string, state: string, url: string } | undefined>
  revoke: (input: { actor: string, name: string }) => Promise<ConnectionInspection>
  /**
   * Re-encrypt every stored token with the current key, the first of `VITEHUB_CONNECTIONS_KEYS`. Run it after you add
   * a new current key, then remove the previous key. A token that a refresh replaces during the rotation keeps the
   * refresh.
   */
  rotateKey: () => Promise<EnvStoreRotation>
  /** Store the key of an API key Connection. The provider `verify` check runs first. */
  setKey: (input: { actor: string, key: string, name: string }) => Promise<ConnectionInspection>
  /** Lightweight connection status and connect timestamp without loading docs or building action catalogs. */
  status: (name: string) => Promise<{ connectedAt?: Date, status: ConnectionStatus }>
}

const CONSOLE_STATE_PREFIX = "console_"

/** Whether a `state` belongs to a flow that a signed Console call started with `authorize({ via: "console" })`. */
export function isConsoleState(state: string): boolean {
  return state.startsWith(CONSOLE_STATE_PREFIX)
}

/** Create the Connections runtime. Applications normally use `useConnection()` instead. */
export function createConnectionsRuntime(options: ConnectionsRuntimeOptions): ConnectionsRuntime {
  const fetchProvider: typeof fetch = options.fetch ?? ((input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    return url.protocol === "http:" && isLocalHostname(url.hostname) ? fetch(input, init) : publicFetch(input, init)
  })
  const request = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    if (init?.redirect !== "error") return await fetchProvider(input, init)
    const response = await fetchProvider(input, { ...init, redirect: "manual" })
    if (response.type === "opaqueredirect" || [301, 302, 303, 307, 308].includes(response.status)) throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ problem: "redirect", status: response.status })
    return response
  }
  const scheduler = createRequestScheduler()
  const hostId = options.chatgptHostId ?? (async () => (await import("./internal/chatgpt-host.ts")).chatgptHostId((await getStore()).secrets))
  const now = options.now ?? Date.now
  const isoNow = (offsetMs = 0) => new Date(now() + offsetMs).toISOString()
  const blueskyContext = { now, request }
  const refreshing = new Map<string, { expiresAt: number, promise: Promise<StoredToken> }>()
  const tokenMutations = new Map<string, Promise<void>>()
  async function withTokenMutation<T>(name: string, run: () => Promise<T>): Promise<T> {
    const previous = tokenMutations.get(name)
    let release!: () => void
    const current = new Promise<void>(resolve => { release = resolve })
    tokenMutations.set(name, current)
    if (previous) await previous
    try {
      return await run()
    }
    finally {
      release()
      if (tokenMutations.get(name) === current) tokenMutations.delete(name)
    }
  }
  let store: Promise<ConnectionStore> | undefined
  const definitions = new Map<string, Promise<ConnectionModule | undefined>>()
  const instanceDefinitions = new Map<string, ConnectionDefinition>()

  const getStore = () => (store ??= Promise.resolve().then(() => typeof options.store === "function" ? options.store() : options.store).catch((error: unknown) => {
    store = undefined
    throw error
  }))

  async function loadDefinition(name: string, fresh = false): Promise<ConnectionModule | undefined> {
    const entry = Object.hasOwn(options.definitions, name) ? options.definitions[name] : undefined
    if (!entry) return undefined
    if (isConnectionModule(entry)) return entry
    if (typeof entry !== "function") return undefined
    let loaded = fresh ? undefined : definitions.get(name)
    if (!loaded) {
      loaded = entry().then((module) => {
        if (isConnectionModule(module)) return module
        const parsedModule = v.safeParse(v.object({ default: v.unknown() }), module)
        return parsedModule.success && isConnectionModule(parsedModule.output.default) ? parsedModule.output.default : undefined
      }).then((result) => {
        if (!result) definitions.delete(name)
        return result
      }, (error: unknown) => {
        definitions.delete(name)
        throw error
      })
      definitions.set(name, loaded)
    }
    return await loaded
  }

  async function definition(name: string, fresh = false): Promise<ConnectionDefinition> {
    if (name !== name.trim()) {
      throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_NAME({ problem: "whitespace" })
    }
    if (name.length > CONNECTION_NAME_MAX_LENGTH) {
      throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_NAME({ problem: "length" })
    }
    const loaded = await loadDefinition(name, fresh)
    if (loaded && isConnectionInstances(loaded)) {
      throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_REQUEST({ connection: name, instances: loaded.instances, problem: "instances" })
    }
    if (loaded) return loaded
    const separator = name.lastIndexOf(":")
    const group = separator > 0 ? await loadDefinition(name.slice(0, separator), fresh) : undefined
    const instance = name.slice(separator + 1)
    if (!group || !isConnectionInstances(group) || !group.instances.includes(instance)) throw connectionsErrorDiagnostics.CONNECTIONS_NOT_FOUND({ connection: name })
    let resolved = fresh ? undefined : instanceDefinitions.get(name)
    if (!resolved) {
      const candidate: unknown = group.definition(instance)
      if (!isConnectionDefinition(candidate)) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_DEFINITION({ connection: name, problem: "instance" })
      resolved = candidate
      if (!fresh) instanceDefinitions.set(name, resolved)
    }
    return resolved
  }

  async function currentDefinition(name: string) {
    instanceDefinitions.delete(name)
    return await definition(name, true)
  }

  async function connectionNames(): Promise<string[]> {
    const names: string[] = []
    for (const name of Object.keys(options.definitions).sort()) {
      let loaded: ConnectionModule | undefined
      try {
        loaded = await loadDefinition(name)
      }
      catch (error) {
        logFailure({ field: "connections", fields: { op: "list", connection: name }, message: "Connections could not load a Connection Definition", error }, () => {
          console.warn(`[vitehub] Connections could not load the Connection Definition "${name}". It is left out of the list.`, error)
        })
        continue
      }
      if (loaded && isConnectionInstances(loaded)) names.push(...loaded.instances.map(instance => `${name}:${instance}`))
      else names.push(name)
    }
    return names
  }

  function envContext(store: ConnectionStore, name: string, permission: "activity" | "replace" | "use", actor: string, options: UseConnectionOptions = {}): EnvAccessContext {
    return connectionEnvAccess(store.bridge, {
      actor: envActor(actor),
      name,
      permission,
      traceId: options.traceId,
      invocationId: options.invocationId,
    })
  }

  async function recordActivity(name: string, actor: string, action: string, options: UseConnectionOptions, outcome: "denied" | "succeeded" = "denied"): Promise<void> {
    const event: EnvActivity = {
      action: "use",
      actor: envActor(actor),
      id: crypto.randomUUID(),
      key: tokenKey(name),
      operation: action,
      operationId: crypto.randomUUID(),
      outcome,
      timestamp: isoNow(),
      traceId: options.traceId,
      invocationId: options.invocationId,
    }
    await (await getStore()).access.append(event)
  }

  const registrations = clientRegistrations({ now, request, getStore })

  async function oauthEndpoints(provider: ConnectionProvider, name: string, discover: boolean): Promise<{ authorizationEndpoint: string, revocationEndpoint?: string, server?: AuthorizationServer, tokenEndpoint: string }> {
    const server = provider.mcp && (discover || !provider.authorizationEndpoint || !provider.tokenEndpoint) ? await authorizationServerFor(provider.mcp, request, name, await getStore(), provider.issuer) : undefined
    const revocationEndpoint = provider.revocationEndpoint ?? server?.revocationEndpoint
    return {
      // SAFETY: the definition check requires both endpoints, or an `mcp` endpoint whose metadata lists them.
      authorizationEndpoint: (provider.authorizationEndpoint ?? server?.authorizationEndpoint)!,
      tokenEndpoint: (provider.tokenEndpoint ?? server?.tokenEndpoint)!,
      ...(revocationEndpoint ? { revocationEndpoint } : {}),
      ...(server ? { server } : {}),
    }
  }

  async function oauthClient(definition: ConnectionDefinition, name: string, input: { chatgptClientId?: string, pending?: { id: string, key: string }, redirectUri?: string, token?: StoredToken } = {}): Promise<OAuthClient> {
    const provider = definition.provider
    if (isChatGPTProvider(provider)) return {
      id: "chatgpt", chatgpt: true, clientId: input.chatgptClientId ?? chatgptDynamicClientId,
      authorizationEndpoint: `${chatgptIssuer}/api/accounts/authorize`,
      tokenEndpoint: `${chatgptIssuer}/api/accounts/oauth/token`,
      identityScopes: chatgptScopes,
    }
    if (isFederatedProvider(provider)) throw federatedRefusal(name, provider)
    if (isApiKeyProvider(provider) || isBlueskyProvider(provider)) throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONNECTED({ apiKey: true, connection: name })
    const clientId = await resolveValue(provider.clientId)
    if (!clientId && !provider.mcp) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_DEFINITION({ problem: "client-id", provider: provider.id })
    const endpoints = await oauthEndpoints(provider, name, !clientId)
    const declaredParams = Object.hasOwn(provider, "authorizationParams") ? provider.authorizationParams : undefined
    const resource = endpoints.server ? declaredParams?.resource ?? endpoints.server.resource : undefined
    const authorizationParams = resource ? { ...declaredParams, resource } : declaredParams
    const base = {
      ...(provider.account ? { account: provider.account } : {}),
      issuer: endpoints.server?.issuer,
      authorizationEndpoint: endpoints.authorizationEndpoint,
      ...(authorizationParams ? { authorizationParams } : {}),
      id: provider.id,
      ...(provider.identityScopes ? { identityScopes: provider.identityScopes } : {}),
      ...(resource ? { resource } : {}),
      ...(endpoints.revocationEndpoint ? { revocationEndpoint: endpoints.revocationEndpoint } : {}),
      tokenEndpoint: endpoints.tokenEndpoint,
    }
    if (clientId) {
      const clientSecret = await resolveValue(provider.clientSecret)
      return { ...base, clientId, ...(clientSecret ? { clientSecret } : {}) }
    }
    if (input.pending) {
      const current = await registrations.stored(input.pending.key)
      const secret = current?.clientId === input.pending.id ? current.clientSecret : undefined
      return { ...base, clientId: input.pending.id, ...(secret ? { clientSecret: secret } : {}), registered: input.pending.key }
    }
    if (input.token) {
      if (!input.token.client) throw connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ connection: name, problem: "rejected" })
      const { id, key, secret } = input.token.client
      return { ...base, clientId: id, ...(secret ? { clientSecret: secret } : {}), registered: key }
    }
    // SAFETY: `oauthEndpoints()` discovers the server when the provider has no client id.
    const server = endpoints.server!
    if (!input.redirectUri) throw connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ connection: name, problem: "rejected" })
    const scopes = [...new Set([...(provider.identityScopes ?? []), ...(definition.scopes ?? [])])]
    const client = await registrations.client(server, { clientName: provider.clientName ?? new URL(input.redirectUri).host, connection: name, redirectUri: input.redirectUri, scopes })
    return { ...base, clientId: client.clientId, ...(client.clientSecret ? { clientSecret: client.clientSecret } : {}), registered: client.key }
  }

  async function tokenRequest(provider: OAuthClient, parameters: Record<string, string>, signal?: AbortSignal, onDispatch?: () => void, onResponse?: () => void, connectionName?: string): Promise<ConnectionTokenResponse> {
    const { clientId, clientSecret } = provider
    const form = new URLSearchParams({ ...parameters, client_id: clientId })
    if (clientSecret) form.set("client_secret", clientSecret)
    if (provider.resource) form.set("resource", provider.resource)
    if (provider.chatgpt) {
      chatgptCallbackClient(clientId)
      form.set("resource", chatgptResource)
    }
    onDispatch?.()
    const response = await request(provider.tokenEndpoint, {
      body: form,
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      method: "POST",
      redirect: "error",
      signal,
    }).catch((error: unknown) => {
      if (provider.chatgpt) throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ problem: "token-request", provider: "chatgpt" })
      throw error
    })
    const body: unknown = await readBody(response, { maxBytes: 1024 * 1024 }).then(text => JSON.parse(text)).catch(() => undefined)
    const parsedError = v.safeParse(v.object({ error: v.string() }), body)
    const error = parsedError.success ? parsedError.output.error : undefined
    if (!response.ok || error) {
      if (!provider.chatgpt || (response.status === 400 || response.status === 401)
        && error !== undefined && (error === "invalid_client" || chatgptTerminalRefreshErrors.has(error))) onResponse?.()
      const forgotten = provider.registered !== undefined && (error === "invalid_client" || error === "unauthorized_client")
      if (forgotten) await registrations.forget(provider.registered!, clientId)
      throw forgotten || error === "invalid_grant" || provider.chatgpt && error !== undefined && chatgptTerminalRefreshErrors.has(error)
        ? connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ connection: connectionName ?? provider.id, problem: "rejected" })
        : connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ message: provider.chatgpt ? error === "invalid_client" ? "invalid_client" : undefined : error, problem: "token-request", provider: provider.id, status: response.status })
    }
    const token = v.safeParse(tokenResponseSchema, body)
    if (!token.success || provider.chatgpt && (
      !token.output.access_token || !token.output.refresh_token || !Number.isFinite(token.output.expires_in)
      || token.output.expires_in! <= 0 || token.output.token_type?.toLowerCase() !== "bearer"
    )) {
      throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ problem: "no-token", provider: provider.id })
    }
    onResponse?.()
    return token.output
  }

  function expiresSoon(token: StoredToken): boolean {
    return token.expiresAt !== undefined && token.expiresAt - now() < (token.chatgpt ? 15 * 60_000 : REFRESH_WINDOW_MS)
      && (token.chatgpt?.earliestRefreshAt === undefined || token.chatgpt.earliestRefreshAt <= now())
  }

  async function setStatus(name: string, patch: Partial<ConnectionState>, revision: string | null, current?: ConnectionState, leaseOwner?: string): Promise<boolean> {
    const connections = await getStore()
    const existing = current ?? await connections.state.get(name)
    const state: ConnectionState = {
      name,
      scopes: [],
      status: "connected",
      ...existing,
      ...patch,
      updatedAt: isoNow(),
    }
    return await connections.state.putForToken(state, revision, leaseOwner)
  }

  async function replaceToken(connections: ConnectionStore, name: string, actor: string, expectedRevision: string | null, value: unknown) {
    return await connections.bridge.replace(envContext(connections, name, "replace", actor), {
      expectedRevision,
      key: tokenKey(name),
      value: JSON.stringify(value),
    })
  }

  async function quarantineOnFailure(connections: ConnectionStore, name: string, repeatable?: { revision: string, owner: string }): Promise<boolean> {
    return await connections.secrets.read(tokenKey(name))
      .then(current => isForgotten(current) || (repeatable !== undefined && current?.revision === repeatable.revision) || setStatus(name, { status: "reauth_required" }, current?.revision ?? null, undefined, repeatable?.owner))
      .catch(() => false)
  }

  async function persistConnectedState(
    connections: ConnectionStore,
    state: Omit<ConnectionState, "status" | "updatedAt">,
    revision: string,
    problem: "authorization" | "key",
  ): Promise<void> {
    if (!await connections.state.putForToken({ ...state, status: "connected", updatedAt: state.connectedAt ?? isoNow() }, revision)) {
      throw connectionsErrorDiagnostics.CONNECTIONS_STATE_CONFLICT({ problem })
    }
  }

  async function requireChatGPT(name: string) {
    const loaded = await currentDefinition(name)
    if (!isChatGPTProvider(loaded.provider)) throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_CLIENT()
    return { loaded, provider: loaded.provider }
  }

  async function requireReconnect(name: string, token: StoredToken): Promise<boolean> {
    const current = await (await getStore()).secrets.read(tokenKey(name))
    if (!current?.revision) return false
    const stored = v.safeParse(storedTokenSchema, JSON.parse(current.value))
    if (!stored.success || stored.output.accessToken !== token.accessToken) return false
    return await setStatus(name, { status: "reauth_required" }, current.revision)
  }

  async function readCurrentToken(name: string): Promise<StoredToken> {
    const current = await (await getStore()).secrets.read(tokenKey(name))
    if (!current) throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONNECTED({ connection: name })
    return parseToken(current.value, name)
  }

  async function refreshToken(
    name: string, definition: ConnectionDefinition, stale: StoredToken, force: boolean, initial?: string,
  ): Promise<StoredToken> {
    const connections = await getStore()
    const key = tokenKey(name)
    const owner = (keepsRefreshToken(definition.provider) ? "repeatable:" : "") + randomToken()
    const deadline = Date.now() + REFRESH_WAIT_MS
    let seeded = initial
    let busyAttempts = 0
    while (true) {
      let latest: StoredToken
      let revision: string
      if (seeded) {
        latest = stale
        revision = seeded
        seeded = undefined
      }
      else {
        await requireConnected(name)
        const stored = await connections.secrets.read(key)
        if (!stored) throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONNECTED({ connection: name })
        if (!stored.revision) throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "revisions" })
        latest = parseToken(stored.value, name)
        revision = stored.revision
      }
      requireRefreshGrant(name, definition, stale, latest)
      await requireAddress(name, definition, latest)
      if (latest.accessToken !== stale.accessToken && !expiresSoon(latest)) return latest
      if (!force && !expiresSoon(latest)) return latest
      if (!latest.refreshToken) {
        if (!await setStatus(name, { status: "reauth_required" }, revision)) return await readCurrentToken(name)
        throw connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ connection: name, problem: "refresh-token" })
      }
      if (!connections.refreshLeases) throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "leases" })
      const lease = await connections.refreshLeases.claim({ expiresAt: now() + REFRESH_LEASE_MS, name, now: now(), owner, revision })
      if (lease === "expired") {
        await setStatus(name, { status: "reauth_required" }, revision)
        throw unresolvedMutation(name)
      }
      if (lease === "busy") {
        const remaining = deadline - Date.now()
        if (remaining <= 0) throw connectionsErrorDiagnostics.CONNECTIONS_UNAVAILABLE({ connection: name })
        await new Promise(resolve => setTimeout(resolve, leaseBackoffMs(busyAttempts++, remaining)))
        continue
      }
      busyAttempts = 0
      let dispatched = false
      let rejected = false
      let releaseLease = true
      try {
        if ((await connections.secrets.inspect(key))?.revision !== revision) continue
        const currentState = await requireConnected(name)
        return await refreshLeasedToken(name, definition, latest, revision, currentState, () => { dispatched = true }, () => { rejected = true })
      }
      catch (error) {
        if (dispatched && !rejected) releaseLease = await quarantineOnFailure(connections, name, keepsRefreshToken(definition.provider) ? { revision, owner } : undefined)
        throw error
      }
      finally {
        if (releaseLease) await releaseOwnedLease(connections.refreshLeases, name, owner)
      }
    }
  }

  async function refreshLeasedToken(
    name: string,
    definition: ConnectionDefinition,
    latest: StoredToken,
    tokenRevision: string,
    currentState: ConnectionState,
    onDispatch: () => void,
    onRejected: () => void,
  ): Promise<StoredToken> {
    const connections = await getStore()
    let address = latest.address
    let response: ConnectionTokenResponse
    let dispatched = false
    let responded = false
    try {
      const markDispatched = () => { dispatched = true; onDispatch() }
      if (isBlueskyProvider(definition.provider)) {
        response = await refreshBlueskySession(blueskyContext, latest, { name, onDispatch: markDispatched, onResponse: () => { responded = true }, signal: AbortSignal.timeout(REFRESH_WAIT_MS) })
      }
      else {
        const client = await oauthClient(definition, name, { chatgptClientId: latest.chatgpt?.clientId, token: latest })
        if (!sameGrant(address, client)) throw connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ connection: name, problem: "address" })
        address ??= grantAddress(definition, client)
        response = await tokenRequest(client, { grant_type: "refresh_token", refresh_token: latest.refreshToken! }, AbortSignal.timeout(REFRESH_WAIT_MS), markDispatched, () => { responded = true }, name)
      }
    }
    catch (error) {
      if (!dispatched || !responded && keepsRefreshToken(definition.provider)) throw error
      if (responded && isConnectionError(error, ["CONNECTIONS_PROVIDER_FAILED"])) {
        onRejected()
        throw error
      }
      if (isChatGPTProvider(definition.provider) && isConnectionError(error, ["CONNECTIONS_NEEDS_RECONNECT"])) {
        const cleared = await replaceToken(connections, name, "connections", tokenRevision, { reauthRequired: true })
        await setStatus(name, { status: "reauth_required" }, cleared.revision, currentState)
      }
      else if (!await setStatus(name, { status: "reauth_required" }, tokenRevision, currentState)) return await readCurrentToken(name)
      if (isConnectionError(error, ["CONNECTIONS_NEEDS_RECONNECT"])) {
        throw connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ connection: name })
      }
      throw error
    }
    if (latest.chatgpt && response.id_token) {
      const { verifyChatGPTIdentity } = await import("./internal/chatgpt-identity.ts")
      await verifyChatGPTIdentity({ clientId: latest.chatgpt.clientId, idToken: response.id_token, subject: latest.accountId, request, now: now() })
    }
    const next: StoredToken = { ...toStoredToken(now, response, latest), address, bluesky: latest.bluesky }
    let revision: string
    try {
      const replacement = await withTokenMutation(name, () => replaceToken(connections, name, "connections", tokenRevision ?? null, next))
      revision = replacement.revision
    }
    catch (error) {
      if (!isEnvBridgeError(error, "ENV_BRIDGE_CONFLICT")) throw error
      const current = await connections.secrets.read(tokenKey(name))
      if (!current) throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONNECTED({ connection: name })
      const token = parseToken(current.value, name)
      requireRefreshGrant(name, definition, latest, token)
      return token.accessToken === latest.accessToken ? next : token
    }
    if (!await setStatus(name, { ...(next.chatgpt ? { chatgpt: { clientId: next.chatgpt.clientId, expiresAt: next.expiresAt } } : {}), refreshedAt: isoNow(), scopes: next.scopes, status: "connected" }, revision, currentState)) return await readCurrentToken(name)
    return next
  }

  async function refresh(name: string, definition: ConnectionDefinition, stale: StoredToken, force: boolean, initial?: string): Promise<StoredToken> {
    const key = `${name}\0${stale.grantId ?? ""}\0${stale.accessToken}`
    let pending = refreshing.get(key)
    if (!pending || pending.expiresAt <= now()) {
      const promise = refreshToken(name, definition, stale, force, initial).finally(() => {
        if (refreshing.get(key)?.promise === promise) refreshing.delete(key)
      })
      pending = { expiresAt: keepsRefreshToken(definition.provider) ? now() + REFRESH_LEASE_MS : Infinity, promise }
      refreshing.set(key, pending)
    }
    const token = await pending.promise
    requireRefreshGrant(name, definition, stale, token)
    return token
  }

  async function requireConnected(name: string, apiKey?: boolean): Promise<ConnectionState> {
    const state = await (await getStore()).state.get(name)
    if (state?.status === "connected") return state
    throw state?.status === "reauth_required"
      ? connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ apiKey, connection: name })
      : connectionsErrorDiagnostics.CONNECTIONS_NOT_CONNECTED({ apiKey, connection: name })
  }

  async function readFallbackKey(name: string, definition: ConnectionDefinition): Promise<string | undefined> {
    const provider = definition.provider
    if (!isApiKeyProvider(provider) || !provider.fallback) return undefined
    let value: unknown = await provider.fallback()
    if (v.is(sealedValueSchema, value)) value = value.unseal()
    const key = typeof value === "string" ? value.trim() : undefined
    if (!key) return undefined
    if (!API_KEY_PATTERN.test(key)) {
      throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_PROVIDER({ connection: name, problem: "fallback-key" })
    }
    return key
  }

  async function fallbackFor(context: CallContext): Promise<{ connections?: ConnectionStore, key: string } | undefined> {
    const provider = context.definition.provider
    if (!isApiKeyProvider(provider) || !provider.fallback) return undefined
    if (context.approved && context.approvedGrantId !== FALLBACK_GRANT) return undefined
    const connections = await getStore().catch(() => undefined)
    if (connections && await connections.state.get(context.name) !== undefined) return undefined
    const key = await readFallbackKey(context.name, context.definition)
    return key === undefined ? undefined : { connections, key }
  }

  async function sendWithFallback(context: CallContext, providerRequest: ProviderRequest, init: SendInit, fallback: { connections?: ConnectionStore, key: string }): Promise<Response> {
    const connections = fallback.connections
    const leases = connections?.refreshLeases
    const startAttempt: StartProviderAttempt | undefined = connections && leases ? async (start, signal) => {
      signal?.throwIfAborted()
      const { owner } = await claimMutationLease(context.name)
      const release = () => releaseOwnedLease(leases, context.name, owner)
      let pending: Promise<Response>
      try {
        if (await connections.state.get(context.name) !== undefined) {
          throw connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ connection: context.name })
        }
        signal?.throwIfAborted()
        pending = start()
      }
      catch (error) {
        await release()
        throw error
      }
      const [response] = await Promise.all([pending, release()])
      return response
    } : undefined
    return await recordUse(context, providerRequest, connections, FALLBACK_GRANT, () => dispatch(context, providerRequest, init, { accessToken: fallback.key, tokenType: "api-key" }, startAttempt))
  }

  async function recordUse(context: CallContext, providerRequest: ProviderRequest, connections: ConnectionStore | undefined, revision: string, run: () => Promise<Response>): Promise<Response> {
    const operationId = crypto.randomUUID()
    const record = async (outcome: EnvActivity["outcome"]) => {
      await connections?.access.append({
        action: "use",
        actor: envActor(context.actor),
        id: crypto.randomUUID(),
        key: tokenKey(context.name),
        operation: providerRequest.action,
        operationId,
        outcome,
        revision,
        timestamp: isoNow(),
        traceId: context.options.traceId,
        invocationId: context.options.invocationId,
      })
    }
    await record("started")
    let response: Response
    try {
      response = await checkResponse(context, providerRequest, await run())
    }
    catch (error) {
      await record("failed").catch(() => undefined)
      throw error
    }
    await record("succeeded")
    return response
  }

  async function sendFederated(context: CallContext, provider: ConnectionFederatedProvider, providerRequest: ProviderRequest, init: SendInit): Promise<Response> {
    const grant = federatedGrant(provider)
    if (context.approved && context.approvedGrantId !== grant) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_APPROVAL({ problem: "previous-grant" })
    const connections = await getStore().catch((error: unknown) => {
      if (isConnectionError(error, ["CONNECTIONS_NOT_CONFIGURED"])) return undefined
      throw error
    })
    return await recordUse(context, providerRequest, connections, grant, () => dispatch(context, providerRequest, init))
  }

  async function useConnectedToken<T>(
    connections: ConnectionStore,
    input: { actor: string, apiKey?: boolean, name: string, operation: string, options?: UseConnectionOptions },
    run: (secretValue: string, revision: string | undefined) => Promise<T>,
  ): Promise<T> {
    const fastUse = lookupConnectedUse(connections)
    if (fastUse) {
      const fast = await fastUse({
        actor: envActor(input.actor), apiKey: input.apiKey, invocationId: input.options?.invocationId,
        name: input.name, operation: input.operation, run: secret => run(secret.value, secret.revision), traceId: input.options?.traceId,
      })
      if (fast.handled) return fast.value
    }
    await requireConnected(input.name, input.apiKey)
    let failure: unknown
    try {
      return await connections.bridge.use(envContext(connections, input.name, "use", input.actor, input.options), tokenKey(input.name), input.operation, async (secret, metadata) => {
        try { return await run(secret.unseal(), metadata?.revision) }
        catch (error) { failure = error; throw error }
      })
    }
    catch (error) { throw failure !== undefined ? failure : error }
  }

  async function send(context: CallContext, providerRequest: ProviderRequest, init: SendInit): Promise<Response> {
    const provider = context.definition.provider
    if (isFederatedProvider(provider)) return await sendFederated(context, provider, providerRequest, init)
    const fallback = await fallbackFor(context)
    if (fallback) return await sendWithFallback(context, providerRequest, init, fallback)
    const connections = await getStore()
    const apiKey = usesKey(context.definition)
    try {
      return await useConnectedToken(connections, { actor: context.actor, apiKey, name: context.name, operation: providerRequest.action, options: context.options }, async (secretValue, revision) => {
        const assertApprovedGrant = (current: StoredToken) => {
          if (context.approved && (!context.approvedGrantId || current.grantId !== context.approvedGrantId)) {
            throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_APPROVAL({ problem: "previous-grant" })
          }
        }
        let token = parseToken(secretValue, context.name)
        assertApprovedGrant(token)
        if (expiresSoon(token)) {
          await requireAddress(context.name, context.definition, token, providerRequest.url)
          token = await refresh(context.name, context.definition, token, false, revision)
        }
        const call = async (current: StoredToken) => {
          await requireAddress(context.name, context.definition, current, providerRequest.url)
          assertApprovedGrant(current)
          return await dispatch(context, providerRequest, init, current)
        }
        let response = await call(token)
        if (!providerRequest.redirected && await credentialExpired(context.definition, response)) {
          if (providerRequest.write) {
            try {
              await refresh(context.name, context.definition, token, true)
            }
            catch (error) {
              if (context.approvedTool?.tool) return await checkResponse(context, providerRequest, response)
              void response.body?.cancel().catch(() => undefined)
              throw error
            }
            return await checkResponse(context, providerRequest, response)
          }
          void response.body?.cancel().catch(() => undefined)
          const rejected = token.accessToken
          token = await refresh(context.name, context.definition, token, true)
          response = await call(token)
          if (token.accessToken !== rejected && !providerRequest.redirected && !scheduler.wasRedirected(response) && rejectsCredential(context.definition, providerRequest.url, response)) {
            const message = await providerMessage(response)
            if (await requireReconnect(context.name, token)) {
              void response.body?.cancel().catch(() => undefined)
              throw connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ connection: context.name, message, problem: "unauthorized" })
            }
          }
        }
        return await checkResponse(context, providerRequest, response)
      })
    }
    catch (error) {
      if (isEnvBridgeError(error, "ENV_BRIDGE_MISSING")) {
        throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONNECTED({ apiKey, connection: context.name })
      }
      throw error
    }
  }

  async function approvalGrant(context: CallContext, url: string): Promise<string> {
    const provider = context.definition.provider
    if (isFederatedProvider(provider)) return federatedGrant(provider)
    if (await fallbackFor(context)) return FALLBACK_GRANT
    const apiKey = usesKey(context.definition)
    await requireConnected(context.name, apiKey)
    const current = await (await getStore()).secrets.read(tokenKey(context.name))
    const token = current ? parseToken(current.value, context.name) : undefined
    if (!token?.grantId) {
      throw connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ apiKey, connection: context.name, problem: "approval" })
    }
    await requireAddress(context.name, context.definition, token, url)
    return token.grantId
  }

  async function governed(context: CallContext, providerRequest: ProviderRequest, approvalInput: ApprovalInput, init: SendInit = {}): Promise<Response | undefined> {
    envActor(context.actor)
    for (const parent of context.inherited ?? []) envActor(parent)
    const mcp = isMcpEndpoint(context.definition.provider.mcp, providerRequest.url)
    const access = mcp ? mcpAccess(context.definition, context.actor, context.inherited, providerRequest.method, providerRequest.body, approvalInput.kind) : {}
    const decision = access.decision ?? decide({
      action: providerRequest.action,
      actor: context.actor,
      approved: context.approved,
      definition: context.definition,
      highRisk: providerRequest.highRisk,
      inherited: context.inherited,
      mcp,
      write: providerRequest.write,
    })
    if (decision === "deny") {
      await recordActivity(context.name, context.actor, providerRequest.action, context.options).catch(() => undefined)
      throw connectionsErrorDiagnostics.CONNECTIONS_DENIED({ action: providerRequest.action, actor: context.actor, connection: context.name })
    }
    if (access.body && (access.decision || decision === "approve" || context.approved) && approvalInput.kind === "fetch") {
      providerRequest.body = access.body
      approvalInput.body = access.body
    }
    const { tool, schemaHash } = await approvalTool(access, decision, providerRequest.body, context.approvedTool, now)
    if (providerRequest.write && context.options.dryRun) {
      context.options.onEffect?.({
        kind: providerRequest.action,
        payload: {
          connection: context.name,
          input: providerRequest.input,
          method: providerRequest.method,
          url: providerRequest.url,
        },
        read: false,
        skipped: "dry-run",
      })
      return undefined
    }
    if (decision === "approve" && !context.approved) {
      if (context.options.rejectApprovals || providerRequest.binary) {
        await recordActivity(context.name, context.actor, providerRequest.action, context.options).catch(() => undefined)
        throw connectionsErrorDiagnostics.CONNECTIONS_DENIED({ action: providerRequest.action, actor: context.actor, connection: context.name, immediate: true })
      }
      const grantId = await approvalGrant(context, providerRequest.url)
      const approval: ConnectionApproval = {
        action: providerRequest.action,
        actor: context.actor,
        createdAt: new Date(now()),
        id: `approval_${randomToken().slice(0, 20)}`,
        input: { ...approvalInput, ...(tool ? { tool, schemaHash } : {}), grantId, ...(context.inherited?.length ? { inherited: [...context.inherited] } : {}) },
        name: context.name,
        status: "pending",
        traceId: context.options.traceId,
        invocationId: context.options.invocationId,
      }
      await (await getStore()).approvals.create(approval, legacyTool)
      throw connectionsErrorDiagnostics.CONNECTIONS_APPROVAL_REQUIRED({ action: providerRequest.action, approval: approval.id, connection: context.name })
    }
    if (mcp && isMcpRead(providerRequest.method, providerRequest.body)) return await send(context, { ...providerRequest, write: false }, init)
    if (context.approvedTool?.tool) {
      init.headers = await liveMcpHeaders({ headers: init.headers, tool }, request => callFetch({ ...context, approvedTool: undefined, providerExecution: undefined }, providerRequest.url, { ...request, method: "POST", redirect: init.redirect, signal: init.signal }))
    }
    if (!providerRequest.write || context.approved) return await send(context, providerRequest, init)
    const providerExecution = { dispatched: false, rejected: false }
    try {
      return await send({ ...context, providerExecution }, providerRequest, init)
    }
    catch (error) {
      if (providerExecution.dispatched && !providerExecution.rejected) throw connectionsErrorDiagnostics.CONNECTIONS_EXECUTION_UNKNOWN({})
      throw error
    }
  }

  async function callMethod(context: CallContext, action: string, input: unknown, signal?: AbortSignal): Promise<unknown> {
    const prepared = prepareConnectionMethod(context.name, context.definition, action, input)
    context.transport.prepare(prepared.url)
    const response = await governed(context, { ...prepared, input, json: true }, { input, kind: "method" }, { signal })
    if (!response) return undefined
    try {
      return await readResponse(response)
    }
    catch (error) {
      if (prepared.write) throw connectionsErrorDiagnostics.CONNECTIONS_EXECUTION_UNKNOWN({})
      throw error
    }
  }

  async function callFetch(context: CallContext, input: string | URL, init: ConnectionFetchInit = {}): Promise<Response | undefined> {
    const url = new URL(input)
    const method = normalizeFetchMethod(init.method)
    const write = !isConnectionReadMethod(method)
    const headers = context.transport.prepare(url, init.headers)
    if (init.body !== undefined && init.body !== null && typeof init.body !== "string") {
      throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_INPUT({})
    }
    const body = init.body ?? undefined
    return await governed(
      context,
      { action: "fetch", body, highRisk: false, input: { method, url: url.toString() }, method, url: url.toString(), write },
      { body, headers, kind: "fetch", method, redirect: init.redirect, url: url.toString() },
      { headers, redirect: init.redirect, signal: init.signal ?? undefined },
    )
  }

  function buildClient(name: string, options: UseConnectionOptions): ConnectionRuntimeClient {
    async function resolveContext() {
      const actor = callerActor(options)
      const inherited = callerInheritedActors(options)
      const loaded = await currentDefinition(name)
      if (isChatGPTProvider(loaded.provider)) throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_CLIENT()
      return { actor, definition: loaded, inherited, name, options, transport: createConnectionTransport(name, loaded, fetchProvider, scheduler) }
    }
    return {
      async call(action: string, input?: unknown, callOptions?: { signal?: AbortSignal }): Promise<unknown> {
        return await callMethod(await resolveContext(), action, input, callOptions?.signal)
      },
      async fetch(input: string | URL, init?: ConnectionFetchInit): Promise<Response> {
        return await callFetch(await resolveContext(), input, init) ?? new Response(null, { status: 204 })
      },
    }
  }

  async function connectionDocs(name: string, loaded: ConnectionDefinition): Promise<{ docs?: string }> {
    const separator = name.lastIndexOf(":")
    const read = (key: string) => options.docs && Object.hasOwn(options.docs, key) ? options.docs[key] : undefined
    const colocated = read(name) ?? (separator > 0 ? read(name.slice(0, separator)) : undefined)
    const docs = loaded.docs ?? (typeof colocated === "function" ? await colocated() : colocated)
    return docs?.trim() ? { docs } : {}
  }

  async function readConnectionStatus(
    name: string,
    preloaded?: { hasState?: boolean, loaded?: ConnectionDefinition, state?: ConnectionState },
  ) {
    const loaded = preloaded?.loaded ?? await definition(name)
    const provider = loaded.provider
    if (isFederatedProvider(provider)) return { fallback: false, loaded, state: undefined, status: "connected" as const }
    const hasFallback = isApiKeyProvider(provider) && provider.fallback !== undefined
    let state: ConnectionState | undefined
    let storeFailure: { error: unknown } | undefined
    if (preloaded?.hasState) {
      state = preloaded.state
    }
    else {
      let connections: ConnectionStore | undefined
      try { connections = await getStore() }
      catch (error) {
        if (!hasFallback) throw error
        if (!isConnectionError(error, ["CONNECTIONS_NOT_CONFIGURED"])) storeFailure = { error }
      }
      state = await connections?.state.get(name)
    }
    const fallbackRead: { key?: string | undefined, keyError?: string } | undefined = hasFallback && state === undefined
      ? await readFallbackKey(name, loaded).then(key => ({ key }), (error: unknown) => ({ keyError: errorCode(error) ?? "Error" }))
      : undefined
    const fallback = fallbackRead?.key !== undefined
    if (!fallback && storeFailure) throw storeFailure.error
    const current: ConnectionStatus = fallback ? "connected" : state?.status ?? "disconnected"
    return { fallback, keyError: fallbackRead?.keyError, loaded, state, status: current }
  }

  async function status(name: string): Promise<{ connectedAt?: Date, status: ConnectionStatus }> {
    const { state, status: current } = await readConnectionStatus(name)
    return { ...(state?.connectedAt ? { connectedAt: new Date(state.connectedAt) } : {}), status: current }
  }

  async function inspectConnection(
    name: string,
    preloaded?: { hasState?: boolean, loaded?: ConnectionDefinition, state?: ConnectionState },
  ): Promise<ConnectionInspection> {
    const { fallback, keyError, loaded, state, status: current } = await readConnectionStatus(name, preloaded)
    const provider = loaded.provider
    if (isFederatedProvider(provider)) {
      return {
        account: { id: provider.identity }, actions: connectionActions(loaded), credential: "federated",
        ...await connectionDocs(name, loaded), name, provider: provider.id,
        scopes: { declared: [], granted: [], missing: [] }, status: "connected",
      }
    }
    const apiKeyProvider = isApiKeyProvider(provider)
    const declared = isChatGPTProvider(provider) ? [...chatgptScopes] : [...(loaded.scopes ?? [])]
    const granted = state?.scopes ?? []
    const keySource = fallback || keyError ? "fallback" : apiKeyProvider && state?.status === "connected" ? "stored" : undefined
    return {
      account: state?.accountId ? { id: state.accountId, ...(isBlueskyProvider(provider) ? { handle: state.accountEmail } : { email: state.accountEmail }) } : undefined,
      actions: connectionActions(loaded),
      connectedAt: state?.connectedAt ? new Date(state.connectedAt) : undefined,
      ...(isChatGPTProvider(provider) ? {
        expiresAt: state?.status === "connected" && state.chatgpt?.expiresAt ? new Date(state.chatgpt.expiresAt) : undefined,
        chatgpt: { clientId: state?.chatgpt?.clientId, hostId: await hostId(), plan: state?.status === "connected" && chatgptScopes.every(scope => granted.includes(scope)) ? "enabled" as const : "disabled" as const },
      } : {}),
      credential: apiKeyProvider ? "api-key" : isBlueskyProvider(provider) ? "app-password" : isChatGPTProvider(provider) ? "chatgpt" : "oauth2",
      ...await connectionDocs(name, loaded),
      ...(loaded.provider.mcp ? { mcp: loaded.provider.mcp } : {}),
      ...(keySource ? { keySource } : {}),
      ...(keyError ? { keyError } : {}),
      name,
      provider: provider.id,
      refreshedAt: state?.refreshedAt ? new Date(state.refreshedAt) : undefined,
      scopes: {
        declared,
        granted,
        missing: state?.status === "connected" ? declared.filter(scope => !granted.includes(scope)) : declared,
      },
      status: current,
    }
  }

  async function inspect(name: string): Promise<ConnectionInspection> {
    return await inspectConnection(name)
  }

  async function pendingSignIn(input: { actor: string, name: string, redirectUri: string }) {
    const actor = decisionActor(input.actor)
    const connections = await getStore()
    const pending = await connections.authorizations.pending({ ...input, actor, now: now(), redirectUri: new URL(input.redirectUri).toString() })
    if (!pending?.url) return
    if (pending.client && (await registrations.usableStored(pending.client.key))?.clientId !== pending.client.id) return
    if (pending.expiresAt <= now()) return
    const loaded = await currentDefinition(input.name)
    if (!await startedAt(loaded, pending.verifier)) return
    if (!await matchesPendingClient(loaded, pending.url, pending.client?.id)) return
    return { expiresAt: new Date(pending.expiresAt).toISOString(), state: pending.state, url: pending.url }
  }

  async function authorize(input: { actor: string, name: string, redirectUri: string, via?: "console" }): Promise<{ expiresAt: string, state: string, url: string }> {
    const actor = decisionActor(input.actor)
    const loaded = await currentDefinition(input.name)
    if (isFederatedProvider(loaded.provider)) throw federatedRefusal(input.name, loaded.provider)
    const chatgpt = isChatGPTProvider(loaded.provider)
    if (chatgpt && input.via === "console") throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_LOOPBACK()
    const connections = await getStore()
    const previous = chatgpt ? await connections.state.get(input.name) : undefined
    const registration = previous?.chatgpt ? previous : undefined
    const redirect = new URL(input.redirectUri)
    if (chatgpt) assertChatGPTCallback(input.redirectUri)
    else if (redirect.protocol !== "https:" && !isLoopbackHostname(redirect.hostname)) {
      throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_REQUEST({ problem: "redirect-uri" })
    }
    if (input.via === "console") {
      const pending = await pendingSignIn(input)
      if (pending) return pending
    }
    const lease = connections.removal && loaded.provider.mcp ? await claimMutationLease(input.name) : undefined
    const revision = lease ? lease.revision : (await connections.secrets.inspect(tokenKey(input.name)))?.revision ?? null
    try {
      const provider = await oauthClient(loaded, input.name, { chatgptClientId: registration?.chatgpt?.clientId, redirectUri: redirect.toString() })
      const clientId = provider.clientId
      const state = input.via === "console" ? `${CONSOLE_STATE_PREFIX}${randomToken()}` : randomToken()
      const verifier = await signInVerifier(loaded, provider)
      const nonce = chatgpt ? randomToken() : undefined
      const host = chatgpt ? await hostId() : undefined
      const expiresAt = now() + AUTHORIZATION_TTL_MS
      const url = new URL(provider.authorizationEndpoint)
      const scopes = [...new Set([...(provider.identityScopes ?? []), ...(loaded.scopes ?? [])])]
      for (const [parameter, value] of Object.entries({
        ...provider.authorizationParams, client_id: clientId,
        code_challenge: await codeChallenge(verifier), code_challenge_method: "S256",
        redirect_uri: redirect.toString(), response_type: "code", scope: scopes.join(" "), state,
      })) url.searchParams.set(parameter, value)
      if (!scopes.length) url.searchParams.delete("scope")
      if (isChatGPTProvider(loaded.provider) && nonce && host) {
        url.searchParams.set("nonce", nonce)
        url.searchParams.set("ext_agent_host_id", host)
        url.searchParams.set("resource", chatgptResource)
        if (clientId === chatgptDynamicClientId) url.searchParams.set("agent_name_hint", loaded.provider.appName)
        else if (registration?.accountEmail) url.searchParams.set("login_hint", registration.accountEmail)
        if (registration?.status === "connected" && !registration.scopes.includes("chatgpt.tokens.use.direct")) url.searchParams.set("prompt", "consent")
      }
      await connections.authorizations.put({
        actor,
        expiresAt,
        name: input.name,
        redirectUri: redirect.toString(), state, url: url.toString(), verifier,
        ...(nonce ? { chatgpt: { clientId, nonce, subject: registration?.accountId } } : {}),
        ...(provider.registered ? { client: { id: clientId, key: provider.registered } } : {}),
      }, revision)
      return { expiresAt: new Date(expiresAt).toISOString(), state, url: url.toString() }
    }
    finally { if (lease) await releaseOwnedLease(connections.refreshLeases, input.name, lease.owner) }
  }

  async function complete(input: ConnectionCallback): Promise<ConnectionInspection> {
    const actor = input.actor === undefined && isConsoleState(input.state) ? undefined : decisionActor(input.actor)
    const connections = await getStore()
    const pending = connections.removal ? undefined : await connections.authorizations.take(input.state)
    const name = pending?.name ?? await connections.removal?.authorizationName(input.state)
    if (!name) throw connectionsErrorDiagnostics.CONNECTIONS_AUTHORIZATION_EXPIRED()
    const { owner, revision } = await claimMutationLease(name)
    let releaseLease = true
    let quarantine = false
    try {
      const authorization = pending ?? await connections.authorizations.take(input.state)
      if (!authorization || authorization.name !== name || authorization.expiresAt <= now()) throw connectionsErrorDiagnostics.CONNECTIONS_AUTHORIZATION_EXPIRED()
      if (actor !== undefined && authorization.actor !== actor) throw connectionsErrorDiagnostics.CONNECTIONS_FORBIDDEN({ problem: "authorization-actor" })
      if (input.error === "access_denied") throw connectionsErrorDiagnostics.CONNECTIONS_AUTHORIZATION_CANCELLED()
      if (input.error) throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ problem: "token-request" })
      if (!input.code) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_REQUEST({ problem: "body" })
      const loaded = await currentDefinition(name)
      if (!await startedAt(loaded, authorization.verifier)) throw connectionsErrorDiagnostics.CONNECTIONS_AUTHORIZATION_EXPIRED()
      const chatgpt = isChatGPTProvider(loaded.provider)
      if (chatgpt && !authorization.chatgpt) throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_REGISTRATION()
      const clientId = authorization.chatgpt ? chatgptCallbackClient(authorization.chatgpt.clientId, input.clientId) : undefined
      const provider = await oauthClient(loaded, name, { chatgptClientId: clientId, ...(authorization.client ? { pending: authorization.client } : {}), redirectUri: authorization.redirectUri })
      if (!await startedWith(loaded, provider, authorization.verifier)) throw connectionsErrorDiagnostics.CONNECTIONS_AUTHORIZATION_EXPIRED()
      if (chatgpt) {
        const currentRegistration = (await connections.state.get(name))?.chatgpt?.clientId
        if (currentRegistration && currentRegistration !== clientId) throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_REGISTRATION()
      }
      const response = await tokenRequest(provider, {
        code: input.code,
        code_verifier: authorization.verifier,
        grant_type: "authorization_code",
        redirect_uri: authorization.redirectUri,
      }, AbortSignal.timeout(REFRESH_WAIT_MS), () => { releaseLease = false; quarantine = true }, () => { releaseLease = true; quarantine = false })
      releaseLease = false
      quarantine = true
      const account = chatgpt && authorization.chatgpt && clientId
        ? await (await import("./internal/chatgpt-identity.ts")).verifyChatGPTIdentity({ clientId, idToken: response.id_token, nonce: authorization.chatgpt.nonce, subject: authorization.chatgpt.subject, request, now: now() })
        : providerAccount(provider, response)
      const current = await connections.secrets.read(tokenKey(name))
      if (current?.revision !== revision && isForgotten(current)) throw connectionsErrorDiagnostics.CONNECTIONS_STATE_CONFLICT({ problem: "authorization" })
      const previous = current ? v.safeParse(storedTokenSchema, JSON.parse(current.value)) : undefined
      const state = await connections.state.get(name)
      const moved = previous?.success ? !canInheritGrant(loaded, previous.output, provider) : Boolean(state?.chatgpt) !== chatgpt
      const accountId = moved ? undefined : previous?.success ? previous.output.accountId ?? state?.accountId : state?.status === "revoked" ? undefined : state?.accountId
      if (accountId && (!account || accountId !== account.id)) {
        throw connectionsErrorDiagnostics.CONNECTIONS_STATE_CONFLICT(account ? { connection: name, problem: "other-account" } : { problem: "unknown-account", provider: provider.id })
      }
      const token = signInToken(now, loaded, provider, response, previous?.success && !moved ? previous.output : undefined)
      if (chatgpt && clientId && response.id_token) token.chatgpt = {
        clientId, idToken: response.id_token,
        earliestRefreshAt: response.earliest_refresh_at === undefined ? undefined : response.earliest_refresh_at * 1000,
      }
      token.accountId = account?.id
      token.grantId = randomToken()
      const replacement = await replaceToken(connections, name, authorization.actor, revision, token)
      const timestamp = isoNow()
      await persistConnectedState(connections, {
        ...(token.chatgpt ? { chatgpt: { clientId: token.chatgpt.clientId, expiresAt: token.expiresAt } } : {}),
        accountEmail: account?.email,
        accountId: account?.id,
        connectedAt: timestamp,
        name,
        refreshedAt: timestamp,
        scopes: token.scopes,
      }, replacement.revision, "authorization")
      releaseLease = true
      return await inspect(name)
    }
    catch (error) {
      if (!releaseLease && quarantine) await quarantineOnFailure(connections, name)
      releaseLease ||= await wasForgotten(connections, name, revision)
      throw error
    }
    finally {
      if (releaseLease) await releaseOwnedLease(connections.refreshLeases, name, owner)
    }
  }

  const unresolvedMutation = (name: string) => connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ connection: name, problem: "mutation" })

  function claimMutationLease(name: string): Promise<{ owner: string, revision: string | null }>
  function claimMutationLease(name: string, prefix: string, allowExpired: boolean): Promise<{ owner?: string, revision: string | null }>
  async function claimMutationLease(name: string, prefix = "", allowExpired = false) {
    const connections = await getStore()
    if (!connections.refreshLeases) throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "leases" })
    const owner = prefix + randomToken()
    const deadline = Date.now() + REFRESH_WAIT_MS
    let busyAttempts = 0
    while (true) {
      const revision = (await connections.secrets.inspect(tokenKey(name)))?.revision ?? "unconnected"
      const lease = await connections.refreshLeases.claim({ expiresAt: now() + REFRESH_LEASE_MS, name, now: now(), owner, revision })
      const credential = revision === "unconnected" ? null : revision
      if (lease === "acquired") {
        if (await verifyMutationRevision(connections, name, owner, revision)) return { owner, revision: credential }
        if (await wasForgotten(connections, name)) throw connectionsErrorDiagnostics.CONNECTIONS_STATE_CONFLICT({ problem: "authorization" })
      }
      if (lease === "expired") {
        if (allowExpired) return { revision: credential }
        if (!await wasForgotten(connections, name)) await setStatus(name, { status: "reauth_required" }, credential)
        throw unresolvedMutation(name)
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw connectionsErrorDiagnostics.CONNECTIONS_UNAVAILABLE({ connection: name })
      await new Promise(resolve => setTimeout(resolve, leaseBackoffMs(busyAttempts++, remaining)))
    }
  }

  async function disconnect(input: { actor: string, name: string }, action: "forget" | "revoke", everything?: { definition: ConnectionDefinition | undefined }): Promise<boolean> {
    const actor = decisionActor(input.actor)
    const loaded = everything ? everything.definition : await currentDefinition(input.name)
    const provider = loaded?.provider
    if (provider && isFederatedProvider(provider)) throw federatedRefusal(input.name, provider)
    const connections = await getStore()
    const key = tokenKey(input.name)
    const removal = action === "forget" ? connections.removal : undefined
    if (action === "forget" && !removal) throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "removal" })
    await removal?.recoverRevocation(input.name, now())
    const { owner, revision: claimed } = await claimMutationLease(input.name, "disconnect:", !!removal?.forgetUnresolved)
    const emptied = owner ? { revoked: true } : FORGOTTEN
    let releaseLease = true
    let confirmed = false
    let providerFailure: Error | undefined
    let uncertain = false
    let leasedRevision: string | undefined
    async function revokeProvider(token: StoredToken) {
      if (!loaded || !provider || isApiKeyProvider(provider) || isFederatedProvider(provider) || !belongsTo(loaded, token)) return
      const endpoints = isChatGPTProvider(provider) || isBlueskyProvider(provider) ? undefined : await oauthEndpoints(provider, input.name, isDiscovered(provider) || !!token.client)
      if (endpoints && !sameServer(token.address, { ...endpoints, issuer: endpoints.server?.issuer })) return
      const revocationEndpoint = isChatGPTProvider(provider) ? await chatgptRevocationEndpoint(request) : endpoints?.revocationEndpoint
      if (token.address && revocationEndpoint && new URL(revocationEndpoint).origin !== token.address.revocationOrigin) return
      let providerRevoked = false
      const service = token.bluesky?.service
      const endpoint = service ? `${service}/xrpc/com.atproto.server.deleteSession` : token.bluesky ? undefined : revocationEndpoint
      if (!endpoint) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_DEFINITION({ problem: "revocation", provider: provider.id })
      uncertain = true
      const response = await request(endpoint, service ? {
        headers: { authorization: `Bearer ${token.refreshToken ?? ""}` },
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(REFRESH_WAIT_MS),
      } : {
        body: new URLSearchParams({ token: token.refreshToken ?? token.accessToken, ...(token.chatgpt ? { client_id: token.chatgpt.clientId, token_type_hint: "refresh_token" } : {}), ...(token.client ? { client_id: token.client.id, ...(token.client.secret ? { client_secret: token.client.secret } : {}) } : {}) }),
        redirect: "error",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        method: "POST",
        signal: AbortSignal.timeout(REFRESH_WAIT_MS),
      })
      if (response.ok) {
        uncertain = false
        await response.body?.cancel()
      }
      else {
        if (response.status === 400 && endpoint === "https://oauth2.googleapis.com/revoke") {
          const body: unknown = await response.json().catch(() => undefined)
          providerRevoked = v.is(v.object({ error: v.literal("invalid_token") }), body)
        }
        else if (service && await blueskySessionEnded(response)) {
          providerRevoked = true
        }
        else {
          await response.body?.cancel().catch(() => undefined)
        }
        if (!providerRevoked) {
          uncertain = response.status < 400 || response.status >= 500 || response.status === 408
          throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ action: "revoke", status: response.status })
        }
      }
      uncertain = false
      confirmed = true
    }

    try {
      const ownership = everything ? undefined : await removal?.reconcile(input.name, now(), async name => await storedServerKey(name === input.name ? provider : (await currentDefinition(name)).provider))
      const stored = await connections.secrets.inspect(key)
      if (!owner && (stored?.revision ?? null) !== claimed) throw connectionsErrorDiagnostics.CONNECTIONS_STATE_CONFLICT({ problem: "revocation" })
      const keepRevoked = !everything && !!provider && isApiKeyProvider(provider) && !!provider.fallback
      async function remove(revision: string | null) {
        if (!removal) return
        if (owner) await removal.forget(input.name, revision, keepRevoked, ownership?.preserveDiscovery ?? true, owner, Boolean(everything))
        else await removal.forgetUnresolved?.(input.name, revision, keepRevoked, ownership?.preserveDiscovery ?? true, Boolean(everything))
        releaseLease = true
      }
      let revision: string | null = null
      if (stored) {
        if (everything && hasCustomSecretsRead(connections)) await connections.secrets.read(key)
        revision = await connections.bridge.use(envContext(connections, input.name, "use", actor), key, action, async (secret, metadata) => {
          if (!metadata?.revision) throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "bridge-revision" })
          if (owner) await connections.removal?.assertLease?.(input.name, owner, metadata.revision)
          else if (metadata.revision !== claimed) throw connectionsErrorDiagnostics.CONNECTIONS_STATE_CONFLICT({ problem: "revocation" })
          leasedRevision = metadata.revision
          let token: StoredToken | undefined
          try {
            token = parseToken(secret.unseal(), input.name)
          }
          catch {
            // Unparseable stored token still allows deleting the local connection record.
          }
          if (owner && token) {
            if (!everything && token.client) await connections.removal?.retain(input.name, token.client.key)
            if (!await setStatus(input.name, { status: "revoked" }, metadata.revision, undefined, owner)) throw connectionsErrorDiagnostics.CONNECTIONS_STATE_CONFLICT({ problem: "revocation" })
            try {
              await revokeProvider(token)
              if (!confirmed && token.tokenType !== "api-key") providerFailure = connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ problem: "revocation-address" })
            }
            catch (error) {
              providerFailure = isConnectionError(error) ? error : connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ action: "revoke" })
            }
          }
          releaseLease = false
          const replacement = await replaceToken(connections, input.name, actor, metadata.revision, emptied)
          await remove(replacement.revision)
          return replacement.revision
        })
      }
      if (removal) {
        if (!stored) {
          await remove(owner ? null : (await replaceToken(connections, input.name, actor, null, emptied)).revision)
          await recordActivity(input.name, actor, "forget", {}, "succeeded")
        }
        return confirmed && !!owner
      }
      if (!await setStatus(input.name, { status: "revoked" }, revision, undefined, stored ? undefined : owner)) throw connectionsErrorDiagnostics.CONNECTIONS_STATE_CONFLICT({ problem: "revocation" })
      releaseLease = !uncertain
      if (providerFailure) throw providerFailure
      return confirmed
    }
    catch (error) {
      if (leasedRevision && error !== providerFailure) {
        await (async () => {
          const current = await connections.secrets.read(key)
          if (!current?.revision) return
          const value: unknown = JSON.parse(current.value)
          const revoked = v.is(v.object({ revoked: v.literal(true) }), value)
          if (!revoked && current.revision !== leasedRevision) return
          const persisted = await setStatus(input.name, { status: revoked ? "revoked" : "reauth_required" }, current.revision)
          if (revoked && persisted) releaseLease = !uncertain
        })().catch(() => undefined)
      }
      throw error
    }
    finally {
      if (owner) await (releaseLease || await wasForgotten(connections, input.name) ? releaseOwnedLease(connections.refreshLeases, input.name, owner) : connections.removal?.finishRevocation(input.name, owner))
    }
  }

  async function verifyKey(name: string, provider: ConnectionDefinition["provider"], key: string): Promise<ConnectionAccount | undefined> {
    if (!isApiKeyProvider(provider) || !provider.verify) return undefined
    let result: unknown
    try {
      result = await provider.verify(key, { fetch: request, signal: AbortSignal.timeout(REFRESH_WAIT_MS) })
    }
    catch (error) {
      let preserve = false
      try {
        if (isConnectionError(error)) {
          const why = Reflect.get(error, "why")
          const code = Reflect.get(error, "code")
          preserve = typeof why === "string" && typeof code === "string" && !why.includes(key) && !code.includes(key)
        }
      }
      catch {
        // Error inspection failures fall back to the sanitized provider failure below.
      }
      if (preserve) throw error
      throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ problem: "verify", provider: provider.id })
    }
    const verification = v.safeParse(apiKeyVerificationSchema, result)
    if (!verification.success) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_DEFINITION({ problem: "verify-result", provider: provider.id })
    if (verification.output === false) throw connectionsErrorDiagnostics.CONNECTIONS_KEY_REJECTED({ provider: provider.id })
    if (verification.output === true || !verification.output.account) return undefined
    const account: ConnectionAccount = { id: verification.output.account.id }
    if (verification.output.account.email !== undefined) account.email = verification.output.account.email
    return account
  }

  async function setKey(input: { actor: string, key: string, name: string }): Promise<ConnectionInspection> {
    const actor = decisionActor(input.actor)
    const name = input.name
    const loaded = await currentDefinition(name)
    if (isFederatedProvider(loaded.provider)) throw federatedRefusal(name, loaded.provider)
    const bluesky = isBlueskyProvider(loaded.provider) ? loaded.provider : undefined
    if (!isApiKeyProvider(loaded.provider) && !bluesky) {
      throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_REQUEST({ connection: name, problem: "oauth-key" })
    }
    if (!API_KEY_PATTERN.test(input.key)) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_REQUEST({ problem: "api-key-format" })

    const connections = await getStore()
    const { owner, revision } = await claimMutationLease(name)
    let retainLease = false
    let quarantine = false
    try {
      const session = bluesky ? await createBlueskySession(blueskyContext, bluesky, input.key, AbortSignal.timeout(REFRESH_WAIT_MS)) : undefined
      const account: ConnectionAccount | undefined = session ? { handle: session.handle, id: session.did } : await verifyKey(name, loaded.provider, input.key)
      if (await wasForgotten(connections, name, revision)) throw connectionsErrorDiagnostics.CONNECTIONS_STATE_CONFLICT({ problem: "authorization" })
      const token: StoredToken = session
        ? { ...toStoredToken(now, await blueskyTokenResponse(session, now()), undefined, []), accountId: session.did, bluesky: { handle: session.handle, password: input.key, service: session.service }, grantId: randomToken() }
        : { accessToken: input.key, address: connectionAddress(loaded), accountId: account?.id, grantId: randomToken(), scopes: [], tokenType: "api-key" }
      const replacement = await replaceToken(connections, name, actor, revision, token)
      retainLease = true
      quarantine = true
      const timestamp = isoNow()
      await persistConnectedState(connections, {
        accountEmail: account?.handle ?? account?.email,
        accountId: account?.id,
        connectedAt: timestamp,
        name,
        ...(session ? { refreshedAt: timestamp } : {}),
        scopes: [],
      }, replacement.revision, "key")
      const inspection = await inspect(name)
      retainLease = false
      quarantine = false
      return inspection
    }
    catch (error) {
      if (retainLease && quarantine) await quarantineOnFailure(connections, name)
      retainLease &&= !await wasForgotten(connections, name)
      throw error
    }
    finally {
      if (!retainLease) await releaseOwnedLease(connections.refreshLeases, name, owner)
    }
  }

  async function list(): Promise<ConnectionInspection[]> {
    const names = await connectionNames()
    const entries = await Promise.all(names.map(async name => ({ loaded: await definition(name), name })))
    const statefulNames = entries.filter(entry => !isFederatedProvider(entry.loaded.provider)).map(entry => entry.name)
    let preloadedStates: Map<string, ConnectionState> | undefined
    if (statefulNames.length > 0) {
      let connections: ConnectionStore | undefined
      try {
        connections = await getStore()
      }
      catch {
        connections = undefined
      }
      if (connections?.state.getMany) {
        preloadedStates = new Map(Object.entries(await connections.state.getMany(statefulNames)))
      }
    }
    return await Promise.all(entries.map(({ loaded, name }) => inspectConnection(
      name,
      preloadedStates ? { hasState: true, loaded, state: preloadedStates.get(name) } : { loaded },
    )))
  }

  const legacyTool = legacyToolMatcher(definition)

  async function pendingCounts(): Promise<Record<string, number>> {
    const names = await connectionNames()
    const counts: Record<string, number> = Object.create(null)
    if (!names.length) return counts
    const { approvals } = await getStore()
    await approvals.recover(isoNow(), legacyTool)
    const stored = await approvals.pendingCounts(names)
    for (const name of names) counts[name] = Object.hasOwn(stored, name) ? stored[name]! : 0
    return counts
  }

  async function activity(input: { before?: string, name: string }): Promise<readonly EnvActivity[]> {
    await definition(input.name)
    const connections = await getStore()
    return await connections.bridge.activity(envContext(connections, input.name, "activity", "connections"), tokenKey(input.name), input.before)
  }

  async function approvals(input: { before?: string, name?: string, status?: ConnectionApprovalStatus } = {}): Promise<ConnectionApprovalPage> {
    const connections = await getStore()
    await connections.approvals.recover(isoNow(), legacyTool)
    return await connections.approvals.list(input)
  }

  async function approve(input: { actor: string, id: string }): Promise<{ approval: ConnectionApproval, result?: unknown }> {
    const decidedBy = decisionActor(input.actor)
    const connections = await getStore()
    const decidedAt = isoNow()
    const approval = await connections.approvals.transition(input.id, "pending", "approved", {
      decidedAt,
      decidedBy,
      executionExpiresAt: isoNow(APPROVAL_EXECUTION_TTL_MS),
      legacyTool,
    })
    if (!approval) {
      await connections.approvals.recover(decidedAt, legacyTool)
      throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_REQUEST({ approval: input.id, problem: "not-pending" })
    }
    const leaseAbort = new AbortController()
    const signal = AbortSignal.any([AbortSignal.timeout(APPROVAL_EXECUTION_TTL_MS), leaseAbort.signal])
    const heartbeat = setInterval(() => {
      void connections.approvals
        .renew(input.id, isoNow(APPROVAL_EXECUTION_TTL_MS))
        .then(active => { if (!active) leaseAbort.abort(connectionsErrorDiagnostics.CONNECTIONS_INVALID_APPROVAL({ problem: "lease-lost" })) })
        .catch((error: unknown) => leaseAbort.abort(error))
    }, APPROVAL_EXECUTION_TTL_MS / 3)
    const providerExecution = { dispatched: false, rejected: false }
    try {
      const stored = v.parse(approvalInputSchema, approval.input)
      const loaded = await currentDefinition(approval.name)
      const context: CallContext = {
        transport: createConnectionTransport(approval.name, loaded, fetchProvider, scheduler),
        actor: approval.actor,
        approved: true,
        approvedGrantId: stored.grantId,
        checkDeadline: stored.kind === "fetch" && stored.tool ? () => checkToolDeadline(approval.createdAt, now) : undefined,
        approvedTool: stored.kind === "fetch" ? { createdAt: approval.createdAt, schemaHash: stored.schemaHash, tool: stored.tool } : undefined,
        inherited: stored.inherited,
        providerExecution,
        definition: loaded,
        name: approval.name,
        options: {
          traceId: approval.traceId,
          invocationId: approval.invocationId,
        },
      }
      let result: unknown
      if (stored.kind === "fetch") {
        if (Date.parse(decidedAt) >= approval.createdAt.getTime() + TOOL_APPROVAL_TTL_MS && isMcpEndpoint(loaded.provider.mcp, stored.url) && mcpToolName(stored.method, stored.body) !== undefined) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_APPROVAL({ problem: "tool" })
        const { body, headers, method, redirect } = stored
        const response = await callFetch(context, stored.url, { body, headers, method, redirect, signal })
        result = stored.tool ? context.approvedTool?.result : response && { status: response.status }
      }
      else result = await callMethod(context, approval.action, stored.input, signal)
      const executed = await connections.approvals.transition(input.id, "approved", "executed")
      if (!executed) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_APPROVAL({ problem: "lease-lost" })
      return result === undefined ? { approval: executed } : { approval: executed, result }
    }
    catch (error) {
      const uncertain = providerExecution.dispatched && (signal.aborted || !providerExecution.rejected)
      const failure = uncertain
        ? connectionsErrorDiagnostics.CONNECTIONS_EXECUTION_UNKNOWN({ approval: input.id })
        : error
      const code = isConnectionError(failure) ? failure.code : "CONNECTIONS_REQUEST_FAILED"
      await connections.approvals.transition(input.id, "approved", "failed", { error: code }).catch(() => undefined)
      throw failure
    }
    finally {
      clearInterval(heartbeat)
    }
  }

  async function deny(input: { actor: string, id: string }): Promise<ConnectionApproval> {
    const decidedBy = decisionActor(input.actor)
    const approval = await (await getStore()).approvals.transition(input.id, "pending", "denied", {
      decidedAt: isoNow(),
      decidedBy,
    })
    if (!approval) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_REQUEST({ approval: input.id, problem: "not-pending" })
    return approval
  }

  async function exportChatGPT(input: { actor: string, name: string }): Promise<ChatGPTTransfer> {
    await requireChatGPT(input.name)
    const connections = await getStore()
    const { owner } = await claimMutationLease(input.name)
    try {
      const state = await requireConnected(input.name)
      const current = await connections.secrets.read(tokenKey(input.name))
      if (!current) throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONNECTED({ connection: input.name })
      const token = parseToken(current.value, input.name)
      if (!token.chatgpt || !token.refreshToken || !token.accountId || !token.expiresAt) throw connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ connection: input.name })
      const credential: ChatGPTTransfer = {
        version: 1, issuer: chatgptIssuer, client_id: token.chatgpt.clientId, subject: token.accountId,
        email: state.accountEmail, access_token: token.accessToken, refresh_token: token.refreshToken,
        id_token: token.chatgpt.idToken, token_type: "Bearer", scopes: token.scopes,
        expires_at: token.expiresAt, ext_agent_host_id: await hostId(),
      }
      if (new TextEncoder().encode(JSON.stringify(credential)).byteLength > 60 * 1024) throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_TRANSFER()
      const cleared = await replaceToken(connections, input.name, input.actor, current.revision ?? null, { transferred: true })
      if (!await setStatus(input.name, { status: "reauth_required" }, cleared.revision, state)) throw connectionsErrorDiagnostics.CONNECTIONS_STATE_CONFLICT({ problem: "authorization" })
      return credential
    }
    finally { await releaseOwnedLease(connections.refreshLeases, input.name, owner) }
  }

  async function importChatGPT(input: { actor: string, name: string, credential: unknown }): Promise<ConnectionInspection> {
    const { loaded } = await requireChatGPT(input.name)
    const parsed = v.safeParse(chatgptTransferSchema, input.credential)
    if (!parsed.success) throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_TRANSFER()
    const credential = parsed.output
    let issuedAt: number
    try {
      const { decodeJwt } = await import("jose")
      const claims = decodeJwt(credential.id_token)
      if (typeof claims.iat !== "number" || !Number.isFinite(claims.iat) || claims.iat * 1000 > now() + 5000) throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_IDENTITY()
      issuedAt = claims.iat * 1000
    }
    catch { throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_IDENTITY() }
    const { verifyChatGPTIdentity } = await import("./internal/chatgpt-identity.ts")
    const account = await verifyChatGPTIdentity({ clientId: credential.client_id, idToken: credential.id_token, subject: credential.subject, request, now: issuedAt })
    await hostId()
    const connections = await getStore()
    const { owner, revision } = await claimMutationLease(input.name)
    let releaseLease = true
    try {
      const state = await connections.state.get(input.name)
      if (state?.status === "connected" || state?.chatgpt && (state.chatgpt.clientId !== credential.client_id || state.accountId !== account.id)) throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_TRANSFER()
      const response = await tokenRequest(await oauthClient(loaded, input.name, { chatgptClientId: credential.client_id }), {
        grant_type: "refresh_token", refresh_token: credential.refresh_token,
      }, AbortSignal.timeout(REFRESH_WAIT_MS), () => { releaseLease = false }, () => { releaseLease = true }, input.name)
      releaseLease = false
      if (response.id_token) await verifyChatGPTIdentity({ clientId: credential.client_id, idToken: response.id_token, subject: account.id, request, now: now() })
      const token = toStoredToken(now, response, {
        accountId: account.id, grantId: randomToken(), accessToken: credential.access_token,
        refreshToken: credential.refresh_token, scopes: credential.scopes, tokenType: "Bearer",
        chatgpt: { clientId: credential.client_id, idToken: credential.id_token },
      })
      const replacement = await replaceToken(connections, input.name, input.actor, revision, token)
      const timestamp = isoNow()
      await persistConnectedState(connections, {
        name: input.name, accountId: account.id, accountEmail: account.email,
        chatgpt: { clientId: credential.client_id, expiresAt: token.expiresAt }, scopes: token.scopes,
        connectedAt: timestamp, refreshedAt: timestamp,
      }, replacement.revision, "authorization")
      releaseLease = true
      return await inspect(input.name)
    }
    finally { if (releaseLease || await wasForgotten(connections, input.name, revision)) await releaseOwnedLease(connections.refreshLeases, input.name, owner) }
  }

  async function chatgptModels(input: { actor: string, name: string }): Promise<Array<{ id: string, name: string }>> {
    const { loaded, provider } = await requireChatGPT(input.name)
    const api = provider.api
    const connections = await getStore()
    return await useConnectedToken(connections, { actor: input.actor, name: input.name, operation: "models" }, async (secretValue, revision) => {
      let token = parseToken(secretValue, input.name)
      await requireAddress(input.name, loaded, token)
      if (expiresSoon(token)) {
        token = await refresh(input.name, loaded, token, false, revision)
        await requireAddress(input.name, loaded, token)
      }
      if (!chatgptScopes.every(scope => token.scopes.includes(scope))) throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_PERMISSION()
      const response = await request(`${api}/models`, { headers: { authorization: `Bearer ${token.accessToken}` }, redirect: "error", signal: AbortSignal.timeout(30_000) })
      const catalog = v.safeParse(v.object({ models: v.array(v.object({ slug: v.string(), display_name: v.string(), visibility: v.string() })) }), await response.json().catch(() => undefined))
      if (!response.ok || !catalog.success) throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ action: "models", status: response.status })
      return catalog.output.models.filter(model => model.visibility === "list").map(model => ({ id: model.slug, name: model.display_name }))
    })
  }

  const useChatGPT: UseChatGPTCredential = async (name, input, use) => {
    input.signal?.throwIfAborted()
    const actor = callerActor({ access: input.access })
    const inherited = callerInheritedActors({ access: input.access })
    const { loaded, provider } = await requireChatGPT(name)
    if (decide({ action: "inference", actor, definition: loaded, inherited, highRisk: false, write: false }) !== "allow") {
      await recordActivity(name, actor, "inference", input).catch(() => undefined)
      throw connectionsErrorDiagnostics.CONNECTIONS_DENIED({ connection: name, actor, action: "inference" })
    }
    const connections = await getStore()
    return await useConnectedToken(connections, { actor, name, operation: "inference", options: input }, async (secretValue, revision) => {
      let token = parseToken(secretValue, name)
      if (!token.chatgpt) throw connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ connection: name })
      if (expiresSoon(token)) token = await refresh(name, loaded, token, false, revision)
      if (!chatgptScopes.every(scope => token.scopes.includes(scope))) throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_PERMISSION()
      if (!token.expiresAt || token.expiresAt <= now()) throw connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ connection: name })
      input.signal?.throwIfAborted()
      return await use({ accessToken: token.accessToken, expiresAt: token.expiresAt, api: provider.api,
        clientInfo: { name: provider.appName, title: provider.appName, version: provider.appVersion } })
    })
  }

  const runtime: ConnectionsRuntime = {
    activity, approvals, approve, authorize,
    client: buildClient, complete, definition, deny,
    inspect, list, pendingCounts, pendingSignIn,
    async forget(input) {
      return { confirmed: await disconnect(input, "forget") }
    },
    async forgetAll(input) {
      const actor = decisionActor(input.actor)
      return await forgetAll(await getStore(), { definition: currentDefinition, forget: (name, definition) => disconnect({ actor, name }, "forget", { definition }) })
    },
    async revoke(input) {
      await disconnect(input, "revoke")
      return await inspect(input.name)
    },
    async rotateKey() {
      const store = await getStore()
      if (!store.rotate) throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "rotation" })
      return await store.rotate()
    },
    setKey,
    status,
  }
  registerChatGPTCredentialUse(runtime, useChatGPT)
  registerChatGPTTransfers(runtime, { export: exportChatGPT, import: importChatGPT, models: chatgptModels })
  registerRuntimeApprovalSummaries(runtime, { approvals: runtime.approvals, getStore, isoNow, legacyTool })
  return runtime
}

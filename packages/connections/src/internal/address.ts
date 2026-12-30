/**
 * A stored credential belongs to the address that the Connection Definition had when the person
 * connected. The address is sealed with the credential, with every URL written in one way. It has an
 * issuer only for a provider with discovery: a declared token endpoint already says where to go. A
 * started sign-in carries a fingerprint of the address in its PKCE verifier, which is sealed too, so it
 * finishes only where it started.
 */
import { isApiKeyProvider } from "../api-key.ts"
import { isBlueskyProvider } from "../bluesky.ts"
import { isChatGPTProvider } from "../chatgpt.ts"
import { connectionsErrorDiagnostics } from "../error-diagnostics.ts"
import { isFederatedProvider } from "../federated.ts"
import { connectionOrigins, isMcpEndpoint } from "../transport.ts"
import { requireBlueskyBinding } from "./bluesky-session.ts"
import { codeChallenge, randomToken } from "./oauth-crypto.ts"
import { normalizedIssuer, withoutTrailingSlash } from "./oauth-discovery.ts"
import { isDiscovered, resolveValue, toStoredToken } from "./runtime-helpers.ts"

import type { ConnectionDefinition, ConnectionTokenResponse } from "../types.ts"
import type { ConnectionAddress, OAuthClient, StoredToken } from "./runtime-helpers.ts"

function oauthProvider({ provider }: ConnectionDefinition) {
  return isApiKeyProvider(provider) || isBlueskyProvider(provider) || isChatGPTProvider(provider) || isFederatedProvider(provider) ? undefined : provider
}

export function connectionAddress(definition: ConnectionDefinition, discovered = false): ConnectionAddress | undefined {
  const { provider } = definition
  const oauth = oauthProvider(definition)
  if (!oauth && !isApiKeyProvider(provider)) return
  return {
    authorizationOrigin: oauth?.authorizationEndpoint && new URL(oauth.authorizationEndpoint).origin,
    issuer: oauth?.mcp && (discovered || isDiscovered(oauth)) ? normalizedIssuer(new URL(oauth.issuer ?? "/", oauth.mcp).href) : undefined,
    mcp: provider.mcp && withoutTrailingSlash(new URL(provider.mcp).href),
    origins: [...connectionOrigins(definition)].sort(),
    revocationOrigin: oauth?.revocationEndpoint && new URL(oauth.revocationEndpoint).origin,
    tokenEndpoint: oauth?.tokenEndpoint && new URL(oauth.tokenEndpoint).href,
  }
}

type Destination = Pick<OAuthClient, "issuer" | "tokenEndpoint" | "revocationEndpoint">

export function grantAddress(definition: ConnectionDefinition, client: OAuthClient) {
  const address = connectionAddress(definition, !!client.issuer)
  if (!address) return
  return {
    ...address,
    clientId: client.clientId,
    resolvedIssuer: client.issuer && normalizedIssuer(client.issuer),
    resolvedTokenEndpoint: new URL(client.tokenEndpoint).href,
    revocationOrigin: client.revocationEndpoint && new URL(client.revocationEndpoint).origin,
  }
}

export function sameServer(address: ConnectionAddress | undefined, client: Destination) {
  return !address || (address.resolvedIssuer === (client.issuer && normalizedIssuer(client.issuer))
    && address.resolvedTokenEndpoint === new URL(client.tokenEndpoint).href)
}

export function sameGrant(address: ConnectionAddress | undefined, client: OAuthClient) {
  return sameServer(address, client) && (!address || address.clientId === client.clientId)
}

/** Legacy credentials follow the current address within the same credential kind. */
export function belongsTo(definition: ConnectionDefinition, { address, bluesky, chatgpt, tokenType }: Pick<StoredToken, "address" | "bluesky" | "chatgpt" | "tokenType">, url?: string): boolean {
  if (isBlueskyProvider(definition.provider) !== (bluesky !== undefined)) return false
  if (isChatGPTProvider(definition.provider) !== (chatgpt !== undefined)) return false
  if (isApiKeyProvider(definition.provider) !== (tokenType === "api-key")) return false
  if (!address) return true
  const current = connectionAddress(definition, !!address.resolvedIssuer && typeof oauthProvider(definition)?.clientId === "function")
  return current !== undefined
    && (!current.issuer || current.issuer === address.issuer)
    && (!current.issuer || !oauthProvider(definition)?.issuer || current.issuer === address.resolvedIssuer)
    && current.tokenEndpoint === address.tokenEndpoint
    && (!address.mcp || !current.mcp || isMcpEndpoint(address.mcp, current.mcp))
    && (!url || address.mcp !== undefined || !isMcpEndpoint(current.mcp, url))
    && (!url || address.origins.includes(new URL(url).origin))
}

/** A new sign-in can inherit a refresh token only for the same set of destinations. */
export function canInheritGrant(definition: ConnectionDefinition, token: StoredToken, client: OAuthClient): boolean {
  if (!belongsTo(definition, token)) return false
  if (!token.address) return true
  const current = grantAddress(definition, client)
  return current !== undefined
    && sameGrant(token.address, client)
    && current.revocationOrigin === token.address.revocationOrigin
    && current.authorizationOrigin === token.address.authorizationOrigin
    && current.issuer === token.address.issuer
    && current.mcp === token.address.mcp
    && current.origins.length === token.address.origins.length
    && current.origins.every((origin, index) => origin === token.address?.origins[index])
}

export function signInToken(now: () => number, loaded: ConnectionDefinition, provider: OAuthClient, response: ConnectionTokenResponse, previous?: StoredToken): StoredToken {
  const token = toStoredToken(now, response, previous, isChatGPTProvider(loaded.provider) ? [] : [
    ...new Set([...(provider.identityScopes ?? []), ...(loaded.scopes ?? [])]),
  ])
  if (!response.refresh_token && token.client?.id !== (provider.registered ? provider.clientId : undefined)) delete token.refreshToken
  if (provider.registered) token.client = { id: provider.clientId, key: provider.registered, ...(provider.clientSecret ? { secret: provider.clientSecret } : {}) }
  else delete token.client
  token.address = grantAddress(loaded, provider)
  return token
}

export async function requireAddress(name: string, definition: ConnectionDefinition, token: StoredToken, url?: string): Promise<void> {
  await requireBlueskyBinding(name, definition.provider, token.bluesky)
  if (!belongsTo(definition, token, url)) {
    throw connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ apiKey: isApiKeyProvider(definition.provider), connection: name, problem: "address" })
  }
}

async function fingerprint(definition: ConnectionDefinition, discovered: boolean): Promise<string> {
  return await codeChallenge(JSON.stringify(connectionAddress(definition, discovered) ?? {}))
}

export async function signInVerifier(definition: ConnectionDefinition, client: OAuthClient): Promise<string> {
  const address = grantAddress(definition, client)
  const destination = await codeChallenge(JSON.stringify(address ?? {}))
  const implicitPath = address?.resolvedIssuer && address.resolvedIssuer !== address.issuer
  return `${randomToken()}.${await fingerprint(definition, !!address?.resolvedIssuer)}.${destination.slice(0, 32)}${implicitPath ? ".path" : address?.resolvedIssuer ? ".root" : ""}`
}

/** A verifier from an earlier release has no fingerprint and lasts ten minutes. */
export async function startedAt(definition: ConnectionDefinition, verifier: string): Promise<boolean> {
  const [, started, , discovery] = verifier.split(".")
  if (discovery === "path" && oauthProvider(definition)?.issuer) return false
  return !started || started === await fingerprint(definition, !!discovery)
}

export async function matchesPendingClient(definition: ConnectionDefinition, url: string, registeredId?: string) {
  const provider = oauthProvider(definition)
  if (!provider) return isChatGPTProvider(definition.provider)
  const declared = await resolveValue(provider.clientId)
  return new URL(url).searchParams.get("client_id") === (declared || registeredId)
}

export async function startedWith(definition: ConnectionDefinition, client: OAuthClient, verifier: string) {
  const destination = verifier.split(".")[2]
  return !destination || destination === (await codeChallenge(JSON.stringify(grantAddress(definition, client) ?? {}))).slice(0, 32)
}

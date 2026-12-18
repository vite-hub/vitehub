/**
 * Workload identity federation for `anthropic()` and `openai()`. The gateway API key is a resolver that exchanges an
 * OIDC identity token for a short-lived provider access token, so the app stores no provider key.
 *
 * - Each gateway keeps its access token until shortly before it expires. Concurrent calls share one exchange.
 * - It never keeps the identity token or a failed exchange. A caller that aborts stops waiting, and the exchange
 *   continues for the other callers.
 * - Errors name the provider and the HTTP status. They never hold a token or a response body.
 * - Without `identityToken`, it reads the Vercel runtime OIDC token, then `VERCEL_OIDC_TOKEN`.
 */
import { abortable } from "@vite-hub/internal/abort"
import { isRecord } from "@vite-hub/internal/object"
import { readVercelRuntimeOidcToken } from "@vite-hub/internal/runtime/vercel-oidc"
import { resolveAiGatewaySecret } from "./definition.ts"
import { gatewayDiagnostics } from "./diagnostics.ts"
import { readAiGatewayEnv } from "./env.ts"

import type { AiGatewayContext, AiGatewaySecret } from "./types.ts"

/** Returns an OIDC identity token (a JWT), such as `() => env.OIDC.getToken()` for a Cloudflare `oidc_tokens` binding. */
export type AiGatewayIdentityToken = () => string | Promise<string>

/** The IDs of an Anthropic federation rule. Read the Anthropic workload identity federation docs. */
export interface AnthropicFederation {
  /** The Anthropic organization ID. */
  organizationId: string
  /** The federation rule ID, such as `fdrl_...`. */
  federationRuleId: string
  /** The service account ID, such as `svac_...`. */
  serviceAccountId?: string
  /** The workspace ID, such as `wrkspc_...`. Required when the rule is enabled for more than one workspace. */
  workspaceId?: string
  /** Returns the identity token. Default: the Vercel OIDC token of the running Function. */
  identityToken?: AiGatewayIdentityToken
}

/** The IDs of an OpenAI workload identity provider. Read the OpenAI workload identity federation docs. */
export interface OpenAIFederation {
  /** The identity provider ID that OpenAI gives the issuer. */
  identityProviderId: string
  /** The service account ID that the mapping targets. */
  serviceAccountId: string
  /** Returns the identity token. Default: the Vercel OIDC token of the running Function. */
  identityToken?: AiGatewayIdentityToken
}

type FederationProvider = "anthropic" | "openai"

interface TokenExchange {
  provider: FederationProvider
  url: string
  body: (identityToken: string) => Record<string, string>
}

const renewMarginSeconds = 60

// SAFETY: The environment holds a string or a sealed secret for this field, which resolveAiGatewaySecret accepts.
const vercelEnvToken = (async (context: AiGatewayContext) => await readAiGatewayEnv(context, "vercel", "oidcToken")) as AiGatewaySecret

function requireIds(provider: FederationProvider, federation: unknown, names: readonly string[]): void {
  if (!isRecord(federation) || names.some(name => typeof federation[name] !== "string" || !federation[name])) {
    throw gatewayDiagnostics.GATEWAYS_R0001({ message: `[vitehub] ${provider}({ federation }) needs ${names.join(" and ")} as non-empty strings.` })
  }
}

function exchangeApiKey({ provider, url, body }: TokenExchange, identityToken: AiGatewayIdentityToken | undefined): AiGatewaySecret {
  const identity: AiGatewaySecret = identityToken ?? (async context => await readVercelRuntimeOidcToken() ?? await resolveAiGatewaySecret(vercelEnvToken, context))
  let cached: { renewAt: number, token: string } | undefined
  let pending: Promise<string> | undefined
  async function exchange(context: AiGatewayContext): Promise<string> {
    const assertion = await resolveAiGatewaySecret(identity, context.env ? { env: context.env } : {}).catch(() => undefined)
    if (!assertion) throw gatewayDiagnostics.GATEWAYS_FEDERATION_TOKEN_MISSING({ provider })
    const response = await fetch(url, { body: JSON.stringify(body(assertion)), headers: { "content-type": "application/json" }, method: "POST", redirect: "error" }).catch(() => undefined)
    if (!response) throw gatewayDiagnostics.GATEWAYS_FEDERATION_EXCHANGE_FAILED({ provider })
    const result: unknown = response.ok ? await response.json().catch(() => undefined) : undefined
    if (!isRecord(result) || typeof result.access_token !== "string" || !result.access_token.trim()) {
      throw gatewayDiagnostics.GATEWAYS_FEDERATION_EXCHANGE_FAILED({ provider, status: response.status })
    }
    const lifetime = typeof result.expires_in === "number" && result.expires_in > 0 ? result.expires_in : 0
    cached = { renewAt: Date.now() + (lifetime - renewMarginSeconds) * 1000, token: result.access_token }
    return result.access_token
  }
  return async (context) => {
    if (cached && Date.now() < cached.renewAt) return cached.token
    const shared = pending ??= exchange(context).finally(() => {
      pending = undefined
    })
    return await abortable(context.abortSignal, `[vitehub] The ${provider} token exchange was aborted.`, () => shared)
  }
}

/** An API key resolver that exchanges an identity token for an Anthropic access token. */
export function anthropicFederationKey(federation: AnthropicFederation): AiGatewaySecret {
  requireIds("anthropic", federation, ["organizationId", "federationRuleId"])
  const { federationRuleId, identityToken, organizationId, serviceAccountId, workspaceId } = federation
  return exchangeApiKey({
    provider: "anthropic",
    url: "https://api.anthropic.com/v1/oauth/token",
    body: assertion => ({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
      federation_rule_id: federationRuleId,
      organization_id: organizationId,
      ...(serviceAccountId ? { service_account_id: serviceAccountId } : {}),
      ...(workspaceId ? { workspace_id: workspaceId } : {}),
    }),
  }, identityToken)
}

/** An API key resolver that exchanges an identity token for an OpenAI access token. */
export function openaiFederationKey(federation: OpenAIFederation): AiGatewaySecret {
  requireIds("openai", federation, ["identityProviderId", "serviceAccountId"])
  const { identityProviderId, identityToken, serviceAccountId } = federation
  return exchangeApiKey({
    provider: "openai",
    url: "https://auth.openai.com/oauth/token",
    body: subjectToken => ({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: subjectToken,
      subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
      identity_provider_id: identityProviderId,
      service_account_id: serviceAccountId,
    }),
  }, identityToken)
}

import * as v from "valibot"

import type { createRemoteJWKSet } from "jose"

import { connectionsErrorDiagnostics } from "../error-diagnostics.ts"
import { chatgptDynamicClientId, chatgptIssuer, chatgptResource, chatgptScopes } from "./chatgpt-constants.ts"
import type { ConnectionAccount } from "../types.ts"

export { chatgptDynamicClientId, chatgptIssuer, chatgptResource, chatgptScopes }

const identities = new WeakMap<typeof fetch, ReturnType<typeof createRemoteJWKSet>>()
const identitySchema = v.object({
  sub: v.pipe(v.string(), v.minLength(1)),
  email: v.optional(v.pipe(v.string(), v.minLength(1))),
})

/** Validate identity before a new grant can replace a saved ChatGPT account. */
export async function verifyChatGPTIdentity(input: {
  clientId: string
  idToken: string | undefined
  nonce?: string
  now: number
  request: typeof fetch
  subject?: string
}): Promise<ConnectionAccount> {
  try {
    if (!input.idToken || input.idToken.length > 65_536) throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_IDENTITY()
    const { createRemoteJWKSet: createJwks, customFetch, jwtVerify } = await import("jose")
    let jwks = identities.get(input.request)
    if (!jwks) {
      jwks = createJwks(new URL(`${chatgptIssuer}/.well-known/jwks.json`), {
        [customFetch]: input.request,
        timeoutDuration: 10_000,
      })
      identities.set(input.request, jwks)
    }
    const { payload } = await jwtVerify(input.idToken, jwks, {
      issuer: chatgptIssuer,
      audience: input.clientId,
      requiredClaims: ["sub", "exp", "iat", ...(input.nonce === undefined ? [] : ["nonce"])],
      currentDate: new Date(input.now),
      clockTolerance: 5,
    })
    if (typeof payload.iat !== "number" || payload.iat * 1000 > input.now + 5000) throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_IDENTITY()
    if (input.nonce !== undefined && (payload.nonce !== input.nonce || !input.nonce)) throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_IDENTITY()
    if ((Array.isArray(payload.aud) && payload.aud.length > 1 || payload.azp !== undefined) && payload.azp !== input.clientId) throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_IDENTITY()
    const identity = v.parse(identitySchema, payload)
    if (input.subject !== undefined && identity.sub !== input.subject) throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_IDENTITY()
    return { id: identity.sub, ...(identity.email === undefined ? {} : { email: identity.email }) }
  }
  catch {
    throw connectionsErrorDiagnostics.CONNECTIONS_CHATGPT_IDENTITY()
  }
}

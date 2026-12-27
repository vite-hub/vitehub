/**
 * Shared ChatGPT OAuth endpoint constants kept separate from `chatgpt-identity.ts` so callers that only read provider
 * metadata or build authorization requests never pull `jose` into their static module graph.
 */
export const chatgptIssuer = "https://auth.openai.com"
export const chatgptResource = "https://api.openai.com/v1"
export const chatgptScopes = ["openid", "profile", "email", "offline_access", "resource.invoke", "chatgpt.tokens.use.direct"] as const
export const chatgptDynamicClientId = "dynamic_agent_client"

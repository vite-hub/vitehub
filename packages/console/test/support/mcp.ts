import { createHash, randomBytes } from "node:crypto"

import { betterAuth } from "better-auth"
import { drizzleAdapter } from "better-auth/adapters/drizzle"
import { organization } from "better-auth/plugins"
import { authSqliteSchema } from "vite-hub/auth/schema"
import { mcpOAuth } from "vite-hub/auth/mcp"
import { expect } from "vitest"

import { consoleSchema } from "../../src/projects.ts"
import { cookieHeader, jsonPost } from "./auth.ts"

import type { H3Event } from "h3"
import type { McpOAuthAuth } from "vite-hub/auth/mcp"
import type { McpToolDefinition } from "vite-hub/mcp"

export type McpTestAuth = McpOAuthAuth & { handler: (request: Request) => Promise<Response> }

export function loadConsoleMcpTools(): Record<string, McpToolDefinition> {
  return Object.fromEntries(
    Object.entries(import.meta.glob<McpToolDefinition>("../../server/mcp/tools/*.ts", { eager: true, import: "default" }))
      .map(([file, tool]) => [file.replace(/^.*\/(.*)\.ts$/, "$1"), tool]),
  )
}

export function createMcpOAuthHarness(db: object, origin: string, resource: string, redirect = "http://127.0.0.1:53682/callback") {
  const auth = betterAuth({
    baseURL: origin,
    database: drizzleAdapter(db, { provider: "sqlite", schema: { ...authSqliteSchema, ...consoleSchema } }),
    emailAndPassword: { enabled: true },
    plugins: [organization({ creatorRole: "owner" }), ...mcpOAuth({ loginPage: "/oauth", resource })],
    secret: "test-secret-at-least-32-bytes-long",
  }) as unknown as McpTestAuth

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    auth.handler(jsonPost(`${origin}/api/auth${path}`, body, { origin, ...headers }))

  async function signUp(names: readonly string[]): Promise<Record<string, string>> {
    const ids: Record<string, string> = {}
    for (const name of names) {
      const response = await post("/sign-up/email", { email: `${name}@example.com`, name, password: "test-password-123" })
      ids[name] = (await response.json() as { user: { id: string } }).user.id
    }
    return ids
  }

  async function signInAgent(email: string): Promise<string> {
    const registration = await post("/oauth2/register", { client_name: "Claude Code", redirect_uris: [redirect], token_endpoint_auth_method: "none" })
    const { client_id } = await registration.json() as { client_id: string }
    const verifier = randomBytes(32).toString("base64url")
    const challenge = createHash("sha256").update(verifier).digest("base64url")
    const query = new URLSearchParams({
      client_id,
      code_challenge: challenge,
      code_challenge_method: "S256",
      redirect_uri: redirect,
      resource,
      response_type: "code",
      scope: "openid profile email offline_access",
      state: "s",
    })
    const login = new URL((await auth.handler(new Request(`${origin}/api/auth/oauth2/authorize?${query}`))).headers.get("location") ?? "", origin)
    expect(login.pathname).toBe("/oauth")
    const signedIn = await post("/sign-in/email", { email, oauth_query: login.search.slice(1), password: "test-password-123" })
    const consent = new URL((await signedIn.json() as { url: string }).url, origin)
    expect(consent.pathname).toBe("/oauth")
    const answer = await post("/oauth2/consent", { accept: true, oauth_query: consent.search.slice(1) }, { cookie: cookieHeader(signedIn) })
    const code = new URL((await answer.json() as { url: string }).url).searchParams.get("code") ?? ""
    const token = await auth.handler(new Request(`${origin}/api/auth/oauth2/token`, {
      body: new URLSearchParams({ client_id, code, code_verifier: verifier, grant_type: "authorization_code", redirect_uri: redirect, resource }),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      method: "POST",
    }))
    expect(token.status).toBe(200)
    return (await token.json() as { access_token: string }).access_token
  }

  return { auth, post, signUp, signInAgent }
}

export async function callMcpJsonRpc<T>(
  server: (event: H3Event) => Promise<Response>,
  url: string,
  method: string,
  params?: unknown,
  token?: string,
) {
  const req = new Request(url, {
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) }),
    headers: {
      "accept": "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": "2025-11-25",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    method: "POST",
  })
  const response = await server({ req, url: new URL(req.url) } as unknown as H3Event)
  return { response, body: response.status === 200 ? await response.json() as T : undefined }
}

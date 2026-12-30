import { mcpErrorDiagnostics } from "./error-diagnostics.ts"

import type { H3Event } from "h3"
import type { McpAgentCaller, McpToolCaller } from "./index.ts"

/** Options of {@link appMcp}. */
export interface AppMcpOptions {
  /** Expose only these tools, by their name on the server. Default: every tool that the Invoker may call. */
  tools?: readonly string[]
}

/** The part of the Agent Capability context that {@link appMcp} reads. */
export interface AppMcpContext {
  /** The Invoker of the run. Its Auth user, `meta.authUserId`, becomes the caller of the tools. */
  invoker: McpAgentCaller["invoker"]
  /** The Agent, when the host knows its name. */
  agentIdentity?: { readonly name: string }
  /** The request that started the run, when there is one. */
  request?: Request & Partial<Pick<H3Event["req"], "runtime" | "waitUntil">>
  /** The host capabilities of the run. {@link appMcp} reads the current Auth user through `auth.user(invoker)`. */
  capabilities?: Readonly<Record<string, unknown>>
  /** Keeps background work of the run alive when the run has no request. */
  waitUntil?: (promise: Promise<unknown>) => void
}

/** The MCP server config that {@link appMcp} gives to `mcp({ servers })`. */
export interface AppMcpServerConfig {
  transport: {
    type: "http"
    url: string
    fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>
  }
  /** Connect with MCP `2026-07-28` discovery, which the app MCP server always answers. */
  protocolVersionDiscovery: true
  tools?: readonly string[]
}

interface AuthUserReader {
  user: (invoker: McpAgentCaller["invoker"]) => Promise<Record<string, unknown> | null | undefined>
}

function isAuthUserReader(value: unknown): value is AuthUserReader {
  return typeof value === "object" && value !== null && typeof (value as { user?: unknown }).user === "function"
}

function banned(user: Record<string, unknown>): boolean {
  if (user.banned !== true) return false
  const expires = user.banExpires
  const until = expires instanceof Date ? expires.getTime() : typeof expires === "string" || typeof expires === "number" ? new Date(expires).getTime() : Number.NaN
  return Number.isNaN(until) || until > Date.now()
}

async function appMcpCaller(context: AppMcpContext): Promise<McpToolCaller | undefined> {
  const { invoker } = context
  const auth = context.capabilities?.auth
  if (!isAuthUserReader(auth)) return undefined
  const user = await auth.user(invoker)
  if (!user || typeof user.id !== "string" || !user.id || banned(user)) return undefined
  return {
    user: { ...user, id: user.id },
    scopes: [],
    clientId: undefined,
    clientName: context.agentIdentity?.name,
    agent: { name: context.agentIdentity?.name, invoker },
  }
}

function inProcessRequest(input: string | URL | Request, init: RequestInit | undefined, context: AppMcpContext): ConstructorParameters<typeof H3Event>[0] {
  const outer = context.request
  const waitUntil = outer?.waitUntil ? outer.waitUntil.bind(outer) : context.waitUntil
  return Object.assign(new Request(input, init), {
    ...(outer?.runtime ? { runtime: outer.runtime } : {}),
    ...(waitUntil ? { waitUntil } : {}),
  })
}

/**
 * The app MCP server, the tools of `server/mcp/tools/`, as a server of `mcp({ servers })` from `vite-hub/agent`. The
 * Agent calls the tools in the same process, with no HTTP request and no access token. For each request, it reads the
 * current Auth user of the Invoker again through `auth.user(invoker)` of `vite-hub/auth/agent`, and `resolveCaller` of
 * `server/mcp.ts` still maps it. An Invoker without an Auth user, a deleted or banned user, or an app without Auth calls
 * as anonymous: when the server checks tokens, it gets only the tools with `access: "public"`.
 */
export function appMcp(options: AppMcpOptions = {}): (context: AppMcpContext) => Promise<AppMcpServerConfig> {
  return async (context) => {
    const [{ default: handler }, { H3Event }] = await Promise.all([import("#vitehub/mcp/handler"), import("nitro/h3")])
    if (!handler) throw mcpErrorDiagnostics.MCP_APP_SERVER_MISSING()
    const origin = context.request ? new URL(context.request.url).origin : "http://localhost"
    return {
      transport: {
        type: "http",
        url: new URL(handler.route, origin).href,
        fetch: async (input, init) => await handler.serveInProcess(new H3Event(inProcessRequest(input, init, context)), await appMcpCaller(context)),
      },
      protocolVersionDiscovery: true,
      ...(options.tools ? { tools: options.tools } : {}),
    }
  }
}

import { H3Event } from "h3"

import { mcpErrorDiagnostics } from "./error-diagnostics.ts"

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
}

/** The MCP server config that {@link appMcp} gives to `mcp({ servers })`. */
export interface AppMcpServerConfig {
  transport: {
    type: "http"
    url: string
    fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>
  }
  tools?: readonly string[]
}

/** The MCP caller of an Agent run: the Auth user of the Invoker, or `undefined` when the Invoker has no Auth user. */
function appMcpCaller(context: AppMcpContext): McpToolCaller | undefined {
  const { invoker } = context
  const userId = invoker.meta?.authUserId
  if (typeof userId !== "string" || !userId) return undefined
  return {
    user: { id: userId, ...(invoker.email ? { email: invoker.email.address } : {}), ...(invoker.label ? { name: invoker.label } : {}) },
    scopes: [],
    clientId: undefined,
    clientName: context.agentIdentity?.name,
    agent: { name: context.agentIdentity?.name, invoker },
  }
}

function inProcessRequest(input: string | URL | Request, init: RequestInit | undefined, outer: AppMcpContext["request"]): ConstructorParameters<typeof H3Event>[0] {
  return Object.assign(new Request(input, init), {
    ...(outer?.runtime ? { runtime: outer.runtime } : {}),
    ...(outer?.waitUntil ? { waitUntil: outer.waitUntil.bind(outer) } : {}),
  })
}

/**
 * The app MCP server, the tools of `server/mcp/tools/`, as a server of `mcp({ servers })` from `vite-hub/agent`. The
 * Agent calls the tools in the same process, with no HTTP request and no access token. The caller of the tools is the
 * Auth user of the Invoker, which `authenticated()` of `vite-hub/auth/agent` records, and `resolveCaller` of
 * `server/mcp.ts` still maps it. An Invoker without an Auth user calls as anonymous: when the server checks tokens, it
 * gets only the tools with `access: "public"`.
 */
export function appMcp(options: AppMcpOptions = {}): (context: AppMcpContext) => Promise<AppMcpServerConfig> {
  return async (context) => {
    const { default: handler } = await import("#vitehub/mcp/handler")
    if (!handler) throw mcpErrorDiagnostics.MCP_R0002()
    const caller = appMcpCaller(context)
    const origin = context.request ? new URL(context.request.url).origin : "http://localhost"
    return {
      transport: {
        type: "http",
        url: new URL(handler.route, origin).href,
        fetch: async (input, init) => await handler.serveInProcess(new H3Event(inProcessRequest(input, init, context.request)), caller),
      },
      ...(options.tools ? { tools: options.tools } : {}),
    }
  }
}

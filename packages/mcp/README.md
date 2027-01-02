# @vite-hub/mcp

The MCP server of a ViteHub app. Each file in `server/mcp/tools/` is one tool, each file in `server/mcp/prompts/` is one prompt, and each file in `server/mcp/resources/` is one resource. The server answers at `/mcp`. Apps install this package and import `vite-hub/mcp`. This README is the contract for ViteHub packages.

```ts [server/mcp/tools/add.ts]
import { defineMcpTool } from 'vite-hub/mcp'
import { z } from 'zod'

export default defineMcpTool({
  description: 'Add two numbers.',
  annotations: { readOnlyHint: true },
  input: z.object({ a: z.number(), b: z.number() }),
  handler: ({ a, b }) => ({ sum: a + b }),
})
```

Turn it on with `vitehub({ auth: true, mcp: true })` and `mcpOAuth()` from `vite-hub/auth/mcp`, or with `vitehub({ mcp: { auth: false } })` to let anyone call every tool. User docs: [MCP server](https://vitehub.dev/docs/mcp).

## Vite DevTools

With `DevTools()` from `@vitejs/devtools` in your Vite plugins, ViteHub adds **MCP client** to the dock during development. The panel uses the prebuilt client from `is-mcp-ok`. Your app does not need Vue.

Open **Tools** to inspect every tool the server lists. **Run** is available only for tools with `annotations.readOnlyHint: true`, such as `add`. Open **Doctor** to check the tool definitions and results without repeating a call.

The client uses `mcp.route` under Nitro's `baseURL` and keeps the server's access checks. If you also set `publicRoute`, the client still uses `route`. An explicit `mcpInspector()` from `is-mcp-ok/vite` takes precedence.

## User reference

- [MCP server configuration](https://vitehub.dev/docs/mcp/configure) for `route`, `auth` (`true`, `"optional"`, `false`), `publicRoute`, `instructions`, `serverInfo`, `mcpOAuth()`, and non-root `baseURL`.
- [MCP server API](https://vitehub.dev/docs/mcp/server-api) for `defineMcpTool()`, `defineMcpFeedbackTool()`, `mcpFeedbackInstructions()`, `defineMcpPrompt()` (and `.md` prompts), `defineMcpResource()`, MCP Apps (`ui://`), `defineMcpHooks()` (`verifyToken`, `resolveCaller`, `resolveTools`, `onToolCall`, `onRequest`), `elicit()`, `McpToolError`, and [public imports](https://vitehub.dev/docs/mcp/server-api#public-imports).
- [Agent Skills over MCP](https://vitehub.dev/docs/console/skills) for the `skills` hook with `skillsMcp()` from `vite-hub/skills`.
- [MCP server limits and errors](https://vitehub.dev/docs/mcp/limits-and-errors) for Streamable HTTP revisions, host elicitation limits ([MCP server hosts](https://vitehub.dev/docs/mcp/hosts)), and `MCP_*` / `SOURCE_B0010` codes.
- [MCP tool-use evals](https://vitehub.dev/docs/mcp/evals) for `@vite-hub/mcp/eval` (`runMcpEval()`, `readMcpEvalRun()`, optional `ai` and `@ai-sdk/mcp` peers, Readerly output, baselines, and dry runs).

## Contributor contracts

- **Hooks and generated types**: `server/mcp.{ts,mts,js,mjs}` default-exports `defineMcpHooks()`. The plugin writes `.vitehub/types/mcp.d.ts`, setting `ViteHub.McpRegistry` so `caller` gets the return type of `resolveCaller`.
- **Auth and runtime wiring**: With `auth` enabled, the generated entry calls `verifyMcpRequest()` from `vite-hub/auth/mcp` and serves `serveMcpOAuthDiscovery()` for `/.well-known/**`. The Streamable HTTP server lives in `@vite-hub/internal/runtime/mcp-server` and is shared with the Console MCP.
- **Elicitation internals**: `elicit()` converts forms with `toElicitation()` and validates replies with `readElicitation()` from `@vite-hub/forms`. On `2026-07-28`, `requestState` is signed with `VITEHUB_SECRET` (else a per-process key), and a client without form elicitation gets JSON-RPC `-32021`.
- **Error logs and timing**: For a tool error that is not a `McpToolError` or a 4xx error, the server logs the tool name and error class, plus a short error code and stack frames when available. `durationMs` of `onRequest` includes elicitation time.
- **Inspect, evals, and Vite plugin**: `vitehub inspect definitions --kind mcp-tool`, `mcp-prompt`, and `mcp-resource` list definitions. `runMcpEval()` emits GitHub Actions annotations in text mode. `@vite-hub/mcp/vite` exports `hubMcp()` (which `vitehub({ mcp })` adds; adding it manually triggers Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040)) and `discoverMcpTools()`.
- **In-process Agent calls (`@vite-hub/mcp/agent`)**: `appMcp()` imports `#vitehub/mcp/handler` (failing with `MCP_APP_SERVER_MISSING` without `mcp`) and calls `McpHandler.serveInProcess()` with no HTTP request or access token. The caller is the Invoker's Auth user (`invoker.meta.authUserId`, recorded by `authenticated()`) with every declared tool scope and `caller.agent` set, still mapped by `resolveCaller`. Schedule or Queue runs pass `{ id: user.id, kind: "authUser" }` in `context.invoker`, which `authenticated()` accepts only without a request. An Invoker without an Auth user is anonymous and sees only `access: "public"` definitions; only `serveInProcess()` skips token checks.

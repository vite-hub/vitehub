---
title: MCP server limits and errors
description: Know which part of MCP the server speaks, and fix the MCP build errors.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Protocol

The server is ViteHub's own MCP server. It uses no MCP SDK. The [ViteHub MCP](/docs/console/mcp) of the Console uses the same server.

- It speaks Streamable HTTP, revisions `2026-07-28`, `2025-11-25`, `2025-06-18`, and `2025-03-26`. The client chooses the revision, and there is nothing to configure. JSON-RPC batches are not supported.
- On `2026-07-28`, each request names its revision and the client capabilities in `_meta`, and repeats the method and the name in the `Mcp-Method` and `Mcp-Name` headers. A header that differs from the body gets `-32020`. There is no `initialize`: a client can call `server/discover`, or call a tool first. Every result names the server in `_meta["io.modelcontextprotocol/serverInfo"]`.
- It answers with JSON. Only a tool call that [elicits](/docs/mcp/server-api#ask-the-person-for-values) on a revision with `initialize` gets an event stream.
- It answers `server/discover` or `initialize` and `ping`, and `tools/list` and `tools/call`. With prompts, it also answers `prompts/list` and `prompts/get`. With resources, it also answers `resources/list`, `resources/templates/list`, and `resources/read`. Other methods get JSON-RPC `-32601`.
- It keeps no session state between requests. `initialize` gives a signed `Mcp-Session-Id` only to a client that declares form elicitation. The client must use that session on the same endpoint and as the same caller for the tool call, its answers, and its cancellation. There is no `GET` event stream: a request that is not `POST` gets `405`.
- Elicitation host support depends on the protocol revision and `VITEHUB_SECRET`. See [MCP server hosts](/docs/mcp/hosts).
- It has no resource subscriptions and no list change notifications. On MCP `2026-07-28`, `tools/list` returns up to 100 tools and a `nextCursor` for the next ones.
- An unknown resource URI, or a resource handler that returns `undefined`, gets JSON-RPC `-32002`, or `-32602` on `2026-07-28`. Invalid prompt arguments get `-32602`.

## Errors

### MCP_B0001

`mcp.route` is not a path, such as a route with a query or `//`. Set a path such as `/mcp`.

### MCP_B0002

A file in `server/mcp/tools/` has a name that MCP does not allow as a tool name. Rename the file.

### MCP_B0003

`mcp.publicRoute` is set with `mcp: { auth: false }` or `mcp: { auth: 'optional' }`. Then `mcp.route` serves the public tools already. Remove `publicRoute`, or set `auth: true` and add `mcpOAuth()` from `vite-hub/auth/mcp` to `server/auth.ts`.

### MCP_R0001

A tool sets `access`, but the MCP server has no `mcp.publicRoute` and its `auth` is not `'optional'`. The error names the tools. Set `mcp: { auth: 'optional' }` to serve them without sign-in on the same route, set `mcp: { route: '/mcp/account', publicRoute: '/mcp' }` to serve them on a second route, or remove `access` from the tools.

### SOURCE_B0010

[Content](/docs/content/seo#page-mcp-server) also serves an MCP server at `/mcp` when `server/content.ts` sets `seo: { mcp: true }`. One route serves one MCP server, so the build stops. Give the app MCP server another `route` or `publicRoute`, such as `vitehub({ mcp: { route: '/mcp/app' } })`, or set `seo: { mcp: false }`.

### MCP_B0004

More than one server directory has an `mcp.ts` hooks module, such as `server/mcp.ts` and `app/mcp.ts`. Keep one `defineMcpHooks()` module.

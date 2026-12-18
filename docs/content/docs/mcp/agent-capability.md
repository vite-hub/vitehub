---
title: MCP server capability
description: Connect an Agent to external or local MCP servers with mcp(), scope tools per Channel, and lock tool definitions with integrity fingerprints.
navigation.title: Agent capability
navigation.order: 5
icon: i-lucide-plug
---

`mcp()` attaches tools from external or app-owned MCP (Model Context Protocol) servers to an Agent. The Capability names tools `mcp_<server>_<tool>` and replaces characters other than ASCII letters, digits, and underscores with underscores. The resulting names must be distinct: for example, `search` on both `team-docs` and `team_docs` becomes `mcp_team_docs_search`. Discovery fails with `AGENT_R0563` when names collide. Per-Invocation clients close automatically when the run ends.

## Add the Capability

Import `mcp` from `vite-hub/agent/capabilities` and pass a map of named servers in `servers`. Each entry accepts a direct `McpClient`, a client config or `connection` entry, a per-invocation resolver function, or `false`/`null`/`undefined` to skip the server for a deployment or run:

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'
import { mcp } from 'vite-hub/agent/capabilities'
import { remoteMcpServer } from 'vite-hub/agent/mcp'

export default defineAgent({
  driver: { model: 'openai/gpt-5.1-mini' },
  capabilities: [
    mcp({
      servers: {
        docs: remoteMcpServer({ url: 'https://docs.example.com/mcp' }),
      },
    }),
  ],
})
```

To authenticate through a [ViteHub Connection](/docs/connections), pass `{ connection: '<name>' }` (add `optional: true` to skip when disconnected). Set `channels: ['slack']` on a server config to expose its tools only on specific Channels.

## Options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `servers` | `Record<string, McpClient \| McpClientConfig \| McpConnectionServerConfig \| Resolver \| false \| null \| undefined>` | required | Named MCP servers exposed to the Agent. Static `McpClient` instances remain open across runs; config and resolver clients close after each Invocation. |
| `toolOverrides` | `McpToolOverrides` | none | Overrides tool descriptions, object JSON Schema inputs, or the `replay` policy per server and original tool name before the Agent sees them. |
| `integrity` | `Record<string, McpToolFingerprints>` | none | Approved tool-definition fingerprints keyed by server and tool name; blocks added or changed definitions before the Driver sees them. |

## Warnings and diagnostics

When an optional or unreachable MCP server produces discovery warnings, call `getMcpWarnings(input)` from `vite-hub/agent/capabilities` inside a Driver or hook to inspect structured `{ phase, server, kind, statusCode, code, message }` entries.

## Related pages

- [MCP capability reference](/docs/agents/capabilities/mcp)
- [MCP server configuration](/docs/mcp/configure)
- [MCP server API](/docs/mcp/server-api)

---
title: Set up ViteHub with your agent
seo.title: Set up ViteHub with a coding agent
description: The steps a coding agent follows to connect the ViteHub MCP, check the Console sign-in, and link your app.
navigation.title: Agent setup
navigation.order: 3
navigation.group: Start
icon: i-lucide-bot
---

The Console gives you this prompt after `vitehub login`. Paste it into your coding agent:

```txt [Prompt]
Set up ViteHub for me. Fetch https://vitehub.dev/docs/console/agent-setup.md and follow it.
```

## Steps for the agent

Do these steps in order. Stop and ask the user only when a step says so.

1. Check for the `vitehub` MCP server. If a `whoami` tool from it is available, go to step 3.
2. Add the account MCP server, then tell the user to approve the sign-in that opens in their browser. The server name must be `vitehub`.

   | Client | Command |
   | --- | --- |
   | Claude Code | `claude mcp add --transport http vitehub https://console.vitehub.dev/mcp/account` |
   | Codex | `codex mcp add vitehub --url https://console.vitehub.dev/mcp/account` |
   | Other | Add a remote Streamable HTTP server named `vitehub` with the URL `https://console.vitehub.dev/mcp/account`. See [ViteHub MCP](/docs/console/mcp). |

   A client may need a restart before it lists the new tools.
3. Call `whoami`. Tell the user the account and team that it returns.
4. Call `list_apps`. If the app in the current project is not listed, read [Open your app in the Console](/docs/console/get-started) and link it.
5. For any later ViteHub task, read `https://vitehub.dev/llms.txt` and load only the raw pages that the task needs.
6. Tell the user what you did and what is left.

Do not run `vitehub login` again if `vitehub whoami` already prints an account. Never print an API key or paste one into a file.

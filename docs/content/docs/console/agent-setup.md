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
Set up ViteHub for me on https://console.vitehub.dev. Fetch https://vitehub.dev/docs/console/agent-setup.md and follow it.
```

## Steps for the agent

Do these steps in order. Stop and ask the user only when a step says so.

1. Use the Console origin in the prompt. If it is missing, ask the user which Console they approved. Run `vitehub whoami --console <origin> --json` to get the CLI account and team IDs. Ask the user to confirm that the CLI has finished signing in and that the reported account and team match the ones they approved. If the command fails or the environment sets `VITEHUB_CONSOLE_TOKEN`, stop and ask the user to finish the CLI sign-in or remove the override for this check.
2. Set the `vitehub` MCP server to `<origin>/mcp/account`. In the examples below, replace `https://console.vitehub.dev` with the origin from step 1. If an entry already points at that endpoint, reuse it. If an entry is for docs only or points at a different Console, update it in its existing scope. In Claude Code, run `claude mcp remove vitehub --scope <scope>` and add it again with `--scope <scope>` (`local`, `project`, or `user`). Ask before editing a shared project entry.

   | Client | Command |
   | --- | --- |
   | Claude Code | `claude mcp add --transport http vitehub https://console.vitehub.dev/mcp/account` |
   | Codex | `codex mcp add vitehub --url https://console.vitehub.dev/mcp/account` |
   | Other | Add a remote Streamable HTTP server named `vitehub` with the URL `https://console.vitehub.dev/mcp/account`. See [ViteHub MCP](/docs/console/mcp). |

   A client may need a restart before it lists the new tools. In Claude Code, open `/mcp`, select `vitehub`, and choose **Authenticate**. If Codex did not open a sign-in page when adding the server, run `codex mcp login vitehub`. Ask the user to approve the browser sign-in with the same account they used for the CLI.
3. Call the MCP `whoami`. Compare its account and team IDs with the CLI result. If the account differs, ask the user to sign in to the MCP with the correct account. If the team differs, ask them to open the approved team in that Console. Check the IDs again before continuing; do not list or link apps until they match.
4. Call `list_apps`. If the app in the current project is not listed, ask for confirmation before following [Open your app in the Console](/docs/console/get-started) to link it to the verified team.
5. For any later ViteHub task, read `https://vitehub.dev/llms.txt` and load only the raw pages that the task needs.
6. Tell the user what you did and what is left.

Do not run `vitehub login` again if `vitehub whoami` already prints an account. Never print an API key or paste one into a file.

---
title: Account operations
description: The ViteHub MCP tools and `vitehub` CLI commands for your account, such as passkeys, GitHub, the display name, and the API keys of the account page.
navigation: false
---

The Console, the ViteHub MCP, and the `vitehub` CLI run the same operations for your account, with the same permission rules. The CLI namespaces are `account` and `whoami`. For API keys and MCP connections, see [API key and MCP connection operations](/docs/console/account/keys). See [ViteHub MCP](/docs/console/mcp#one-list-of-account-operations) for how the operations work.

| MCP tool | CLI command | Kind | What it does |
| --- | --- | --- | --- |
| `whoami` | `vitehub whoami` | read | Shows the person, the team, and the roles that the tools act as. |
| `update_account` | `vitehub account update <name>` | write | Changes your display name. Whitespace is trimmed, and the name can have up to 100 characters. |

`update_account` needs your session, the MCP signed in as you, or an account-wide key from `vitehub login`. A key made in the Console is refused. Adding or removing passkeys and linking GitHub stay in the browser Console; see [Console actions without a tool or command](/docs/console/mcp#console-actions-and-operations-without-a-tool-or-command).

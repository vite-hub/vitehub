---
title: API key and MCP connection operations
description: The ViteHub MCP tools and `vitehub` CLI commands that do what the Console does for the API keys and the MCP connections of your account.
navigation: false
---

The Console, the ViteHub MCP, and the `vitehub` CLI run the same operations for the API keys and the MCP connections of your account, with the same permission rules. The CLI namespaces are `keys` and `mcp-connections`. See [ViteHub MCP](/docs/console/mcp#one-list-of-account-operations) for how the operations work.

## Who may call them

These operations act on your own keys and connections (no team role check) for your Console session, the ViteHub MCP signed in as you (`keys:write` scope for writes), or an account-wide key from `vitehub login`. Team-bound keys (made in the Console or with `keys create`) and project-limited keys are refused with `CONSOLE_API_KEY_FORBIDDEN` so a limited key cannot create a wider one.

An agent that cannot open a browser can use a key as the bearer token of the ViteHub MCP. See [Connect without a browser](/docs/console/mcp#connect-without-a-browser).

## Operations

| MCP tool | CLI command | Kind | OAuth scope | What it does |
| --- | --- | --- | --- | --- |
| `list_api_keys` | `vitehub keys list` | read | | Lists your keys, the newest first, without secrets. `team` shows only the keys of one team. |
| `create_api_key` | `vitehub keys create <name>` | destructive | `keys:write` | Makes a key for a team that you are a member of, and shows the secret once. Takes `team`, `projectIds`, and `days` (1 to 365, default 90). |
| `revoke_api_key` | `vitehub keys revoke <id>` | destructive | `keys:write` | Revokes a key. It stops working at once. |
| `list_mcp_connections` | `vitehub mcp-connections list` | read | | Lists the MCP clients that you connected. |
| `revoke_mcp_connection` | `vitehub mcp-connections revoke <clientId>` | destructive | `keys:write` | Ends the access of an MCP client, and deletes its consent and tokens. |

## Confirmation

Omit `projectIds` to allow every project of the team. To restrict the key, supply at least one project ID. On the CLI, repeat the flag: `--project-ids a --project-ids b`.

When an owner or admin limited you to some apps of the team, your keys reach only those apps, whatever the key allows. A key cannot name an app outside your list.

`create_api_key` is a destructive operation, so it needs `confirm: true`, and the CLI asks, or takes `--yes` in a script. The CLI ignores `--yes` from a coding agent. A key is a secret, and the answer of the tool puts it in the context of the model. Ask the user before the call, and do not write the key in a file or a log.

`revoke_mcp_connection` can end the connection that the call uses. The MCP client then loses access at once and must ask you to approve again. The call is refused without `confirm: true`.

---
title: API key and MCP connection operations
description: The ViteHub MCP tools and `vitehub` CLI commands that do what the Console does for the API keys and the MCP connections of your account.
navigation: false
---

The Console, the ViteHub MCP, and the `vitehub` CLI run the same operations for the API keys and the MCP connections of your account, with the same permission rules. The CLI namespaces are `keys` and `mcp-connections`. See [ViteHub MCP](/docs/console/mcp#one-list-of-account-operations) for how the operations work.

## Who may call them

These operations act on your own keys and connections, so there is no team role to check. The caller is one of:

- Your Console session.
- The ViteHub MCP, signed in as you. The write tools need the `keys:write` OAuth scope.
- An account-wide key from `vitehub login`.

A key that you made in the Console or with `keys create` is team-bound and cannot manage keys, connections, or your account: it answers `CONSOLE_API_KEY_FORBIDDEN`. A key that is limited to some projects is refused too. This stops a limited key from making a wider one.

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

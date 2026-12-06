---
title: Team operations
description: The ViteHub MCP tools and `vitehub` CLI commands that do what the Console does for teams, such as create, rename, set the logo, delete, leave, and list.
navigation: false
---

The Console, the ViteHub MCP, and the `vitehub` CLI run the same operations for teams: create, rename, set the logo, delete, leave, and list, with the same permission rules. The CLI namespaces are `teams`.

Each operation takes `team`, the id or slug of a team from `list_teams`, except `teams.create`. Without `team`, it acts on the team that you opened last in the Console. See [ViteHub MCP](/docs/console/mcp#one-list-of-account-operations) for how the operations work.

| Operation | MCP tool | CLI command | Role | OAuth scope |
| --- | --- | --- | --- | --- |
| `teams.list` | `list_teams` | `vitehub teams list` | Any member | None |
| `teams.create` | `create_team` | `vitehub teams create <name> [--slug <slug>] [--logo-url <url>]` | Any signed-in person. You become the owner. | `teams:write` |
| `teams.update` | `update_team` | `vitehub teams update [--name <name>] [--slug <slug>] [--logo-url <url>\|null]` | Owner or admin | `teams:write` |
| `teams.delete` | `delete_team` | `vitehub teams delete [--yes]` | Owner | `teams:write` |
| `teams.leave` | `leave_team` | `vitehub teams leave [--yes]` | Any member except the last owner | `teams:write` |

## Rules

- A slug has lowercase letters, digits, and single hyphens, and is unique in the Console. A slug that starts with `personal-` is for personal teams. Without a slug, `teams.create` makes one from the name.
- `logoUrl` must be an `https://` URL, such as `https://github.com/<org>.png`. Pass `null` to remove the logo; in the CLI, `--logo-url null`. The operations upload no file.
- `teams.delete` refuses while the team has linked apps, because deleting a team deletes its apps, their keys, and their hosted comments. Unlink each app first. Deleting also removes the members, the invitations, and the API keys of the team. It cannot be undone.
- `teams.leave` refuses for the last owner of a team. Make another member an owner first, or delete the team.
- A key that you made in the Console acts only on its own team, so it cannot create, change, delete, or leave a team. Use the key of `vitehub login`, or the MCP.
- The new team does not become your default team. Pass `--team <slug>` to act on it.

## Console actions without an operation

| Console action | Why |
| --- | --- |
| Switch team | Every tool takes `team`, and the default team is the one that you opened last in the Console, so a CLI call or an MCP call needs no switch. |

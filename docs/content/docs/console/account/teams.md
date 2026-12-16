---
title: Team operations
description: The ViteHub MCP tools and `vitehub` CLI commands that do what the Console does for teams, such as create, rename, set the logo, delete, leave, and list.
navigation: false
---

The Console, the ViteHub MCP, and the `vitehub` CLI run the same operations for teams: create, rename, set the logo, delete, leave, and list, with the same permission rules. The CLI namespaces are `teams`.

For update, delete, and leave, pass a team id or slug to target a specific team. MCP uses `team` from `list_teams`; if omitted, it uses the team you last opened in the Console, falling back to your oldest membership. The CLI uses `--team` first, then `VITEHUB_CONSOLE_TEAM`, then the team stored on your CLI key. Opening another team in the Console does not change the key's default. See [ViteHub MCP](/docs/console/mcp#one-list-of-account-operations) for how the operations work.

| Operation | MCP tool | CLI command | Role | OAuth scope |
| --- | --- | --- | --- | --- |
| `teams.list` | `list_teams` | `vitehub teams list` | Any member | None |
| `teams.create` | `create_team` | `vitehub teams create <name> [--slug <slug>] [--logo-url <url>]` | Any signed-in person. You become the owner. | `teams:write` |
| `teams.update` | `update_team` | `vitehub teams update [--name <name>] [--slug <slug>] [--logo-url <url>\|null]` | Owner or admin | `teams:write` |
| `teams.delete` | `delete_team` | `vitehub teams delete --team <id-or-slug> [--yes]` | Owner | `teams:delete` |
| `teams.leave` | `leave_team` | `vitehub teams leave --team <id-or-slug> [--yes]` | Any member except the last owner | `teams:write` |

## Rules

- A slug has lowercase letters, digits, and single hyphens, and is unique in the Console. A slug that starts with `personal-` identifies personal teams that older versions created automatically. **Just me** creates a regular team named Personal with a generated slug. Without a slug, `teams.create` makes one from the name.
- `logoUrl` must be an `https://` URL, such as `https://github.com/<org>.png`. Pass `null` to remove the logo; in the CLI, `--logo-url null`. The operations upload no file.
- `teams.delete` refuses to delete those older personal teams or teams with linked apps. Unlink each app first to protect its data. Deleting removes the team's memberships, invitations, and team-bound API keys. Account-wide keys move to another team of their owner if possible. Deletion cannot be undone. MCP grants with only `teams:write` need fresh consent for `teams:delete`.
- `teams.leave` refuses for the last owner of a team. Make another member an owner first, or delete the team.
- A key that you made in the Console acts only on its own team, so it cannot create, change, delete, or leave a team. Use the key of `vitehub login`, or the MCP.
- The new team does not become your default team. Pass `--team <slug>` to act on it.

## Console actions without an operation

| Console action | Why |
| --- | --- |
| Switch team | Pass `team` in MCP or `--team` in the CLI to target a different team. |

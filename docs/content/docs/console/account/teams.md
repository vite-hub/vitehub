---
title: Team operations
description: The ViteHub MCP tools and `vitehub` CLI commands that do what the Console does for teams, such as create, rename, set the logo, move to Trash, leave, and list.
navigation: false
---

The Console, the ViteHub MCP, and the `vitehub` CLI run the same operations for teams: create, rename, set the logo, move to Trash, leave, and list, with the same permission rules. The CLI namespaces are `teams`.

For update, archive, and leave, pass a team id or slug to target a specific team. MCP uses `team` from `list_teams`; if omitted, it uses the team you last opened in the Console, falling back to your oldest membership. The CLI uses `--team` first, then `VITEHUB_CONSOLE_TEAM`, then the team stored on your CLI key. Opening another team in the Console does not change the key's default. See [ViteHub MCP](/docs/console/mcp#one-list-of-account-operations) for how the operations work.

| Operation | MCP tool | CLI command | Role | OAuth scope |
| --- | --- | --- | --- | --- |
| `teams.list` | `list_teams` | `vitehub teams list` | Any member | None |
| `teams.create` | `create_team` | `vitehub teams create <name> [--slug <slug>] [--logo-url <url>]` | Any signed-in person. You become the owner. | `teams:write` |
| `teams.update` | `update_team` | `vitehub teams update [--name <name>] [--slug <slug>] [--logo-url <url>\|null]` | Owner or admin | `teams:write` |
| `teams.archive` | `archive_team` | `vitehub teams archive --team <id-or-slug>` | Owner | `teams:write` |
| `teams.leave` | `leave_team` | `vitehub teams leave --team <id-or-slug> [--yes]` | Any member except the last owner | `teams:write` |

## Rules

- A slug has lowercase letters, digits, and single hyphens, and is unique in the Console. A slug that starts with `personal-` identifies personal teams that older versions created automatically. **Just me** creates a regular team named Personal with a generated slug. Without a slug, `teams.create` makes one from the name.
- `logoUrl` must be an `https://` URL, such as `https://github.com/<org>.png`. Pass `null` to remove the logo; in the CLI, `--logo-url null`. The operations upload no file.
- `teams.archive` moves a team to [Trash](/docs/console/account/trash). It refuses those older personal teams and teams with linked apps. Move each app to Trash first with `apps.archive`. The team keeps its members, invitations, API keys, and slug. No member sees the team or acts on it until an owner or admin restores it. The operation deletes nothing, so it needs no confirmation.
- A team in Trash keeps its slug. `teams.create` and `teams.update` with that slug fail with `409` and `CONSOLE_TEAM_SLUG_IN_TRASH`. Choose another slug, or restore the team.
- Only a person who is signed in to the Console deletes a team forever, on the **Trash** page.
- `teams.leave` refuses for the last owner of a team. Make another member an owner first, or move the team to Trash.
- A key that you made in the Console acts only on its own team, so it cannot create, change, archive, or leave a team. Use the key of `vitehub login`, or the MCP.
- The new team does not become your default team. Pass `--team <slug>` to act on it.

## Console actions without an operation

| Console action | Why |
| --- | --- |
| Switch team | Pass `team` in MCP or `--team` in the CLI to target a different team. |

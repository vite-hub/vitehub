---
title: Trash operations
description: The ViteHub MCP tools and `vitehub` CLI commands that list and restore the apps and teams in the Trash of the Console, and who can delete them forever.
navigation: false
---

`apps.archive` and `teams.archive` move an app or a team to Trash. The app or the team keeps its data, and nothing leaves Trash on its own. The Console, the ViteHub MCP, and the `vitehub` CLI list and restore what is in Trash. Only the Console deletes it forever. The CLI namespace is `trash`. See [ViteHub MCP](/docs/console/mcp#one-list-of-account-operations) for how the operations work.

| Operation | MCP tool | CLI command | Role | OAuth scope |
| --- | --- | --- | --- | --- |
| `trash.list` | `list_trash` | `vitehub trash list` | Any member | None |
| `trash.restore` | `restore_from_trash` | `vitehub trash restore <app\|team> <id>` | Owner or admin | `teams:write` for a team, none for an app |
| `trash.purge` | None | None | Owner or admin for an app, owner for a team | None |

## List what is in Trash

`trash.list` (and **Trash** in the Console sidebar) returns the apps of your team in Trash and the teams in Trash where you are an owner or admin, with `kind` (`app` or `team`), `id`, name, who moved it, and when. A member who is not an owner or admin gets an empty list. If your only team is in Trash, you have no team: `trash.list` then returns only the teams, and the Console shows them with **Restore** on the screen that asks you to create a team.

## Restore an item

`trash.restore` takes the `kind` and the `id` of an item from `trash.list`.

- An app comes back with its key and its hosted comments. It needs no new deploy.
- A team comes back with its members, invitations, and API keys.
- For an app, `team` selects its team. For a team, `id` is the team in Trash, and `team` has no effect.

```bash [Terminal]
vitehub trash list
vitehub trash restore app a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d
```

## Delete forever

`trash.purge` deletes an item in Trash, and you cannot undo it. Only a person who is signed in to the Console can run it: open **Trash**, choose **Delete forever**, and confirm. The operation has no MCP tool and no CLI command. The Console refuses an API key that calls it with `403` and `CONSOLE_TRASH_PURGE_FORBIDDEN`.

- An app loses its key and its hosted comment threads and replies. Remove the `VITEHUB_CONSOLE_KEY_*` variable of the link from the host.
- A team loses its members, invitations, team-bound API keys, and the apps in its Trash.
- An owner or admin deletes an app. Only an owner deletes a team.

## Error codes

| Code | Status | Fix |
| --- | --- | --- |
| `CONSOLE_PROJECT_IN_TRASH` | `409` | `apps.link` got a URL of an app in Trash. Restore the app from Trash. To link the URL as a new app, delete the app forever in the Console first. |
| `CONSOLE_TEAM_SLUG_IN_TRASH` | `409` | A team in Trash uses the slug. Choose another slug, or restore the team. An owner can delete the team forever in the Console to free the slug. |
| `CONSOLE_TRASH_PURGE_FORBIDDEN` | `403` | An API key called `trash.purge`. Open **Trash** in the Console and choose **Delete forever**. A key or an agent can restore the item, or leave it in Trash. |

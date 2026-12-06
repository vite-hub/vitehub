---
title: App operations
description: The ViteHub MCP tools and `vitehub` CLI commands for the apps of a team, such as list, link, check, unlink, rename, and move between teams.
navigation: false
---

The Console, the ViteHub MCP, and the `vitehub` CLI run the same operations for the apps of a team: list, link, check, unlink, rename, and move between teams, with the same permission rules. The CLI namespaces are `apps`.

| Operation | MCP tool | CLI command | Role | OAuth scope |
| --- | --- | --- | --- | --- |
| `apps.list` | `list_apps` | `vitehub apps list` | Any member | None |
| `apps.link` | `link_app` | `vitehub apps link <url>` | Owner or admin | None |
| `apps.check` | `check_app` | `vitehub apps check <id>` | Any member | None |
| `apps.rename` | `rename_app` | `vitehub apps rename <id> <label>` | Owner or admin | None |
| `apps.move` | `move_app` | `vitehub apps move <id> --to <team>` | Owner or admin of both teams | `teams:write` |
| `apps.unlink` | `unlink_app` | `vitehub apps unlink <id>` | Owner or admin | None |

Each command takes `--team <id or slug>` for the team that owns the app, as `list_teams` shows. See [ViteHub MCP](/docs/console/mcp#one-list-of-account-operations) for how the operations work.

## Rename an app

`rename_app` and `vitehub apps rename <id> <label>` change the name that the Console shows for an app or a site. An empty label removes the name, and the Console shows the URL.

## Move an app to another team

`move_app` and `vitehub apps move <id> --to <team>` give an app to another team, by the id or the slug of that team. The move changes who can reach the app, so it is destructive: the CLI asks you to confirm, or you pass `--yes`, and the MCP tool needs `confirm: true`. An MCP grant needs the `teams:write` scope.

The Console checks these guards before it moves anything:

- You must be an owner or admin of the old team and of the target team. A member of the target team gets `403`, and so does a team that you are not in.
- The target team must not have linked the same URL. If it did, the move fails with `409` and names the URL. Unlink one of the two links, then try again.
- An API key that names only some projects cannot move apps.

The app keeps its id, its signing key, its variable, and its hosted comments. Nothing changes in the app, so it does not need a new deploy. What changes is who reaches it:

- API keys of the old team that name the app lose it from their list of projects. A key that named only this app is revoked, because a key with no projects would reach every project of the team.
- People of the old team who are not in the target team lose their Console connection to the app.
- Members of the target team see the app in their list at once.

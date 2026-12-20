---
title: App env operations
description: The ViteHub MCP tools and `vitehub` CLI commands that do what the Console does for the env values that the Console keeps for an app.
navigation: false
---

The Console, the ViteHub MCP, and the `vitehub` CLI run the same operations for the env values that the Console keeps for an app, with the same permission rules. The CLI namespace is `app-env`. `vitehub env` is another command: it diffs, pushes, and pulls the env of a project.

The Console must store env values: set `VITEHUB_CONSOLE_ENV_VALUES=1` and an env key. Without them, each operation answers `CONSOLE_ENV_VALUES_OFF`.

Every operation takes `id` (the app id from `list_apps`), an optional `stage` (`production` by default), and an optional `team`. A caller needs no OAuth scope for these tools.

| Operation | MCP tool | CLI command | Who | Kind |
| --- | --- | --- | --- | --- |
| `app-env.list` | `list_app_env` | `vitehub app-env list <id>` | Every member. Names only. | Read |
| `app-env.set` | `set_app_env` | `vitehub app-env set <id> <name> <value>` | Owners and admins | Write |
| `app-env.delete` | `delete_app_env` | `vitehub app-env delete <id> <name>` | Owners and admins | Destructive: `confirm: true`, or `--yes` in a script |
| `app-env.reveal` | none | `vitehub app-env reveal <id> [--names A --names B]` | Owners and admins | Read |

`app-env.reveal` has no MCP tool because revealed secrets would enter model context and logs (see [Console actions without a tool or command](/docs/console/mcp#console-actions-and-operations-without-a-tool-or-command)); the Console records each reveal, and `list_app_env` never returns values. Prefer `vitehub app-env set` over `set_app_env` for secrets so the model does not see the input value.

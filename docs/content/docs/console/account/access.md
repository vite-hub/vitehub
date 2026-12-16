---
title: Site access and comments access operations
description: The ViteHub MCP tools and `vitehub` CLI commands that do what the Console does for who can open a site and who can comment on it.
navigation: false
---

The Console, ViteHub MCP, and `vitehub` CLI expose the same site and comments access operations with identical permissions. The CLI namespace is `access`. Every operation takes `id` (the app id from `list_apps`) and optional `team`, with no OAuth scope required.

## Site access

The app's own Site access policy decides what you see and what you give. A person whom the policy lets only read cannot invite or revoke. Site links need an HTTPS app URL or a localhost name.

| Operation | MCP tool | CLI command | Kind |
| --- | --- | --- | --- |
| `access.site-list` | `list_site_access` | `vitehub access site-list <id>` | Read |
| `access.site-invite` | `invite_site_guest` | `vitehub access site-invite <id> <name> --grants a --grants b` | Write |
| `access.site-revoke-invite` | `revoke_site_invite` | `vitehub access site-revoke-invite <id> <invite>` | Destructive |
| `access.site-revoke-session` | `revoke_site_session` | `vitehub access site-revoke-session <id> <session>` | Destructive |
| `access.site-phone-link` | None | `vitehub access site-phone-link <id>` | Write |

`site-invite` answers with a link that the guest opens once. Guests never get the `console` role.

`site-phone-link` answers with a single-use link that signs in as you, valid for ten minutes. Open it on a phone, or show it as a QR code. Create it in the Console or CLI. There is no MCP tool because the link is a sign-in credential.

`site-revoke-session` stops the Console from renewing the browser's access. The browser keeps access until its app cookie expires, up to 12 hours.

## Comments access

Hosted Comments guests belong to the Console, not to the app. Every member lists them. Only owners and admins of the team invite and revoke.

| Operation | MCP tool | CLI command | Kind |
| --- | --- | --- | --- |
| `access.comments-list` | `list_comments_access` | `vitehub access comments-list <id>` | Read |
| `access.comments-invite` | `invite_comments_guest` | `vitehub access comments-invite <id> <name> --grants comments-write` | Write |
| `access.comments-revoke-invite` | `revoke_comments_invite` | `vitehub access comments-revoke-invite <id> <invite>` | Destructive |
| `access.comments-revoke-access` | `revoke_comments_access` | `vitehub access comments-revoke-access <id> <session>` | Destructive |

A destructive operation refuses the call until `confirm` is `true`. The CLI sets it only when you confirm at the prompt or a script passes `--yes`.

## Members and these grants

The [Comments section limit](/docs/console/account/members#section-limits) applies in the Console, through MCP, and on the site. Set it in **Members**. A member can read with `comments:read` and use the actions the app allows with `comments`.

A member with read access to every app, the default, only reads Comments, cannot manage Site access, and cannot open the site through Site access. See [App access](/docs/console/account/members#app-access).

Members can use the toolbar without permission to manage Site access. To invite guests to a linked app, they need `site` access and can give only the roles they have. Only owners and admins can invite Hosted Comments guests.

The **Mine** filter of Comments shows the threads that you started. It is a filter, not a permission: `comments.list` checks each thread for the person who asks, with or without it, and a thread that you only replied to is not in **Mine**.

## Browser only

Opening a site, opening it as the app, a token visit, copying an invite link, and opening a comments page need a browser, so they have no operation.

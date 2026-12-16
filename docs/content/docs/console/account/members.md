---
title: Member and invitation operations
description: The ViteHub MCP tools and `vitehub` CLI commands that do what the Console does for the members of a team and its invitations.
navigation: false
---

The Console, the ViteHub MCP, and the `vitehub` CLI run the same operations for the members of a team and its invitations, with the same permission rules. The CLI namespaces are `members` and `invitations`. See [ViteHub MCP](/docs/console/mcp#one-list-of-account-operations) for how the operations work.

Every operation takes `team`, the id or slug of a team, except `invitations.mine` and `invitations.accept`, which act for you. Without `team`, the call acts on your default team.

## Operations

| Operation | MCP tool | CLI command | Who may call | OAuth scope |
| --- | --- | --- | --- | --- |
| `members.list` | `list_members` | `vitehub members list` | Any member | None |
| `members.update` | `update_member` | `vitehub members update <id> --role <role>`, `--access <read or write>`, `--project-ids <id>`, or `--project-sections <json>` | Owner or admin | `teams:write` |
| `members.remove` | `remove_member` | `vitehub members remove <id>` | Owner or admin | `teams:write` |
| `invitations.list` | `list_invitations` | `vitehub invitations list` | Owner or admin | None |
| `invitations.create` | `invite_member` | `vitehub invitations create --email <address>` or `--github <login>`, with optional `--access <read or write>`, `--project-ids <id>`, and `--project-sections <json>` | Owner or admin | `teams:write` |
| `invitations.resend` | `resend_invitation` | `vitehub invitations resend <id>` | Owner or admin | `teams:write` |
| `invitations.cancel` | `cancel_invitation` | `vitehub invitations cancel <id>` | Owner or admin | `teams:write` |
| `invitations.mine` | `list_my_invitations` | `vitehub invitations mine` | You | None |
| `invitations.accept` | `accept_invitation` | `vitehub invitations accept <id>` | The invited person | `teams:write` |

`members.remove` and `invitations.cancel` are destructive. The MCP tool needs `confirm: true`, and the CLI asks first, or runs with `--yes`.

## App access

A member with the role `member` has one of three accesses. `list_members` and `list_invitations` show it in `access`.

| `access` | What the member can do |
| --- | --- |
| `read` | Reads every app and every section of the team and changes nothing. This is the default. |
| `write` | Changes every app of the team, also apps that the team links later. |
| `apps` | Reaches only the apps in `projectIds`, with the [section limits](#section-limits) of each app. |

Owners and admins always change every app. A person alone in their own team is its owner, so they keep every change.

Give a member write access to every app with `access: "write"`. This does not make them an admin. `access: "read"` makes them read-only again:

```bash
vitehub members update <id> --access write
```

A read-only member can open each app, but each change is refused. The Console sends `readOnly: true` in the [signed caller](/docs/console/signed-requests#read-only-callers). The app refuses each write, and the Console hides the write controls, as it does for `<section>:read`. The Console itself also refuses Site access changes, Site visits, Comments changes, and live Content saves for this member. An API key and an MCP grant of this member are read-only too.

When the Console updates to this version, each member without a list of apps becomes read-only. A member with a list keeps the list and its limits. A pending invitation without a list also gives read access. Give write access to the members who change data, with **Write all apps** or `--access write`.

A member with a list of apps reaches only those apps of the team: `list_apps`, `check_app`, the operations of an app, Site access, and Hosted Comments. Set the list with `update_member` and `projectIds`, the app ids from `list_apps`:

```bash
vitehub members update <id> --project-ids <docs-app-id> --project-ids <shop-app-id>
```

You can also set the list in the invitation, with `projectIds` in `invite_member`:

```bash
vitehub invitations create --email ada@example.com --project-ids <docs-app-id>
```

The person gets the list when they accept, through `accept_invitation` or the `/invite/<id>` page. An invitation without `access` or `projectIds` gives read access to every app. Pass `access: "write"`, or `--access write`, to let the new member change every app. A person who is already a member cannot accept another invitation to the same team.

- An empty list gives no app. `projectIds: null`, or `--project-ids null`, gives read access to every app.
- `access` and `projectIds` cannot be in the same call. `access` is only for the role `member`.
- An app that the team links later is not in the list. Add it to give the member access.
- Owners and admins always reach every app. A list for an owner or admin is refused, and a new role of owner or admin removes the list.
- An API key of the member reaches only the apps that both the key and the list allow. `whoami` shows that list in `projectIds`.
- When an app moves to another team or is unlinked, it leaves every list of the old team.
- `list_members` shows the list of each member in `projectIds`, `null` for every app. The CLI shows `all`, `all, read only`, `none`, or the app ids.

The app list sets which apps a member reaches. Section limits and the app’s [access policy](/docs/console/access) decide what they can do.

Removing an app from the list stops the Console from issuing new [Site access tokens](/docs/console/site-access) for that app. The app can still accept an existing Site access cookie until it expires, up to 12 hours after the Console signed the token.

### Section limits

Owners and admins can limit a member to specific Console sections in each app. API keys and MCP grants need the `teams:write` scope to make changes. Use `projectSections` to map each app ID to a list of up to 64 sections. For example, `comments` allows the operations that the app grants, and `comments:read` allows only reads. Omitted sections are off.

```bash
vitehub members update <id> --project-ids <docs-app-id> --project-sections '{"<docs-app-id>":["comments:read","site"]}'
```

The same limits apply when the person accepts an invitation.

```bash
vitehub invitations create --email ada@example.com --project-ids <docs-app-id> --project-sections '{"<docs-app-id>":["comments"]}'
```

The MCP tools `update_member` and `invite_member` accept the same access fields. This example gives one member read access to Comments in the Console and on the site. It also lets them manage Site access and invite guests to read. Omit `site` if they only need to read.

```json
{ "id": "<member id>", "projectIds": ["<docs-app-id>"], "projectSections": { "<docs-app-id>": ["comments:read", "site"] } }
```

- App section limits do not apply to the [MCP client](/docs/console/mcp-client). Each person manages their own connections.
- Each app in `projectSections` must be in `projectIds`. Pass `projectIds` with the limits when you are not sure of the current list.
- An app in the list without an entry keeps the sections that the app gives the member.
- `projectSections: {}`, or `--project-sections '{}'`, removes every limit and keeps the app list. `projectIds: null` gives read access to every app and removes the limits too.
- A call without `projectSections` keeps the limits of the apps that stay in the list. Removing an app from the list removes its limits.
- Only the role `member` can have limits. A call with limits for an owner or admin is refused, and a new role of owner or admin removes them.
- `list_members` and `list_invitations` show the limits in `projectSections`. The CLI shows them after the app id, such as `<docs-app-id> [comments:read site]`.

The app’s `console.authorize` sets the maximum access. Selecting **Full** cannot grant a member access that the app denies. A Hosted Comments app has one section, `comments`.

The Console sends the limits to the app in the signed caller, with a `vitehub-signature-v2` signature. An app on an older `vite-hub` refuses those calls, so update the apps before you set section limits. See [Signed Console requests](/docs/console/signed-requests#section-limits).

### Set access in the Console

Owners and admins set the access on the Members page of the team. Each member with the role `member` shows a summary, such as `All apps · Read`, `All apps · Write`, `No apps`, or the app names with `Section limits`. Select **Edit apps and sections** on the member’s row.

1. Select **Read all apps**, **Write all apps**, or **Selected apps** and pick the apps. **Read all apps** is the default. Leave all apps unchecked to block access to every app.
2. For each app, keep **App's sections**, or select **Choose sections** and set each section to **Off**, **Read**, or **Full**. The Console asks the app for its sections only then. A section that the limits name but the app no longer reports stays in the list, so you can turn it off.
3. Select **Save access**.

When you open **Choose sections**, the Console checks which limits the app supports. The same check runs when you open a member or invitation with saved limits. The Console disables unsupported choices and keeps saved limits until you change them.

If the app does not report its limits, **Read** and **Full** remain available for older apps that already support them. The Console cannot verify those choices and disables new **Edit** grants. Update `vite-hub` in the app, deploy it, and reopen the dialog to check again. If the app is offline, use **Retry** when it returns.

For **Content**, choose **Edit** (`content:edit`) to let someone work on drafts without publishing. They can create, edit, rename, restore, preview, and delete drafts. They can read the media library. **Full** also allows publishing, managing schedules, changing media, and moving a live Source. The same limits apply to an agent using the member’s MCP grant. Update the linked app before choosing **Edit**. Older versions refuse the signed request.

For a new member, select **Choose access** before you create the link. The dialog starts with **Read all apps**. Keep it, select **Write all apps**, or choose the apps and sections, then select **Use this access**. When the email already has a pending invitation, the form keeps the access of that invitation unless you change it, and the message after **Create link** says which access the link gives.

A change of role from `member` to admin or owner removes the limits, so the Console asks first. A change back to `member` gives read access to every app.

For **Comments**, the same selection applies to the Console, MCP, and the site toolbar. **Read** lets the member see threads. **Full** allows the actions the app grants. **Off** hides Comments. [Site access](/docs/console/account/access) controls guest invites separately.

Hosted Comments checks changes on each request. On a linked app, reopen the site from the Console for a new token. An existing site cookie keeps its roles for up to 12 hours.

## Permission rules

These are the rules of the Console team page.

- Only an owner can make a member an owner, change the role of an owner, remove an owner, or invite an owner.
- A team always keeps one owner. The last owner cannot be demoted or removed.
- An API key for some projects manages no members and accepts no invitations.
- A team-bound API key can list members and invitations for its own team, subject to your role. For member or invitation writes and for `invitations.mine`, use a key from `vitehub login`, a Console session, or an MCP grant.
- A person accepts an invitation only with the email that it was sent to.

## Invitations

Inviting an unlinked GitHub account requires [GitHub sign-in](/docs/console/self-host#sign-in-with-github). If it is not configured, invite by email instead.

The Console sends no email for an invitation, in the Console or here. `invitations.create` and `invitations.resend` return the `/invite/<id>` link, and you give it to the invited person. An invitation lasts 48 hours, and `resend` gives it 48 hours again. A team has at most 100 pending invitations. Repeating an invitation with the same email or GitHub login renews its link without changing the granted role. A repeat with `access` or `projectIds` replaces the access of the invitation, and a repeat without them keeps it. `projectSections` follows the same rules: a repeat with it replaces the limits, and a repeat without it keeps the limits of the apps that stay in the list. A repeat never widens the access of a pending invitation unless it passes `access`, `projectIds`, or `projectSections`. `invitations.list` shows the access of each invitation in `access`, its list in `projectIds`, `null` for every app, and its limits in `projectSections`. Email and GitHub invitations use separate links. `invitations.mine` only shows invitations for a verified email on your account.

Pass `--email` or `--github`, not both. With `--github`, the Console asks GitHub for the numeric id of the login and binds the invitation to that id, not to the login. The Console shows the login instead of the email. If the GitHub account has already signed in to the Console, its email checks who can accept. If it has not, the invitation waits, and when that GitHub account signs in, or links GitHub to an existing account, the invitation takes the email of that account and works like any other invitation. A different account that later uses the same login name cannot take it. If GitHub does not know the login, or the Console account has no email, the call fails with a message to pass `--email` instead. A Console that restricts sign-in with `VITEHUB_MEMBERS` still refuses a person outside that list, with or without an invitation.

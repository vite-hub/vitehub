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
| `members.update` | `update_member` | `vitehub members update <id> --role <role>` or `--project-ids <id>` | Owner or admin | `teams:write` |
| `members.remove` | `remove_member` | `vitehub members remove <id>` | Owner or admin | `teams:write` |
| `invitations.list` | `list_invitations` | `vitehub invitations list` | Owner or admin | None |
| `invitations.create` | `invite_member` | `vitehub invitations create --email <address>` or `--github <login>` | Owner or admin | `teams:write` |
| `invitations.resend` | `resend_invitation` | `vitehub invitations resend <id>` | Owner or admin | `teams:write` |
| `invitations.cancel` | `cancel_invitation` | `vitehub invitations cancel <id>` | Owner or admin | `teams:write` |
| `invitations.mine` | `list_my_invitations` | `vitehub invitations mine` | You | None |
| `invitations.accept` | `accept_invitation` | `vitehub invitations accept <id>` | The invited person | `teams:write` |

`members.remove` and `invitations.cancel` are destructive. The MCP tool needs `confirm: true`, and the CLI asks first, or runs with `--yes`.

## App access

A member with the role `member` can have a list of apps. Then that member reaches only those apps of the team: `list_apps`, `check_app`, the operations of an app, Site access, and Hosted Comments. Set the list with `update_member` and `projectIds`, the app ids from `list_apps`:

```bash
vitehub members update <id> --project-ids <docs-app-id> --project-ids <shop-app-id>
```

You can also set the list in the invitation, with `projectIds` in `invite_member`:

```bash
vitehub invitations create --email ada@example.com --project-ids <docs-app-id>
```

The person gets the list when they accept, through `accept_invitation` or the `/invite/<id>` page. An invitation without `projectIds` gives every app to a new member. A person who is already a member cannot accept another invitation to the same team.

- An empty list gives no app. `projectIds: null`, or `--project-ids null`, gives every app again.
- An app that the team links later is not in the list. Add it to give the member access.
- Owners and admins always reach every app. A list for an owner or admin is refused, and a new role of owner or admin removes the list.
- An API key of the member reaches only the apps that both the key and the list allow. `whoami` shows that list in `projectIds`.
- When an app moves to another team or is unlinked, it leaves every list of the old team.
- `list_members` shows the list of each member in `projectIds`, `null` for every app.

The app list sets which apps a member reaches. What the member can do in an app stays with the app's [`console.authorize`](/docs/console/access).

Removing an app from the list stops the Console from issuing new [Site access tokens](/docs/console/site-access) for that app. The app can still accept an existing Site access cookie until it expires, up to 12 hours after the Console signed the token.

## Permission rules

These are the rules of the Console team page.

- Only an owner can make a member an owner, change the role of an owner, remove an owner, or invite an owner.
- A team always keeps one owner. The last owner cannot be demoted or removed.
- An API key for some projects manages no members and accepts no invitations.
- A team-bound API key can list members and invitations for its own team, subject to your role. For member or invitation writes and for `invitations.mine`, use a key from `vitehub login`, a Console session, or an MCP grant.
- A person accepts an invitation only with the email that it was sent to.

## Invitations

Inviting an unlinked GitHub account requires [GitHub sign-in](/docs/console/self-host#sign-in-with-github). If it is not configured, invite by email instead.

The Console sends no email for an invitation, in the Console or here. `invitations.create` and `invitations.resend` return the `/invite/<id>` link, and you give it to the invited person. An invitation lasts 48 hours, and `resend` gives it 48 hours again. A team has at most 100 pending invitations. Repeating an invitation with the same email or GitHub login renews its link without changing the granted role. A repeat with `projectIds` replaces the app list of the invitation, and a repeat without it keeps the list. `invitations.list` shows the list of each invitation in `projectIds`, `null` for every app. Email and GitHub invitations use separate links. `invitations.mine` only shows invitations for a verified email on your account.

Pass `--email` or `--github`, not both. With `--github`, the Console asks GitHub for the numeric id of the login and binds the invitation to that id, not to the login. The Console shows the login instead of the email. If the GitHub account has already signed in to the Console, its email checks who can accept. If it has not, the invitation waits, and when that GitHub account signs in, or links GitHub to an existing account, the invitation takes the email of that account and works like any other invitation. A different account that later uses the same login name cannot take it. If GitHub does not know the login, or the Console account has no email, the call fails with a message to pass `--email` instead. A Console that restricts sign-in with `VITEHUB_MEMBERS` still refuses a person outside that list, with or without an invitation.

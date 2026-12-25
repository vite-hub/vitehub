---
title: Flags
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Define feature flags in one file. Change them for everyone, for some users, or for a percent of users from the CLI or MCP, with no deploy.
navigation.order: 1
icon: i-lucide-flag
---

::product-hero{install="vitehub add flags" headline="Change features for some users with no deploy." tagline="Define flags in one file. Read them with `useFlags()`. Change them with `vitehub flags set`."}
  :landing-demo{name="flags"}
::

## Use it when

| You need | Use |
| --- | --- |
| Turn a feature on for some users, a role, or a percent of users, without a deploy | Flags |
| Let each user turn a preview feature on or off for themselves | Flags with `userChoice: true` |
| Decide who can do an action | [Auth](/docs/auth) abilities, not Flags |
| Count requests per client | [Rate Limit](/docs/rate-limit) |

## Hosts

::support-matrix{rows="flags,database"}
::

Flags keeps rules and choices in the app's [Database](/docs/database).

## What you get

- [One file](/docs/flags/configure#define-the-flags): `server/flags.ts` declares each flag, its values, and its default in code.
- [Rules with no deploy](/docs/flags/configure#change-a-flag-with-no-deploy): turn a flag on for everyone, some users, some roles, or a percent of users.
- [User choice](/docs/flags/configure#let-users-choose): users set their own value when a flag has `userChoice: true`.
- [Safe with caches](/docs/flags/configure#cached-pages): cached pages never hold another user's values.
- [Typed values](/docs/flags/server-api): `useFlags()` returns the type of each flag.

## Limits

- A flag is not an access check. Check access with [Auth](/docs/auth).
- Without a signed-in user, rules with `users`, `roles`, or `percent` do not match, and the default applies.
- When the Database fails, every flag uses its default, and the request does not fail.

See [Limits and errors](/docs/flags/limits-and-errors).

## Next

- [Add a flag](/docs/flags/get-started)
- [Read the server API](/docs/flags/server-api)

::agent-only
Use Flags to change app behavior for everyone, some users, some roles, or a percent of users without a deploy. Do not use Flags for authorization.

Add Flags with `vitehub add flags`, which installs `@vite-hub/flags` and the Database packages and writes `server/flags.ts`. Put one `defineFlags()` default export from `vite-hub/flags` in `server/flags.ts`. Each flag has a `default` (a value or a function of `{ user }`), optional `values` for string flags, `public: true` to send it to the browser, and `userChoice: true` to let users set their own value. Read flags with `await useFlags(event)` on the server and `useFlags()` from `vite-hub/flags/vue` in Vue. Apply the migration for `vitehub_flags` and `vitehub_flag_users` with `vitehub database generate` and `vitehub database migrate`.

The order is: a stored rule without conditions, then the user's choice, then a stored rule with conditions (`users`, `roles`, `percent`, any one matches), then the default. Change rules with `vitehub flags set <flag> <value> [--users] [--roles] [--percent]` and `vitehub flags clear <flag>`. Check one user with `vitehub flags explain <flag> [user] [--role <role>]`; `explain` does not look up a user's role, so pass `--role` to check role rules or defaults. Runtime functions return `[error, data]`; `useFlags()` never fails a request.
::

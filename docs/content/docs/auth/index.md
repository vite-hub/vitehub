---
title: Auth
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Add sign-up, sign-in, and protected routes to your app with Better Auth, from one server file.
navigation.order: 1
icon: i-lucide-shield-check
---

::product-hero{install="vitehub add auth" headline="Add sign-in and sessions from one file." tagline="Define `server/auth.ts` with `vite-hub/auth` and guard routes with `withAuth()` from `vite-hub/auth/server`."}
  :landing-demo{name="auth"}
::

## Use it when

| You need | Use |
| --- | --- |
| User sign-in, sessions, and protected routes | Auth |
| Stored OAuth tokens to call third-party APIs | [Connections](/docs/connections) |
| Deploy settings and static server secrets | [Env](/docs/env) |

## Hosts

::support-matrix{rows="auth"}
::

[Compare Auth hosts](/docs/auth/hosts).

## What you get

- [Route and page guards](/docs/auth/protect-pages): wrap handlers in `withAuth()` or set `definePageMeta({ auth: 'user' })` on Nuxt pages.
- [Role and access checks](/docs/auth/server-api#authorize-access-routes): check Better Auth roles or custom `authorize` callbacks. Refused requests get `401` or `403`.
- [Vue session state](/docs/auth/server-api#use-it-at-runtime): call `useUserSession()` for `user`, `loggedIn`, and sign-in or sign-out helpers.
- [Database or stateless storage](/docs/auth/configure#keep-users-in-the-app-database): store users in your Database with `authDatabase()`, or use `stateless()` for social sign-in.
- [Shared abilities](/docs/auth/abilities): write synchronous rules in `shared/abilities.ts` and check them on server and client.

## Limits

- In production, set a database adapter, opt into `database: 'memory'` for one process, or use `preset: stateless()`.
- `access.routes` match literal paths with an optional trailing `/**`. The build rejects route rules that cache or prerender requests guarded by `access.routes`. Do not cache handlers that use `withAuth()` either.
- Stateless sessions skip `session.onRefresh`, so a banned user keeps access until expiry. Console page sizes run from 1 to 100.

See [Limits and errors](/docs/auth/limits-and-errors).

## Next

- [Create a session](/docs/auth/get-started)
- [Configure user storage](/docs/auth/configure)
- [Read the server API](/docs/auth/server-api)

::agent-only
Use Auth when the application needs sign-in, sessions, route protection, or Better Auth server plugins. Turn Auth on with `vitehub add auth`. Auth owns identity and session state. It does not automatically protect Agent, Console, or primitive routes.

Keep route access explicit. Configure `server/auth.ts` with `defineAuth()` from `vite-hub/auth` and its `access` policy, then wrap protected handlers with `withAuth()` or `withAuthorization()` from `vite-hub/auth/server`. For durable users in production, pass `database: authDatabase()` inline in `defineAuth()` and run `vitehub database generate` and `vitehub database migrate`.

Treat local session storage as development state unless the selected provider gives it durable storage. A signed-in user is not automatically an Agent Invoker.

Prove the flow with a real sign-in or session lookup, then request a protected route and inspect the generated route or provider output for the selected host.
::

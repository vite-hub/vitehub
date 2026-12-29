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

## How it works

::how-it-works
### [Turn on sign-in](/docs/auth/get-started#define-auth)

This file adds the sign-up, sign-in, and session routes to your app.

```ts [server/auth.ts] {3} fragment
export default defineAuth({
  appName: 'Lumen',
  emailAndPassword: { enabled: true },
})
```

| Request | Answer |
| --- | --- |
| `POST /api/auth/sign-up/email` | `200` and a session cookie |
| `GET /api/auth/get-session`, no cookie | `null` |

### [Read the signed-in user](/docs/auth/server-api#server-helpers)

The handler runs only with a session. Nobody else reaches your code.

```ts [server/api/profile.get.ts] {2} fragment
export default defineEventHandler(
  withAuth((_event, { user }) => ({
    id: user.id,
    email: user.email,
  })),
)
```

| `GET /api/profile` | Answer |
| --- | --- |
| Signed out | `401` `SIGNED_OUT` |
| Ada | `200` `{ "id": "u_1", "email": "ada@example.com" }` |

### [Guard a whole path](/docs/auth/server-api#authorize-access-routes)

The rule covers every route below the path, including ones you add later.

```ts [server/auth.ts] {3} fragment
access: {
  // Requests to these APIs need a session
  routes: ['/api/admin/**'],
},
```

| Request | Signed out | Signed in |
| --- | --- | --- |
| `/api/admin/users` | `401` | Runs |
| `/api/health` | Runs | Runs |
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

---
title: Protect a form
description: Require sign-in, check roles, tune rate limits, configure the honeypot, allow cross-site posts, and guard custom routes.
navigation.title: Protect
navigation.order: 8
navigation.kind: Guides
icon: i-lucide-shield-check
---

Control who can send a form, block spam, tune rate limits and body sizes, and reuse the same request guard on other routes.

```ts [shared/schemas.ts]
import * as v from 'valibot'

export const ContactSchema = v.object({
  email: v.pipe(v.string(), v.email('Enter a valid email.')),
  message: v.pipe(v.string(), v.trim(), v.minLength(10), v.maxLength(5000)),
})
```

## The checks in order

Each request to a form route passes these checks in order:

1. **Method.** Non-`POST` requests answer `405` with `Allow: POST`.
2. **Content type.** Only `application/json`, `application/x-www-form-urlencoded`, and `multipart/form-data` pass; other types answer `415`.
3. **Origin.** A present `Origin` header outside the app origin and `origins` answers `403` JSON.
4. **Body size.** Bodies larger than `maxBytes` answer `413`.
5. **Access (`authorize`).** Runs `authorize`; answers `401` when signed out, `403` when signed in, or a returned `Response`. A refused `authorize` uses no rate budget.
6. **Rate limit.** Counts per address against `rateLimit`; answers `429` with `Retry-After`.
7. **Body parse.** Parses JSON or form data; malformed input or a multipart file upload answers `400`.
8. **Honeypot.** A non-empty string in the honeypot field answers `202` and stops without storing or notifying.
9. **`Idempotency-Key` format.** A non-UUID `Idempotency-Key` header answers `400`.
10. **Validation.** Decodes form strings, validates with `schema`, and checks that output is JSON data; failures answer `400`.
11. **Store lookup and `onSubmit`.** Checks `Idempotency-Key` in the store, reserves it when needed, and runs `onSubmit`.
12. **Store and notify.** Stores the message unless `store: false`, sends `notify.email`, and answers `201`.

A browser HTML form (`application/x-www-form-urlencoded` or `multipart/form-data` with `Accept: text/html`) gets a `303` redirect back to its page for checks after origin, unless `authorize` or `onSubmit` returns a `Response`.

## Require sign-in

Set [`authorize: true`](/docs/forms/server-api#defineform) to require a signed-in [Auth](/docs/auth) user. If the app has no Auth, the forms handler throws [`FORMS_C0001`](/docs/forms/diagnostics/forms_c0001) when it loads.

```ts [server/forms/feedback.ts]
import { defineForm } from 'vite-hub/forms'
import { ContactSchema } from '../../shared/schemas'

export default defineForm({
  schema: ContactSchema,
  authorize: true,
})
```

### Check a role

Pass a callback to `authorize` for role or custom checks. The callback receives the full Auth `user`, with every field from your Auth Definition, and the Auth `session`.

For the role examples on this page, add Better Auth's `admin()` plugin to your Auth Definition, migrate the Auth tables, and [give a user the `admin` role](/docs/auth/configure#give-the-first-admin-role). Without a role in the Auth user, `hasRole()` denies access even when the caller is signed in.

```ts [server/forms/art.ts]
import { hasRole } from 'vite-hub/auth'
import { defineForm } from 'vite-hub/forms'
import { ContactSchema } from '../../shared/schemas'

export default defineForm({
  schema: ContactSchema,
  authorize: ({ user }) => hasRole(user, 'admin'),
})
```

### Accept guests and members

The `authorize` callback runs for signed-out callers too, with `user` and `session` set to `null`. Return `true` to allow guests and check a field for signed-in members:

```ts [server/forms/questions.ts]
import { defineForm } from 'vite-hub/forms'
import { ContactSchema } from '../../shared/schemas'

export default defineForm({
  schema: ContactSchema,
  authorize: ({ user }) => {
    if (!user) return true
    if (!user.emailVerified) return new Response('Verify your email first.', { status: 403 })
    return true
  },
})
```

Returning `false` answers `403`, or `401` when signed out. Returning a `Response` sends it as is, also to HTML forms. See [`authorize` context](/docs/forms/server-api#authorize-context).

### Guard every form with one rule

Add an [access route](/docs/auth/server-api#authorize-access-routes) to your existing role-enabled Auth Definition in `server/auth.ts`. New form files get the same rule automatically. Keep your existing providers, plugins, and access rules:

```ts [server/auth.ts] fragment
access: { routes: [{ route: '/_vitehub/forms/**', role: 'admin' }] },
```

### What is stored about the sender

Stored submissions keep only `id`, `name`, and `email` from the Auth user. When a user deletes their account, Auth deletes the submissions they sent while signed in. See [Let users delete their account](/docs/auth/configure#let-users-delete-their-account).

## Limit messages per address

Forms limits each sender address to 5 messages per `1m` by default. Change the budget with [`rateLimit`](/docs/forms/server-api#defineform), or set `rateLimit: false` to disable it. See [Limits](/docs/forms/limits-and-errors#limits) for the valid range.

```ts [server/forms/contact.ts]
import { defineForm } from 'vite-hub/forms'
import { ContactSchema } from '../../shared/schemas'

export default defineForm({
  schema: ContactSchema,
  rateLimit: { limit: 10, window: '15m' },
})
```

Forms reads the host client address, falls back to `cf-connecting-ip` on Cloudflare, and uses `'unknown'` if neither exists. IPv6 addresses count per `/64` network.

### Behind a reverse proxy

Behind a reverse proxy such as nginx, Caddy, or Docker ingress, all visitors share the proxy address. Raise `rateLimit` or set `rateLimit: false` and enforce the limit at the proxy.

### Share the count across instances

An app with a Database counts in the table `vitehub_rate_limit` of that Database, so every server process and every Cloudflare Worker isolate shares one budget. An app with `rateLimit` and `kv` in `vitehub()` and a shared KV store, such as Redis, Upstash, or a Postgres Database, counts there under the Rate Limit name `forms`. Without a Database, each process counts in memory. If the store fails, Forms logs the error and counts in memory.

## Catch bots with the honeypot

Forms checks a hidden field named `website` by default. If a request sends a non-empty string for that field, the route returns a fake success (`202` JSON, or `303` `?form=<name>.sent` for HTML forms) and skips validation, `onSubmit`, email, and storage.

Set [`honeypot`](/docs/forms/server-api#defineform) to rename the field when your schema already uses `website`, or set `honeypot: false` to disable it:

```ts [server/forms/signup.ts]
import { defineForm } from 'vite-hub/forms'
import { ContactSchema } from '../../shared/schemas'

export default defineForm({
  schema: ContactSchema,
  honeypot: 'company_url',
})
```

Pass the same field name on the client, such as `<FormHoneypot name="company_url" />` or `<AutoForm :honeypot="'company_url'" />`.

## Accept posts from another site

The route accepts requests from your app origin and requests without an `Origin` header. List extra origins in [`origins`](/docs/forms/server-api#defineform) to accept posts from another site:

```ts [server/forms/newsletter.ts]
import { defineForm } from 'vite-hub/forms'
import { ContactSchema } from '../../shared/schemas'

export default defineForm({
  schema: ContactSchema,
  origins: ['https://blog.example.com'],
})
```

The route sends no CORS headers, so only a native HTML `<form>` post works from another origin. `fetch()` and `submitForm()` work only from the app origin.

Behind a TLS proxy, Forms reads the app origin from `X-Forwarded-Proto` and `X-Forwarded-Host`. See [Run behind a reverse proxy](/docs/frameworks-hosts/node-self-hosted#run-behind-a-reverse-proxy).

## Raise the body size

Set [`maxBytes`](/docs/forms/server-api#defineform) to change the largest accepted body size. See [Limits](/docs/forms/limits-and-errors#limits) for the default and minimum.

```ts [server/forms/brief.ts]
import { defineForm } from 'vite-hub/forms'
import { ContactSchema } from '../../shared/schemas'

export default defineForm({
  schema: ContactSchema,
  maxBytes: 256 * 1024,
})
```

## Guard another route

Use [`guardRequest()`](/docs/forms/server-api#guardrequest) from `@vite-hub/forms/guard` on other public `POST` routes. It runs method, content type, origin, `maxBytes`, `check`, rate limit, body parse, and honeypot checks in order:

```ts [server/api/votes.post.ts] fragment
import { guardRequest } from '@vite-hub/forms/guard'

const [stopped, guarded] = await guardRequest(request, {
  key: 'votes',
  rateLimit: { limit: 10, window: '1h' },
  check: async request => await signedIn(request) ? undefined : { status: 401, message: 'Sign in to vote.' },
}, { rateLimit: countRequests })
if (stopped) return stopped
guarded.body
```

`check` runs after origin and `maxBytes` and before rate limiting and body parsing, so a refused request uses no rate budget. It receives a request copy with the bounded body and returns `{ status, message }` or a `Response` to stop the request.

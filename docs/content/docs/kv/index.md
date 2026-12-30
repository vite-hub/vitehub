---
title: KV
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Save small values such as settings under a key, and read them from any server route.
navigation.order: 1
icon: i-lucide-database-zap
---

::product-hero{install="vitehub add kv" headline="Save a setting, read it from any route." tagline="Use `kv.set()` and `kv.get()` with local files in development and your host's store in production."}
  :landing-demo{name="kv"}
::

## How it works

::how-it-works
### [Save a value](/docs/kv/get-started#write-one-key)

The key names the value. Each route uses the same store.

```ts [server/api/settings.put.ts] {2} fragment
const settings = await readBody(event)
const [error] = await kv.set('settings', settings)
if (error) throw error
```

| Key | Value |
| --- | --- |
| `settings` | `{ "theme": "dark" }` |

### [Read it by key](/docs/kv/server-api#use-it-at-runtime)

A missing key is not an error. It returns `null`.

```ts [server/api/settings.get.ts] {1} fragment
const [error, settings] = await kv.get('settings')
if (error) throw error
return Response.json(settings)
```

| `GET /api/settings` | Answer |
| --- | --- |
| Before the first save | `null` |
| After the save | `{ "theme": "dark" }` |
| After a restart | `{ "theme": "dark" }` |
::

## Use it when

| You need | Use |
| --- | --- |
| A small value that you read by its key, such as a setting, a flag, or a cursor | KV |
| Tables, joins, or queries over many rows | [Database](/docs/database) |
| A cap on requests for each user that holds across servers | [Rate Limit](/docs/rate-limit) |

## Hosts

::support-matrix{rows="kv"}
::

[Compare KV hosts](/docs/kv/hosts).

## Limits

- Cloudflare KV: keys up to 512 bytes, values up to 25 MiB, a `ttl` of at least 60 seconds, and 1,000 keys per binding `list()` request. `kv.list()` without a `limit` reads all matching pages. Cloudflare KV is eventually consistent and has no locks.
- Upstash: 10 MB for each request on the Free and Pay as you go plans.

See [Limits and errors](/docs/kv/limits-and-errors).

## Next

- [Save a value](/docs/kv/get-started)
- [Read the server API](/docs/kv/server-api)

::agent-only
Use KV for small values addressed by a key, such as flags, cursors, short-lived state, or counters that do not require relational queries.

Turn KV on with `vitehub add kv`. Where the host needs an explicit driver, such as Upstash on Netlify, pass it with `--option kv.driver=<driver>`. Keep key names and serialization in application code. KV operations are not a substitute for atomic Rate Limit enforcement or relational transactions.

Read or write many keys with `kv.getMany(keys)` and `kv.setMany([{ key, value }])`, not a loop of `get()` or `set()`. `setMany()` is not atomic. To run one job at a time while the lock is held, use `kv.lock(key, { ttl }).run(fn)` and return when `acquired` is `false`. Servers must share a store using `redis`, `database`, `upstash`, or `deno-kv`. The local `fs-lite` driver locks across the processes of one host only. Cloudflare KV returns `KV_OPERATION_UNSUPPORTED`. If the lock expires before the job finishes, another runner can acquire it. For work that must renew its hold, use a Database lease.

Prove put, get, list with a prefix, and delete. Restart local storage or query the hosted provider to confirm the durability you need.
::

---
title: KV
layout: landing
navigation.title: Overview
description: Save small values such as settings under a key, and read them from any server route.
navigation.order: 1
icon: i-lucide-database-zap
---

::product-hero{install="vitehub add kv" headline="Save a setting, read it from any route." tagline="Call `kv.set()` and `kv.get()` in any route. Use local files in dev, your host's store in production."}
  :landing-demo{name="kv"}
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

## What you get

- [Errors as values](/docs/kv/limits-and-errors): each call returns `[error, value]`, and the error has a `code`, a `why`, and a `fix`. A missing key returns `null`.
- [Named stores](/docs/kv/configure#configuration-options): open a store with `kv.store(name)` to keep data apart.
- [Many keys in one call](/docs/kv/server-api#read-and-write-many-keys): `kv.getMany()` and `kv.setMany()`.
- [Locks](/docs/kv/server-api#locks): `kv.lock()` stops two servers from running the same job.
- [Agent Capability](/docs/kv/agent-capability): an Agent reads and writes the same store as your routes.

## Limits

- Cloudflare KV: keys up to 512 bytes, values up to 25 MiB, a `ttl` of at least 60 seconds, and 1,000 keys for each `list()` request. It is eventually consistent and has no locks.
- Upstash: 10 MB for each request on the Free and Pay as you go plans.

Read [Limits and errors](/docs/kv/limits-and-errors) for each error code.

## Next

- [Save a value](/docs/kv/get-started)
- [Read the server API](/docs/kv/server-api)
- [Compare hosts](/docs/kv/hosts)

::agent-only
Use KV for small values addressed by a key, such as flags, cursors, short-lived state, or counters that do not require relational queries.

Turn KV on with `vitehub add kv`. Where the host needs an explicit driver, such as Upstash on Netlify, pass it with `--option kv.driver=<driver>`. Keep key names and serialization in application code. KV operations are not a substitute for atomic Rate Limit enforcement or relational transactions.

Read or write many keys with `kv.getMany(keys)` and `kv.setMany([{ key, value }])`, not a loop of `get()` or `set()`. `setMany()` is not atomic. To stop two servers from running the same job, use `kv.lock(key, { ttl }).run(fn)` and return when `acquired` is `false`. The `redis`, `database`, `upstash`, and `deno-kv` drivers lock across servers. The local `fs-lite` driver locks across the processes of one host only. Cloudflare KV returns `KV_OPERATION_UNSUPPORTED`. For work that must renew its hold, use a Database lease.

Prove put, get, list with a prefix, and delete. Restart local storage or query the hosted provider to confirm the durability you need.
::

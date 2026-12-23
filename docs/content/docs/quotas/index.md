---
title: Quotas
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Limit what each user can do on their plan. Reserve before the work, commit in the same Database batch as the work, and read what is left.
seo.title: Usage quotas per plan for Vite apps with ViteHub
navigation.order: 1
icon: i-lucide-gauge-circle
---

::product-hero{install="vitehub add quotas" headline="Limit each user by plan." tagline="Define plans in `server/quotas.ts`, reserve before the work, and commit the hold in your own `db.batch()`."}
  :landing-demo{name="quotas"}
::

## Use it when

| You need | Use |
| --- | --- |
| Monthly, daily, or hourly limits for each user and plan, such as 100 publishes a month | Quotas |
| A limit on a value that your rows hold, such as the bytes of the files of a user | Quotas, with a stock meter |
| Requests per second or per minute for each client | [Rate Limit](/docs/rate-limit) |

## Hosts

::support-matrix{rows="quotas"}
::

[Compare Quotas hosts](/docs/quotas/hosts).

## What you get

- [Reserve, then commit](/docs/quotas/server-api#reserve): concurrent requests never pass the limit together.
- [One batch with your writes](/docs/quotas/configure#commit-with-your-writes): `hold.statements()` adds the counts to your `db.batch()`. The count and the work succeed or fail together.
- [A guard for lost updates](/docs/quotas/configure#abort-the-batch-with-when): `when` is an SQL condition. When it is false, the whole batch rolls back and nothing counts.
- [Stock meters](/docs/quotas/configure#limit-a-stock-value): limit a value that your rows hold, such as stored bytes.
- [CLI, MCP, and Console](/docs/quotas/server-api#operations): `vitehub quotas list`, `read`, and `reset`.

## Limits

- A hold stops counting after 15 minutes. A commit after that still counts.
- Windows are UTC hours, days, and months.
- Each subject keeps one counter row for each meter and window.

See [Limits and errors](/docs/quotas/limits-and-errors).

## Next

- [Add a quota](/docs/quotas/get-started)
- [Read the server API](/docs/quotas/server-api)

::agent-only
Use Quotas to limit work for each user by plan. Turn Quotas on with `vitehub add quotas`, which creates `server/quotas.ts`. Run `vitehub database generate` for the tables.

Reserve before the work and commit after it. When the work writes to the Database, put `hold.statements()` in the same `db.batch()` as the writes. Use `when` when another request can change the same rows. Do not count with a read followed by a write.

Test that the limit holds under concurrent requests, that a false `when` rolls back the batch, and that `await using` releases a hold that the work did not commit.
::

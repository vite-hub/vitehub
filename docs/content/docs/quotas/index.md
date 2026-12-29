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

## How it works

::how-it-works
### [Define the plans](/docs/quotas/configure#choose-plans)

Each plan has a limit for each meter. `null` means no limit.

```ts [server/quotas.ts] {3-4} fragment
meters: { runs: { per: 'day' } },
plans: {
  free: { runs: 2 },
  pro: { runs: null },
},
plan: userId => userId.startsWith('pro-') ? 'pro' : 'free',
```

| User | Plan | Third run today |
| --- | --- | --- |
| `user-1` | `free` | `429` until midnight UTC |
| `pro-1` | `pro` | `200` |

### [Reserve, then commit](/docs/quotas/server-api#reserve)

A pending hold uses the limit, so requests at the same time cannot pass it together.

```ts [server/api/reports.post.ts] {1} fragment
const [error, hold] = await quotas.reserve(userId, { runs: 1 })
if (error) throw error
await using _ = hold
const report = await buildReport(userId)
const [commitError] = await hold.commit()
```

| After | Pending | Counted |
| --- | --- | --- |
| `reserve()` | 1 | 0 |
| `commit()` | 0 | 1 |
| `buildReport()` throws | 0 | 0 |

### [Commit with your writes](/docs/quotas/configure#commit-with-your-writes)

Put the count in the same batch as your rows.

```ts [server/api/publish.post.ts] {3} fragment
await db.batch([
  db.insert(schema.pages).values({ id, owner: userId, body, size, version: 1 }),
  ...hold.statements(),
])
```

| Batch | Page | Publishes counted |
| --- | --- | --- |
| Succeeds | Saved | 1 |
| Fails | Not saved | 0 |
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

## Limits

- Holds expire after 15 minutes. A late commit counts once if the hold row still exists.
- Windows are UTC hours, days, and months.
- Each subject keeps one counter row per meter and window.

See [Limits and errors](/docs/quotas/limits-and-errors).

## Next

- [Add a quota](/docs/quotas/get-started)
- [Read the server API](/docs/quotas/server-api)

::agent-only
Use Quotas to limit work for each user by plan. Turn Quotas on with `vitehub add quotas`, which installs `@vite-hub/quotas` and the Database packages and creates `server/quotas.ts`. Run `vitehub database generate` for `vitehub_quota_usage` and `vitehub_quota_holds`. The dev server applies pending migrations on start; apply migrations before serving on a deployed hosted database or Cloudflare D1.

Reserve with `quotas.reserve(subject, amounts, { key })` from `vite-hub/quotas` (which also exports `quotasErrors`) before the work. `subject` must be a non-empty string (`QUOTAS_INPUT_INVALID` otherwise, checked before `plan()` runs). If `plan()` returns a name outside `plans`, `reserve()` and `read()` return `QUOTAS_PLAN_UNKNOWN` (500); if `plan()` throws, they return `QUOTAS_PLAN_FAILED` (503) with the cause. An exceeded `per` meter returns `QUOTAS_EXCEEDED` with status 429 and `Retry-After`; a stock meter returns 403. ViteHub writes `.vitehub/quotas.d.ts` so meter names are typed and `record()`, `list()`, and `reset()` accept only `per` meters.

When the work writes to the Database, call `useDatabase()` from `vite-hub/database` and put `...hold.statements()` in `db.batch([...])`, or pass `{ transaction: tx }` to await them inside `db.transaction()` (keeping `await using _ = hold` so a rollback releases the hold). Use `when` to roll back the whole batch on a false SQL condition (`quotas.aborted(cause)` returns `QUOTAS_ABORTED`, 409). Calling `hold.statements()` on a settled hold throws `QUOTAS_HOLD_SETTLED` (`hold.commit()` returns it). After 15 minutes a hold stops counting toward limits and its key is free again. A late commit counts once in the original window while the hold row exists, even beyond 24 hours. A reserve for the same subject deletes holds that expired at least 24 hours ago. After a commit, cleanup, or user deletion removes the row, the same statements count nothing. Do not count with a read followed by a write.

Test that the limit holds under concurrent requests, that a false `when` rolls back the batch, and that `await using` releases an uncommitted hold.
::

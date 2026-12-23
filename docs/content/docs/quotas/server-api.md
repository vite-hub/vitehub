---
title: Quotas server API
description: Reference for defineQuotas(), quotas.reserve(), holds, record(), read(), list(), reset(), aborted(), the tables, and the operations.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

Check the signatures, options, and return values of `@vite-hub/quotas`.

## Public imports

| Import path | Exports |
| --- | --- |
| `vite-hub/quotas` | `defineQuotas()`, `quotas`, `createQuotas()`, `quotaHoldTtlMs`, and the types |
| `vite-hub/quotas/runtime` | `installQuotas()`, `installedQuotas()` |
| `vite-hub/quotas/database` | `quotasSchema`, `quotasPostgresSchema`, `quotasTables`, `quotasPostgresTables`, `quotasTableNames` |
| `vite-hub/quotas/operations` | `quotasOperations` |

## `defineQuotas()`

Default-export `defineQuotas()` from `server/quotas.ts`.

| Option | Type | Description |
| --- | --- | --- |
| `meters` | `Record<string, { per: 'hour' \| 'day' \| 'month' } \| { current: (subject: string) => SQL }>` | The things that you count. [Choose meters](/docs/quotas/configure#choose-meters) |
| `plans` | `Record<string, Record<meter, number \| null>>` | A limit for each meter in each plan. `null` is no limit. |
| `plan` | `(subject: string) => string \| Promise<string>` | The plan name of a subject. |

## Reserve

`quotas.reserve(subject, amounts, options?)` keeps the amounts for the subject. It returns `[error, hold]`.

| Argument | Type | Description |
| --- | --- | --- |
| `subject` | `string` | Usually a user id. |
| `amounts` | `Record<meter, number>` | Whole numbers of 0 or more. An amount of 0 always passes. |
| `options.key` | `string` | Only one pending hold of the subject can have this key. [Keep one hold per record](/docs/quotas/configure#keep-one-hold-per-record) |

A reserve passes when `used + amount <= limit` for each meter with an amount above 0 and a limit. `used` is the counter of the current window, or the `current` value of a stock meter, plus the pending holds of the subject. A reserve also removes the expired holds of the subject.

## The hold

| Member | Type | Description |
| --- | --- | --- |
| `id`, `subject`, `amounts` | | The reserve. |
| `createdAt`, `expiresAt` | `number` | Milliseconds since the epoch. A hold expires 15 minutes after the reserve. |
| `statements(options?)` | `(options?: { when?: SQL }) => unknown[]` | The statements that count the hold and remove it, for `db.batch()`. [Commit with your writes](/docs/quotas/configure#commit-with-your-writes) |
| `commit(actual?)` | `(actual?: Record<meter, number>) => Promise<[error, undefined]>` | Counts the hold alone. `actual` replaces reserved amounts. |
| `release()` | `() => Promise<void>` | Removes the hold without counting it. |
| `[Symbol.asyncDispose]` | | `await using` releases the hold unless it was committed. |

A commit counts in the window of the reserve, also when the hold expired. A commit adds only `per` meters to the counters. A stock meter counts only while the hold is pending.

## Other functions

| Function | Returns | Description |
| --- | --- | --- |
| `quotas.record(subject, amounts)` | `[error, undefined]` | Counts work that is already done. It never refuses. Only `per` meters. |
| `quotas.read(subject)` | `[error, { plan, meters }]` | For each meter: `used`, `limit`, `remaining`, and `resetAt`. |
| `quotas.list({ meter?, limit? })` | `[error, rows]` | The subjects that used the most of the `per` meters in the current window: `subject`, `meter`, `window`, `used`. |
| `quotas.reset(subject, meter)` | `[error, undefined]` | Sets a `per` meter to 0 for the current window. |
| `quotas.aborted(error)` | `ResultError \| undefined` | `QUOTAS_ABORTED` when the batch failed on a false `when`. |

## Tables

| Table | Rows |
| --- | --- |
| `vitehub_quota_usage` | One counter for each `subject`, `meter`, and `window`, such as `2026-12` for a month. |
| `vitehub_quota_holds` | The pending holds. A commit or a release removes the row. |

When the app removes the data of a user, Quotas removes the rows of that subject.

## Operations

| Operation | CLI | Description |
| --- | --- | --- |
| `quotas.list` | `vitehub quotas list` | The subjects that used the most in the current window. |
| `quotas.read` | `vitehub quotas read <subject>` | The plan and meters of a subject. |
| `quotas.reset` | `vitehub quotas reset <subject> <meter>` | Sets a `per` meter to 0. It asks for confirmation. |

The same operations are MCP tools and the **Quotas** Console section.

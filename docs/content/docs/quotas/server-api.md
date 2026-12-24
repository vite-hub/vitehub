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
| `vite-hub/quotas` | `defineQuotas()`, `quotas`, `quotasErrors`, and the types |
| `vite-hub/quotas/operations` | `quotasOperations` |

ViteHub writes `.vitehub/quotas.d.ts` from `server/quotas.ts` and the default Database dialect. Meter names are typed in `reserve()`, `hold.commit()`, `record()`, `list()`, and `reset()`. `record()`, `list()`, and `reset()` accept only `per` meters, and `hold.statements()` matches the Database dialect (`sqlite` or `pg`). In Nuxt with server auto-imports enabled, `defineQuotas` and `quotas` are auto-imported.

## `defineQuotas()`

Default-export `defineQuotas()` from `server/quotas.ts`.

| Option | Type | Description |
| --- | --- | --- |
| `meters` | `Record<string, { per: 'hour' \| 'day' \| 'month' } \| { current: (subject: string) => SQL }>` | The things that you count. [Choose meters](/docs/quotas/configure#choose-meters) |
| `plans` | `Record<string, Record<meter, number \| null>>` | A limit for each meter in each plan. `null` is no limit. |
| `plan` | `(subject: string) => string \| Promise<string>` | The plan name of a subject. |

An invalid definition throws [`QUOTAS_DEFINITION_INVALID`](/docs/quotas/diagnostics/quotas_definition_invalid) at start. If `plan()` returns a name that is not in `plans`, `reserve()` and `read()` return [`QUOTAS_PLAN_UNKNOWN`](/docs/quotas/diagnostics/quotas_plan_unknown) (`500`). If `plan()` throws, they return [`QUOTAS_PLAN_FAILED`](/docs/quotas/diagnostics/quotas_plan_failed) (`503`) with the thrown error in `error.cause`.

## Reserve

`quotas.reserve(subject, amounts, options?)` keeps the amounts for the subject. It returns `[error, hold]`.

| Argument | Type | Description |
| --- | --- | --- |
| `subject` | `string` | Non-empty string, usually a user id. An empty string or non-string returns [`QUOTAS_INPUT_INVALID`](/docs/quotas/diagnostics/quotas_input_invalid) (`400`) before `plan()` runs. |
| `amounts` | `Record<meter, number>` | Whole numbers of 0 or more. An amount of 0 always passes. |
| `options.key` | `string` | Only one pending hold of the subject can have this key. A second pending hold with the same key returns [`QUOTAS_BUSY`](/docs/quotas/diagnostics/quotas_busy) (`409`). [Keep one hold per record](/docs/quotas/configure#keep-one-hold-per-record) |

A reserve passes when `used + amount <= limit` for each meter with an amount above 0 and a limit, or fails with [`QUOTAS_EXCEEDED`](/docs/quotas/diagnostics/quotas_exceeded). `used` is the counter of the current window plus pending holds created in that window, or the `current` value of a stock meter plus all pending holds of the subject. A reserve also frees the keys of expired holds of the subject and deletes holds that expired more than 24 hours ago.

## The hold

| Member | Type | Description |
| --- | --- | --- |
| `id`, `subject`, `amounts` | | The reserve. |
| `createdAt`, `expiresAt` | `number` | Milliseconds since the epoch. A hold expires 15 minutes after the reserve. |
| `statements(options?)` | `(options?: { when?: SQL, transaction?: object }) => QuotaStatement[]` | The statements that count the hold and remove it, for `db.batch()` or `db.transaction()`. They match the app's Database dialect. [Commit with your writes](/docs/quotas/configure#commit-with-your-writes) |
| `commit(actual?)` | `(actual?: Record<meter, number>) => Promise<[error, undefined]>` | Counts the hold alone. `actual` replaces reserved amounts. |
| `release()` | `() => Promise<void>` | Removes the hold without counting it. |
| `[Symbol.asyncDispose]` | | `await using` releases the hold unless it was committed. After a commit it does nothing. |

`hold.statements()` is synchronous and throws [`QUOTAS_HOLD_SETTLED`](/docs/quotas/diagnostics/quotas_hold_settled) (`409`) if the hold is already committed or released. `hold.commit()` returns `[error, undefined]` with [`QUOTAS_HOLD_SETTLED`](/docs/quotas/diagnostics/quotas_hold_settled) in the same case.

A hold stops counting toward limits after 15 minutes and its key is free again, while its row stays for 24 more hours. A commit always needs that row and counts in the reserve's window: within those 24 hours a late commit counts once and running the same statements again counts nothing; later than 24 hours after expiry, or after the user was deleted, a commit counts nothing.

With `transaction`, `hold.statements({ transaction: tx })` builds statements on that Drizzle transaction so you can `await` them inside `db.transaction()`. The hold stays pending in memory, so keep `await using _ = hold`: after a commit its release query finds no row, and after a rollback it removes the hold right away. See [Commit inside a transaction](/docs/quotas/configure#commit-inside-a-transaction).

A commit adds only `per` meters to `vitehub_quota_usage`. A stock meter counts only while the hold is pending.

## Other functions

| Function | Returns | Description |
| --- | --- | --- |
| `quotas.record(subject, amounts)` | `[error, undefined]` | Counts work that is already done. Never refuses on limits. Only `per` meters; refuses an empty subject with [`QUOTAS_INPUT_INVALID`](/docs/quotas/diagnostics/quotas_input_invalid). |
| `quotas.read(subject)` | `[error, { plan, meters }]` | For each meter: `used`, `limit`, `remaining`, and `resetAt`. Refuses an empty subject with [`QUOTAS_INPUT_INVALID`](/docs/quotas/diagnostics/quotas_input_invalid) and an unknown plan with [`QUOTAS_PLAN_UNKNOWN`](/docs/quotas/diagnostics/quotas_plan_unknown). |
| `quotas.list({ meter?, limit? })` | `[error, rows]` | Top subjects for `per` meters in the current window: `subject`, `meter`, `window`, `used`. `limit` defaults to `20`, range `1` to `500`. |
| `quotas.reset(subject, meter)` | `[error, undefined]` | Sets a `per` meter to 0 for the current window (does not clear pending holds). Refuses an empty subject or a stock meter with [`QUOTAS_INPUT_INVALID`](/docs/quotas/diagnostics/quotas_input_invalid). |
| `quotas.aborted(error)` | `ResultError \| undefined` | [`QUOTAS_ABORTED`](/docs/quotas/diagnostics/quotas_aborted) (`409`) when a batch or transaction failed on a false `when`. |

See [Quotas diagnostics](/docs/quotas/diagnostics) for every error code, status, and fix.

## Tables

| Table | Rows |
| --- | --- |
| `vitehub_quota_usage` | One counter for each `subject`, `meter`, and `window`, such as `2026-12` for a month. |
| `vitehub_quota_holds` | Pending holds. A commit or a release removes the row. |

When Auth deletes a user, Quotas removes the rows of that subject from both tables.

## Operations

| Operation | CLI | Description |
| --- | --- | --- |
| `quotas.list` | `vitehub quotas list [--meter <meter>] [--limit <n>]` | Top subjects in the current window. |
| `quotas.read` | `vitehub quotas read <subject>` | Plan and meters of a subject. |
| `quotas.reset` | `vitehub quotas reset <subject> <meter>` | Sets a `per` meter to 0. Asks for confirmation (`--yes` skips the prompt). |

The app's MCP server exposes all three operations. The Console **Quotas** view shows `quotas.list`.

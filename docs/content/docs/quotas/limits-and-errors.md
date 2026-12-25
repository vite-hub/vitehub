---
title: Quotas limits and errors
description: Fixed limits of Quotas, hold expiry and late commits, and where to find every error code.
navigation.title: Limits and errors
navigation.order: 6
icon: i-lucide-circle-alert
---

Check the fixed limits of Quotas and how its errors behave.

## Limits

| Limit | Value |
| --- | --- |
| Subject | Non-empty string. An empty string or non-string returns [`QUOTAS_INPUT_INVALID`](/docs/quotas/diagnostics/quotas_input_invalid) (`400`) before `plan()` runs. |
| Hold time to live | 15 minutes. After 15 minutes the hold stops counting toward limits and its key is free again. |
| Late commits | A late commit counts once in the original window while the hold row exists, even beyond 24 hours. A reserve for the same subject deletes holds that expired at least 24 hours ago. After a commit, cleanup, or user deletion removes the row, the same statements count nothing. |
| Windows | UTC hour, day, and month. |
| Amounts | Whole numbers of 0 or more. `0` always passes. |
| `quotas.list` page (`limit`) | Default `20`, range `1` to `500`. |

## Errors

Async runtime calls return `[error, data]` tuples. Two calls throw directly: `hold.statements()` throws [`QUOTAS_HOLD_SETTLED`](/docs/quotas/diagnostics/quotas_hold_settled) (`409`) on a hold that is already committed or released, and calling `quotas.*` without `server/quotas.ts` throws [`QUOTAS_NOT_INSTALLED`](/docs/quotas/diagnostics/quotas_not_installed).

Throw a returned error from a route, and Nitro answers with its status and headers. A refused reserve returns [`QUOTAS_EXCEEDED`](/docs/quotas/diagnostics/quotas_exceeded) with status `429` and a `Retry-After` header for a `per` meter, or status `403` (without `Retry-After`) for a stock meter. Its `error.data` has `meter`, `used`, `limit`, `requested`, `resetAt`, and `retryAfter` (for `per` meters).

Browse [Quotas diagnostics](/docs/quotas/diagnostics) for every error code, status, and fix.

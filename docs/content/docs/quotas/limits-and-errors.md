---
title: Quotas limits and errors
description: Fixed limits, the status of each Quotas error, and the QUOTAS diagnostic codes.
navigation.title: Limits and errors
navigation.order: 6
icon: i-lucide-circle-alert
---

Check the fixed limits of Quotas and the error that each call can return.

## Limits

| Limit | Value |
| --- | --- |
| Hold time to live | 15 minutes. A hold then stops counting, but a commit still counts. |
| Windows | UTC hour, day, and month |
| Amounts | Whole numbers of 0 or more |
| `quotas.list` page (`limit`) | 20, range 1 to 500 |

## Errors

Runtime calls return `[error, data]` tuples. Throw the error from a route, and Nitro answers with its status and headers.

| Code | Status | When |
| --- | --- | --- |
| `QUOTAS_EXCEEDED` | `429` with `Retry-After` | A `per` meter would pass its limit. `error.data` has `meter`, `used`, `limit`, `requested`, `resetAt`, and `retryAfter`. |
| `QUOTAS_EXCEEDED` | `403` | A stock meter would pass its limit. `resetAt` is `null`. |
| `QUOTAS_BUSY` | `409` | Another pending hold of the subject has the same `key`. |
| `QUOTAS_ABORTED` | `409` | The `when` condition was false, so the batch rolled back. `quotas.aborted(error)` returns it. |
| `QUOTAS_HOLD_SETTLED` | `409` | The hold is already committed or released. |
| `QUOTAS_INPUT_INVALID` | `400` | An unknown meter, an amount that is not a whole number of 0 or more, or a plan name that `plans` does not have. |
| `QUOTAS_DATABASE_FAILED` | `503` | The Database or `plan()` failed. `error.cause` has the original error. |

## Diagnostics

Start and build checks throw diagnostics. Browse [Quotas diagnostics](/docs/quotas/diagnostics) for the fix of each code.

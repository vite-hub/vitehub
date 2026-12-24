---
title: Quotas limits and errors
description: Fixed limits of Quotas and the errors that its calls return.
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

Runtime calls return `[error, data]` tuples. Throw the error from a route, and Nitro answers with its status and headers. A refused reserve has status `429` and a `Retry-After` header for a `per` meter, or `403` for a stock meter. Its `error.data` has `meter`, `used`, `limit`, `requested`, `resetAt`, and `retryAfter`. Browse [Quotas diagnostics](/docs/quotas/diagnostics) for the status and fix of each code.

---
title: Forms limits and errors
description: Default and fixed limits, reverse-proxy and multi-instance rate limiting, and FORMS diagnostic codes.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Limits

Change `maxBytes` and `rateLimit` in `defineForm()`. Metadata caps are fixed. Pass `limit` to `forms.list` for page size.

| Limit | Default or cap | Configurable |
| --- | --- | --- |
| Body size (`maxBytes`) | 64 KB, minimum 1,024 bytes | `defineForm()` |
| Messages per address (`rateLimit`) | 5 per `1m`, minimum `limit` of 1 | `defineForm()` |
| Page path (`_page`) | 2,000 characters | Fixed |
| Anchor selector (`_anchor.selector`) | 500 characters | Fixed |
| Selected text (`_anchor.exact`) | 1,000 characters | Fixed |
| Anchor context (`_anchor.prefix`, `_anchor.suffix`) | 64 characters each | Fixed |
| `forms.list` page (`limit`) | 100, range 1 to 500 | Call option |

Forms reads the host client address, falling back to `cf-connecting-ip` on Cloudflare and `'unknown'` if neither exists. IPv6 addresses count per `/64` network. Behind a reverse proxy such as nginx, Caddy, or Docker ingress, all visitors share the proxy address; raise `rateLimit` or set `rateLimit: false` and limit at the proxy.

Each server process and each Cloudflare Worker isolate counts in memory by default. To give all instances one budget, enable `rateLimit` and `kv` in `vitehub()` with a Redis or Upstash KV store, or a Postgres Database. Forms then counts under the Rate Limit name `forms`. If that store fails, Forms logs the error and counts in memory.

## Errors

Invalid `defineForm()` options and build checks throw. Inbox methods and `submitForm()` return `[error, data]`. Open any code below or browse [Forms diagnostics](/docs/forms/diagnostics) for full fix steps.

| Code | Cause |
| --- | --- |
| [`FORMS_C0001`](/docs/forms/diagnostics/forms_c0001) | Invalid `defineForm()` option, missing default export, or `authorize: true` without Auth. |
| [`FORMS_B0001`](/docs/forms/diagnostics/forms_b0001) | Invalid file name in `server/forms/` or duplicate form name. |
| [`FORMS_B0002`](/docs/forms/diagnostics/forms_b0002) | Production build stores messages with no Database. Dev servers use memory. |
| [`FORMS_DATABASE_MISSING`](/docs/forms/diagnostics/forms_database_missing) | Configured Database is missing at runtime. |
| [`FORMS_TABLES_MISSING`](/docs/forms/diagnostics/forms_tables_missing) | Missing `vitehub_form_submissions` table. Run database generate and migrate. |
| [`FORMS_R0001`](/docs/forms/diagnostics/forms_r0001) | Database read or write failed. Read `error.cause`. |
| [`FORMS_R0002`](/docs/forms/diagnostics/forms_r0002) | No submission matches that `id`. |
| [`FORMS_NOT_INSTALLED`](/docs/forms/diagnostics/forms_not_installed) | `forms.*` operation ran in an app with no forms. |
| [`FORMS_SUBMISSION_STATUS_INVALID`](/docs/forms/diagnostics/forms_submission_status_invalid) | `setStatus()` status is not `open`, `done`, or `spam`. |
| [`FORMS_FIELD_NOT_DRAWABLE`](/docs/forms/diagnostics/forms_field_not_drawable) | Field or root type cannot be drawn on that surface. |
| [`FORMS_AUTOFORM_SCHEMA_INVALID`](/docs/forms/diagnostics/forms_autoform_schema_invalid) | `AutoForm` schema is not a Valibot `v.object()`. |
| [`FORMS_SUBMIT_INVALID`](/docs/forms/diagnostics/forms_submit_invalid) | `submitForm()` got `400` field validation issues. |
| [`FORMS_SUBMIT_FAILED`](/docs/forms/diagnostics/forms_submit_failed) | `submitForm()` got another HTTP error or network failure (`status: 0`). |

---
title: Forms limits and errors
description: Default and fixed limits, error handling patterns, and FORMS diagnostic codes.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

Check default and fixed limits, see how Forms reports errors, and look up every `FORMS_*` diagnostic code.

## Limits

Change `maxBytes`, `rateLimit`, and `honeypot` in `defineForm()`. Metadata caps and the `Idempotency-Key` format are fixed. Pass `limit` to `forms.list` for page size.

| Limit | Default or cap | Configurable |
| --- | --- | --- |
| Body size (`maxBytes`) | 64 KB, minimum 1,024 bytes | `defineForm()` |
| Messages per address (`rateLimit`) | 5 per `1m`, minimum `limit` of 1 | `defineForm()` |
| Page path (`_page`) | 2,000 characters | Fixed |
| Anchor selector (`_anchor.selector`) | 500 characters | Fixed |
| Selected text (`_anchor.exact`) | 1,000 characters | Fixed |
| Anchor context (`_anchor.prefix`, `_anchor.suffix`) | 64 characters each | Fixed |
| `forms.list` page (`limit`) | 100, range 1 to 500 | Call option |
| Honeypot answer (`honeypot`) | `202 { ok: true }` (or `303` `?form=<name>.sent`), nothing stored | `defineForm()` |
| `Idempotency-Key` header | UUID only (non-UUID answers `400`) | Fixed |

See [Limit messages per address](/docs/forms/protect#limit-messages-per-address) for client address detection, reverse proxies, and multi-instance counting.

## Handle errors

Configuration, build, and schema-drawing checks throw diagnostics: `defineForm()`, build discovery, `formFields()`, `toElicitation()`, `toChatModal()`, and `AutoForm` schema checks.

Runtime and client calls return `[error, data]` tuples instead of throwing: `submitForm()`, `checkForm()`, `readElicitation()`, `readChatModal()`, and the inbox methods (`list()`, `get()`, `setStatus()`).

Read `error.code`, `error.fix`, `error.status`, and `fieldErrors(error)` after `submitForm()`:

```ts [app/lib/submit-contact.ts]
import { fieldErrors, submitForm } from 'vite-hub/forms/client'

export async function sendMessage(email: string, message: string) {
  const [error, data] = await submitForm('contact', { email, message })
  if (!error) return { id: data.id }

  if (error.code === 'FORMS_SUBMIT_INVALID') {
    return { status: error.status, fields: fieldErrors(error), fix: error.fix }
  }
  return { code: error.code, status: error.status, fix: error.fix }
}
```

## Errors

Open any code below or browse [Forms diagnostics](/docs/forms/diagnostics) for full fix steps.

**Build and definition**

| Code | Cause |
| --- | --- |
| [`FORMS_C0001`](/docs/forms/diagnostics/forms_c0001) | Invalid `defineForm()` option, missing default export, or `authorize: true` without Auth. |
| [`FORMS_B0001`](/docs/forms/diagnostics/forms_b0001) | Invalid file name in `server/forms/` or duplicate form name. |
| [`FORMS_B0002`](/docs/forms/diagnostics/forms_b0002) | Production build stores messages with no Database. Dev servers use memory. |
| [`FORMS_FIELD_NOT_DRAWABLE`](/docs/forms/diagnostics/forms_field_not_drawable) | Field or root type cannot be drawn on that surface. |
| [`FORMS_AUTOFORM_SCHEMA_INVALID`](/docs/forms/diagnostics/forms_autoform_schema_invalid) | `AutoForm` schema is not a Valibot `v.object()`. |

**Runtime**

| Code | Cause |
| --- | --- |
| [`FORMS_DATABASE_MISSING`](/docs/forms/diagnostics/forms_database_missing) | Configured Database is missing at runtime. |
| [`FORMS_TABLES_MISSING`](/docs/forms/diagnostics/forms_tables_missing) | Missing `vitehub_form_submissions` table. Run database generate and migrate. |
| [`FORMS_R0001`](/docs/forms/diagnostics/forms_r0001) | Database read or write failed. Read `error.cause`. |
| [`FORMS_R0002`](/docs/forms/diagnostics/forms_r0002) | No submission matches that `id`. |
| [`FORMS_NOT_INSTALLED`](/docs/forms/diagnostics/forms_not_installed) | `forms.*` operation ran in an app with no forms. |
| [`FORMS_SUBMISSION_STATUS_INVALID`](/docs/forms/diagnostics/forms_submission_status_invalid) | `setStatus()` status is not `open`, `done`, or `spam`. |

**Client**

| Code | Cause |
| --- | --- |
| [`FORMS_SUBMIT_INVALID`](/docs/forms/diagnostics/forms_submit_invalid) | `submitForm()` got `400` field validation issues. |
| [`FORMS_SUBMIT_FAILED`](/docs/forms/diagnostics/forms_submit_failed) | `submitForm()` got another HTTP error or network failure (`status: 0`). |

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

After `submitForm()`, show messages next to fields and keep the whole-form issues separately. Keep `error.message` for failures with no issues, including some HTTP `400` responses. See [Read errors](/docs/forms/client#read-errors) for the client error contract.

```ts [app/lib/submit-contact.ts]
import { fieldErrors, submitForm } from 'vite-hub/forms/client'

export async function sendMessage(email: string, message: string) {
  const [error, data] = await submitForm('contact', { email, message })
  if (!error) return { id: data.id }

  return {
    code: error.code,
    status: error.status,
    fields: fieldErrors(error),
    formIssues: error.issues.filter(issue => issue.path.length === 0).map(issue => issue.message),
    message: error.message,
    fix: error.fix,
  }
}
```

## Errors

Browse [Forms diagnostics](/docs/forms/diagnostics) to look up a build, runtime, or client error by code. Each code has its own page with fix steps.

If the submission table is missing in production, [apply the migration to the deployed database](/docs/database/migrations#migrate-when-you-deploy), not just your local database. See [FORMS_TABLES_MISSING](/docs/forms/diagnostics/forms_tables_missing).

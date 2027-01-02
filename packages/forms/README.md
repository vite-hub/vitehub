# @vite-hub/forms

`@vite-hub/forms` validates, guards, stores, and notifies on form submissions from one schema. See the [Forms docs](https://vitehub.dev/docs/forms) for ViteHub app setup and guides.

## Exports

| Entry | Purpose |
| --- | --- |
| `@vite-hub/forms` | `defineForm()`, `handleFormRequest()`, `createFormsInbox()`, `createMemoryFormsStore()`, `formFields()`, `checkForm()`, `fieldErrors()`, `toElicitation()`, `readElicitation()`, `toChatModal()`, `readChatModal()`, `chatModalErrors()` |
| `@vite-hub/forms/client` | `submitForm()`, `fieldErrors()`, `formRoute()` |
| `@vite-hub/forms/vue` | `AutoForm`, `FormHoneypot`, `useFormAction()`, `describeFormFields()`, plus client helpers |
| `@vite-hub/forms/formisch` | `useFormSubmit()` for `@formisch/vue` |
| `@vite-hub/forms/guard` | `guardRequest()` for other public `POST` endpoints |
| `@vite-hub/forms/database` | `formsSchema`, `formsTables`, `formsTableNames`, `createDrizzleFormsStore()` |
| `@vite-hub/forms/runtime` | `createFormsHandler()`, `installedForms()` |
| `@vite-hub/forms/operations` | `formsOperations` for `forms.list`, `forms.get`, and `forms.mark` |
| `@vite-hub/forms/vite` | `hubForms()`, which `vitehub()` adds for you, `discoverForms()`, `formsConsoleSection`. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040). |

## Server

Define a form with `defineForm()` and handle requests with `handleFormRequest()`:

```ts fragment
import * as v from "valibot"
import { defineForm, handleFormRequest } from "@vite-hub/forms"

export const contact = defineForm({
  schema: v.object({
    email: v.pipe(v.string(), v.email()),
    message: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(5000)),
  }),
  notify: { email: { to: "you@example.com", replyTo: "email" } },
})

export default {
  fetch: (request: Request) => handleFormRequest("contact", contact, request, { store, email, rateLimit }),
}
```

## User reference

- [Configure a form](https://vitehub.dev/docs/forms/configure) for file naming, schemas, Database migrations, `store: false`, `notify.email`, and `onSubmit`.
- [Protect a form](https://vitehub.dev/docs/forms/protect) for the request check order, `authorize`, `rateLimit`, `honeypot`, `origins`, `maxBytes`, and `guardRequest()`.
- [Forms server API](https://vitehub.dev/docs/forms/server-api) for [public imports](https://vitehub.dev/docs/forms/server-api#public-imports), `defineForm()`, HTTP responses, `Idempotency-Key` retries, and `installedForms()`.
- [Forms in Vue](https://vitehub.dev/docs/forms/vue) and [Send a form from any client](https://vitehub.dev/docs/forms/client) for `AutoForm`, `useFormAction()`, `FormHoneypot`, `useFormSubmit()`, and `submitForm()`.
- [One schema in MCP and chat](https://vitehub.dev/docs/forms/mcp-and-chat) for `formFields()`, `checkForm()`, `toElicitation()`, `readElicitation()`, `toChatModal()`, `readChatModal()`, and `chatModalErrors()`.
- [Read the Forms inbox](https://vitehub.dev/docs/forms/inbox) and [Limits and errors](https://vitehub.dev/docs/forms/limits-and-errors) for CLI/Console triage, limits, and `FORMS_*` codes.

## Contributor contracts

### Form data decoding

For the fields that `formFields()` reads, from a Valibot object or a schema with a Standard JSON Schema such as Zod, non-JSON form data is decoded before validation: number inputs and numeric select choices become numbers, checked boolean fields become `true`, and omitted boolean fields become `false`. Empty number inputs and select placeholders become `undefined`. An empty text input is left out only if the schema allows the key to be absent (`optional()` allows omission, `nullable()` alone does not); when the key must be present, the schema checks the empty string. JSON keeps its input types.

A field that no surface can draw, such as a date, stays as it is. Other fields still decode if the schema converter provides their field schemas; if the converter fails for the whole object and cannot skip the unsupported field, no fields are decoded. Valibot's `strictObject`, `looseObject`, and `objectWithRest` decode their named fields like `object`. An array of these values decodes too, although no surface draws it: each control sends the same `name`, one value becomes `[value]`, no value of a required array becomes `[]`, and each item decodes like a field of its type.

### `handleFormRequest()` services

`handleFormRequest(name, form, request, services)` uses only the services in its fourth argument (ViteHub passes them in an app) and checks `rateLimit` with key `form:<name>`:

| Service | Purpose | When omitted |
| --- | --- | --- |
| `store` | Stores submissions via `createDrizzleFormsStore(db)` or `createMemoryFormsStore()`. | Answers `503` unless `store: false`, which requires `onSubmit` or `notify`. |
| `email` | Sends `notify.email`. | Stored submissions log the gap; `store: false` answers `503`. |
| `rateLimit` | Checks `(request, key, policy)`. | No rate limit. |
| `identify` | Returns `{ user, session }` for a signed-in caller, or `null`. | Every caller is anonymous. |
| `waitUntil` | Keeps background email delivery alive after the response. | Response awaits email delivery. |
| `log` | Logs non-fatal failures. | Non-fatal failures are silent. |
| `now`, `id` | Timestamp and UUID overrides. | `Date.now` and `crypto.randomUUID`. |

### Database, custom stores, and reservation recovery

`@vite-hub/forms/database` exports the `vitehub_form_submissions` table as `formsSchema` (SQLite) and `formsPostgresSchema` (Postgres), idempotent DDL as `formsTables` and `formsPostgresTables`, and `createDrizzleFormsStore(db)`. The Vite plugin (`hubForms()`, `discoverForms()`, `formsConsoleSection` from `@vite-hub/forms/vite`, which `vitehub()` adds; adding it manually triggers Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040)) adds the table to the default Database only when a form stores submissions and picks the dialect from the default Database.

Custom `FormsStore` implementations must:

- Return `false` from `insert()` if the `id` exists or is reserved.
- Reserve the `id` atomically in `insertWith(submission, beforeInsert)`, keep pending reservations hidden from `get`, `list`, and `setStatus`, release the reservation if `beforeInsert` returns `false` or throws, and attempt best-effort release if publishing fails.
- Implement `deleteUser(userId)` to delete submissions for a deleted Auth user.

`createFormsInbox(store)` exposes `list`, `get`, `setStatus`, and `reservations` (`list` and `resolve`), each returning `[error, data]`. Use `reservations.list()` to inspect pending reservations with age, phase, and revision, and `reservations.resolve(id, { expectedRevision, action })` with `"release"` or `"commit"` to recover a stuck reservation after a crash without silently repeating `onSubmit`. Neither age nor phase tells you whether `onSubmit` is still running or performed its external action: `release` lets a retry run `onSubmit` again and may repeat the action; `commit` publishes the stored submission without running `onSubmit`, even if the action never happened. Reservation recovery is optional for custom stores; without `reservations`, both recovery methods return `FORMS_RESERVATION_RECOVERY_UNSUPPORTED`.

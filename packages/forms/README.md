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

### Request lifecycle

For each request, `handleFormRequest()` runs these checks in order:

1. **Method and content type.** Non-`POST` answers `405` with `Allow: POST`. Accepts `application/json`, `application/x-www-form-urlencoded`, and `multipart/form-data`; other types answer `415`.
2. **Origin.** A present `Origin` outside the app origin and `origins` answers `403` JSON. Behind a TLS proxy, the app origin comes from `X-Forwarded-Proto` and `X-Forwarded-Host`. Requests without `Origin` pass. No CORS headers are sent, so `fetch()` works only from the app origin.
3. **Body size.** Reads at most `maxBytes` bytes, defaulting to `65536` with a minimum of `1024`, answering `413` above the limit before `identify` or `authorize` runs.
4. **Identity and access.** Calls `identify` when provided and checks `authorize` with the user and session it returns. `authorize: true` requires a user. A callback receives `{ request, user, session }`, with `user` and `session` both `null` when signed out. Refusing access answers `401` when signed out or `403` when signed in; a returned `Response` is sent as is. Refused requests use no rate budget.
5. **Rate limit.** Checks `rateLimit` with key `form:<name>`, defaulting to `{ limit: 5, window: "1m" }`. `true` keeps the default and `false` disables it. Answers `429` with `retry-after`.
6. **Parse and honeypot.** Parses the body, answering `400` on invalid input or file uploads in multipart, and strips `_page` and `_anchor`. If the honeypot field, `website` by default, holds a non-empty string, answers `202 { ok: true }` and stops. `true` keeps the default and `false` disables it.
7. **Idempotency key format.** A non-UUID `Idempotency-Key` header answers `400`.
8. **Coerce and validate.** For non-JSON bodies, decodes form strings for fields read by `formFields()`: numbers, booleans, and numeric choices. Validates with `schema` and checks that output is JSON data. Non-JSON output such as `Date`, `Map`, `bigint`, `undefined`, or cycles answers `400 { message, issues }`.
9. **Store lookup and reservation.** When `store` is not `false` and no `store` service exists, answers `503`. With a UUID `Idempotency-Key` and a store, returns `201 { id }` for a matching submission, `422` if the form or values differ, or `409` if a reservation is pending.
10. **`onSubmit` hook.** When a store and `onSubmit` are present, reserves the submission first, by its `Idempotency-Key` when sent. A store failure, such as `FORMS_TABLES_MISSING`, answers before `onSubmit` runs. Runs `onSubmit(submission, { request })`. If it returns a `Response`, releases any reservation and returns it without storing. If it returns an object, stores as usual and adds the object to the answer. If it throws, releases any reservation and rethrows. For requests that do not accept HTML, an `HTTPError({ status })` or a ViteHub conflict answers with its status. Other errors answer `500`. For requests that accept HTML, the framework handles the error.
11. **Store and notify.** Stores the submission unless `store: false`, then sends `notify.email`. Stored submissions log email failures and use `waitUntil` when provided. With `store: false`, a missing `email` service answers `503` and a send failure answers `502`.
12. **Response.** Answers `201 { id }`, with the fields of the object that `onSubmit` returned.

A URL-encoded or multipart form whose `Accept` header includes `text/html` gets a `303` redirect back to `page` or `/` with `?form=<name>.sent` or `?form=<name>.error` for every check after method, content type, and origin, unless `authorize` or `onSubmit` returned a `Response`.

For the fields that `formFields()` reads, from a Valibot object or a schema with a Standard JSON Schema such as Zod, form data is decoded before validation: number inputs and numeric select choices become numbers, checked boolean fields become `true`, and omitted boolean fields become `false`. Empty number inputs and select placeholders become `undefined`. An empty text input is left out only if the schema allows the key to be absent. For example, Valibot `optional()` allows omission, but `nullable()` alone does not. When the key must be present, the schema checks the empty string. JSON keeps its input types.

A field that no surface can draw, such as a date, stays as it is. Other fields still decode if the schema converter provides their field schemas. If the converter fails for the whole object and cannot skip the unsupported field, no fields are decoded. Valibot's `strictObject`, `looseObject`, and `objectWithRest` decode their named fields like `object`.

An array of these values, such as a checkbox group or a `<select multiple>`, decodes too, although no surface draws it: each control sends the same `name`, one value becomes `[value]`, and no value of a required array becomes `[]`. Each item decodes like a field of its type.

### Services

`handleFormRequest()` uses only the services in its fourth argument. ViteHub passes them automatically in an app.

| Service | Purpose | When omitted |
| --- | --- | --- |
| `store` | Stores submissions via `createDrizzleFormsStore(db)` or `createMemoryFormsStore()`. | Answers `503` unless `store: false`, which requires `onSubmit` or `notify`. |
| `email` | Sends `notify.email`. | Stored submissions log the gap; `store: false` answers `503`. |
| `rateLimit` | Checks `(request, key, policy)`. | No rate limit. |
| `identify` | Returns `{ user, session }` for a signed-in caller, or `null`. | Every caller is anonymous. |
| `waitUntil` | Keeps background email delivery alive after the response. | Response awaits email delivery. |
| `log` | Logs non-fatal failures. | Non-fatal failures are silent. |
| `now`, `id` | Timestamp and UUID overrides. | `Date.now` and `crypto.randomUUID`. |

## Every surface

One flat schema of text, number, integer, boolean, or choice fields draws web forms, MCP elicitations, and Slack or Teams modals. `formFields(form)` reads Valibot object schemas or any Standard Schema with a Standard JSON Schema, such as Zod. `checkForm(form, values)` runs the same validation and JSON check as the route.

| Surface | Draw | Validate |
| --- | --- | --- |
| Web form | `AutoForm` or `useFormAction()` | `handleFormRequest()` |
| MCP elicitation | `toElicitation(form, { message })` | `readElicitation(form, result)` |
| Slack modal, Teams dialog | `toChatModal(form, { callbackId, title })` | `readChatModal(form, event.values)`, then `chatModalErrors(error, form)` |

Slack shows errors next to the inputs. Teams replaces the dialog with a text-only error card.

Nested objects, lists, unions, and non-object roots throw `FORMS_FIELD_NOT_DRAWABLE` when drawn. MCP elicitations also reject numeric choices.

## Database and store

`@vite-hub/forms/database` exports the `vitehub_form_submissions` table as `formsSchema` (SQLite) and `formsPostgresSchema` (Postgres), idempotent DDL as `formsTables` and `formsPostgresTables`, and `createDrizzleFormsStore(db)`. The Vite plugin adds the table to the default Database only when a form stores submissions, and picks the SQLite or Postgres table from the dialect of the default Database. Schema changes need no migration because `data`, `anchor`, and `user` store JSON.

Custom `FormsStore` implementations must:

- Return `false` from `insert()` if the `id` exists or is reserved.
- Reserve the `id` atomically in `insertWith(submission, beforeInsert)`, keep pending reservations hidden from `get`, `list`, and `setStatus`, release the reservation if `beforeInsert` returns `false` or throws, and attempt best-effort release if publishing fails.
- Implement `deleteUser(userId)` to delete submissions for a deleted Auth user.

`createFormsInbox(store)` exposes `list`, `get`, `setStatus`, and `reservations` (`list` and `resolve`), each returning `[error, data]`. Use `reservations.list()` to inspect pending reservations with age, phase, and revision, and `reservations.resolve(id, { expectedRevision, action })` with `"release"` or `"commit"` to recover a stuck reservation after a crash without silently repeating `onSubmit`.

Neither age nor phase tells you whether `onSubmit` is still running or whether it performed its external action. Check the worker and any external system before resolving: `release` lets a retry run `onSubmit` again and may repeat the action; `commit` publishes the stored submission without running `onSubmit`, even if the action never happened.

Reservation recovery is optional for custom stores. If the store does not implement `reservations`, both inbox recovery methods return a `FORMS_RESERVATION_RECOVERY_UNSUPPORTED` error.

## Client, Vue, and Formisch

Submit from any JavaScript client with `@vite-hub/forms/client`:

```ts fragment
import { fieldErrors, submitForm } from "@vite-hub/forms/client"

const [error, sent] = await submitForm("contact", { email, message })
if (error) showErrors({
  fields: fieldErrors(error),
  formIssues: error.issues.filter(issue => issue.path.length === 0).map(issue => issue.message),
  message: error.message,
})
```

`sent` is the JSON body of the answer: the `id`, and the object that `onSubmit` returned. A form that queues work can tell the page what happened:

```ts fragment
// server/forms/scan.ts
export default defineForm({
  schema: v.object({ url: v.pipe(v.string(), v.url()) }),
  onSubmit: async ({ data }) => ({ status: await queueScan(data.url) }),
})

// client
import type scan from "../server/forms/scan"

const [error, sent] = await submitForm<typeof scan>("scan", { url })
if (!error && sent.status !== undefined) show(sent.status)
```

Return a JSON object. Convert dates to strings or numbers before returning them. `submitForm<typeof form>()` and `useFormAction<typeof form>()` infer optional fields from the return type of `onSubmit`. A retry with the same `Idempotency-Key` answers only `{ id }`. If the hook can return a custom `Response`, the client reads its JSON object as `unknown` fields. Only a string `id` is a receipt.

`submitForm()` sends JSON for objects or URL-encoded form data for `FormData`, attaches an `Idempotency-Key` UUID reused on retries with the same values, and supports `{ url, base, page, anchor, fetch, signal, idempotencyKey }`.

`@vite-hub/forms/vue` needs only `vue`:

- `AutoForm`: draws a full form from a Valibot `v.object()` schema with plain HTML and `data-*` attributes.
- `useFormAction(name, options?)`: wires a native `<form>` with server field errors, focus management, and reset on success. `data` holds the answer, and `sent` its `id`.
- `FormHoneypot`: draws the hidden honeypot input, supporting `name` and `v-model`.

For an array field, `errors[name]` from `useFormAction()` shows the first item error under the shared control name. `error.issues` keeps the item indexes. With ui-sdk, a `Field` shows the error of its control:

```vue fragment
<script setup lang="ts">
import { Field, FieldError, FieldLabel } from "@ui-sdk/vue/field"
import { Input } from "@ui-sdk/vue/input"
import { FormHoneypot, useFormAction } from "@vite-hub/forms/vue"

const { attrs, errors, sent, clear } = useFormAction("contact")
</script>

<template>
  <form v-bind="attrs">
    <FormHoneypot />
    <Field name="email" :invalid="errors.email ? true : undefined">
      <FieldLabel>Email</FieldLabel>
      <Input type="email" required @value-change="clear('email')" />
      <FieldError v-if="errors.email" match>{{ errors.email }}</FieldError>
    </Field>
    <button>Send</button>
    <p role="status">{{ sent ? "Thanks." : "" }}</p>
  </form>
</template>
```

For `@formisch/vue`, use `useFormSubmit(name, form, options?)` from `@vite-hub/forms/formisch`:

```vue fragment
<script setup lang="ts">
import { Field, Form, useForm } from "@formisch/vue"
import { useFormSubmit } from "@vite-hub/forms/formisch"

const form = useForm({ schema: ContactSchema })
const { send, sent } = useFormSubmit("contact", form)
</script>

<template>
  <Form :of="form" @submit="() => send()">
    <Field v-slot="field" :of="form" :path="['message']">
      <textarea v-model="field.input" v-bind="field.props" />
      <p v-if="field.errors">{{ field.errors[0] }}</p>
    </Field>
    <button>Send</button>
    <p v-if="sent">Thanks.</p>
  </Form>
</template>
```

For other public `POST` endpoints, import `guardRequest()` from `@vite-hub/forms/guard`.
